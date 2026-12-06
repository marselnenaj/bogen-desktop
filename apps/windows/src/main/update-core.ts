// Updates for Bogen for Windows, the verification half. Electron-free so it runs in tests. Adapted from Bogen for
// macOS (apps/macos/src/main/update-core.ts): the same signed manifest and download checks, a Windows installer at the end.
//
// A release publishes, in one public HTTPS folder (the feed):
//   bogen-windows-release.json       the manifest below
//   bogen-windows-release.json.sig   base64 Ed25519 signature of the manifest, by a key in RELEASE_PUBLIC_KEYS
//   Bogen-Setup-<version>-x64.exe    the Authenticode-signed per-user installer (electron-builder NSIS)
//
// The app installs an update only when all of these hold, in this order:
//   1. this is a release build (Authenticode signed, built with a feed URL); a dev build never installs anything,
//   2. the manifest's signature verifies against a key built into the app,
//   3. the manifest names a newer version, a build for this CPU, and a Windows build this PC meets,
//   4. the downloaded installer has exactly the size and SHA-256 the signed manifest gives,
//   5. Windows reports a valid Authenticode signature on it (WinVerifyTrust through Get-AuthenticodeSignature), by the
//      same certificate (thumbprint) as the running Bogen.exe's.
// Any failure leaves the installed app alone and says why. There is no "install anyway". No GitHub token or other
// credential is built in: the feed is public and needs none.

import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { mkdir, rename, rm } from 'node:fs/promises';
import { dirname } from 'node:path';
import { checkSignature } from '../../../../packages/server/src/release-key.ts';

/** Semantic version order (a pre-release before its release; build metadata ignored), as `bogen update` orders them. NaN for nonsense. */
export function compareVersions(a: string, b: string): number {
  const parts = (v: string) => {
    const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(v.trim());
    return m ? { core: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] ?? '' } : null;
  };
  const x = parts(a);
  const y = parts(b);
  if (!x || !y) return Number.NaN;
  for (let i = 0; i < 3; i++) if (x.core[i] !== y.core[i]) return x.core[i]! - y.core[i]!;
  if (x.pre === y.pre) return 0;
  if (!x.pre) return 1;
  if (!y.pre) return -1;
  const p = x.pre.split('.');
  const q = y.pre.split('.');
  for (let i = 0; i < Math.max(p.length, q.length); i++) {
    if (p[i] === undefined) return -1;
    if (q[i] === undefined) return 1;
    if (p[i] === q[i]) continue;
    const numeric = /^\d+$/.test(p[i]!) && /^\d+$/.test(q[i]!);
    return numeric ? Number(p[i]) - Number(q[i]) : p[i]! < q[i]! ? -1 : 1;
  }
  return 0;
}

export const MANIFEST = 'bogen-windows-release.json';
const MANIFEST_LIMIT = 64 * 1024;
const SIGNATURE_LIMIT = 4096;
const SETUP_LIMIT = 2 * 1024 * 1024 * 1024;

export type Arch = 'x64';
export interface AppBuild { file: string; size: number; sha256: string }
export interface AppManifest { schema: 1; product: 'bogen-windows'; version: string; date?: string; notes?: string; minimumWindows: string; builds: Partial<Record<Arch, AppBuild>> }

export type UpdateCheck =
  | { state: 'not-configured'; message: string }
  | { state: 'dev-build'; message: string }
  | { state: 'no-key'; message: string }
  | { state: 'up-to-date'; current: string; latest: string; message: string }
  | { state: 'available'; current: string; manifest: AppManifest; build: AppBuild; message: string }
  | { state: 'unsupported-os'; current: string; latest: string; minimumWindows: string; message: string }
  | { state: 'error'; message: string };

type Fetch = typeof fetch;

/** https only, no credentials, no query: the feed is a public folder. */
export function feedUrl(text: string | undefined): URL | null {
  if (!text) return null;
  try {
    const u = new URL(text.replace(/\/+$/, '') + '/');
    if (u.protocol !== 'https:' || u.username || u.password || u.search || u.hash) return null;
    return u;
  } catch {
    return null;
  }
}

const VERSION_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const FILE_RE = /^Bogen-Setup-\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?-(x64)\.exe$/;

export function parseAppManifest(bytes: Uint8Array): AppManifest {
  let v: unknown;
  try {
    v = JSON.parse(Buffer.from(bytes).toString('utf8'));
  } catch {
    throw new Error('The release manifest is not JSON.');
  }
  const m = v as Record<string, unknown>;
  if (!m || typeof m !== 'object' || m.schema !== 1 || m.product !== 'bogen-windows') throw new Error('The release manifest is not one for Bogen for Windows.');
  if (typeof m.version !== 'string' || !VERSION_RE.test(m.version)) throw new Error('The release manifest has no valid version.');
  if (typeof m.minimumWindows !== 'string' || !/^\d+(\.\d+){0,2}$/.test(m.minimumWindows)) throw new Error('The release manifest has no minimum Windows version.');
  const builds: Partial<Record<Arch, AppBuild>> = {};
  const raw = (m.builds ?? {}) as Record<string, unknown>;
  for (const arch of ['x64'] as const) {
    const b = raw[arch] as Record<string, unknown> | undefined;
    if (b === undefined) continue;
    if (!b || typeof b.file !== 'string' || FILE_RE.exec(b.file)?.[1] !== arch || !b.file.includes(`-${m.version}-`)) throw new Error(`The ${arch} build in the manifest has a bad file name.`);
    if (typeof b.size !== 'number' || !Number.isInteger(b.size) || b.size <= 0 || b.size > SETUP_LIMIT) throw new Error(`The ${arch} build in the manifest has a bad size.`);
    if (typeof b.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(b.sha256)) throw new Error(`The ${arch} build in the manifest has a bad SHA-256.`);
    builds[arch] = { file: b.file, size: b.size, sha256: b.sha256 };
  }
  return {
    schema: 1, product: 'bogen-windows', version: m.version, minimumWindows: m.minimumWindows, builds,
    ...(typeof m.date === 'string' ? { date: m.date.slice(0, 40) } : {}),
    ...(typeof m.notes === 'string' ? { notes: m.notes.slice(0, 4000) } : {}),
  };
}

/**
 * A small file (manifest, signature) read with its cap enforced while streaming: a wrong or missing Content-Length
 * cannot make it buffer more than `limit` bytes; past the cap the response is cancelled.
 */
export async function downloadCapped(fetchImpl: Fetch, url: URL, limit: number, timeoutMs: number): Promise<Uint8Array> {
  const name = url.pathname.split('/').pop();
  const res = await fetchImpl(url, { redirect: 'follow', signal: AbortSignal.timeout(timeoutMs), headers: { Accept: '*/*' } });
  if (!res.ok) throw new Error(`${name}: the feed answered ${res.status}.`);
  const declared = Number(res.headers.get('content-length') ?? '0');
  if (declared > limit) {
    await res.body?.cancel().catch(() => {});
    throw new Error(`${name} is larger than expected.`);
  }
  if (!res.body) return new Uint8Array();
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > limit) {
      await reader.cancel().catch(() => {});
      throw new Error(`${name} is larger than expected.`);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks, size);
}

/** Dotted numeric Windows versions (os.release(): 10.0.22631) against a minimum such as 10.0.19045. False for anything else. */
export function osAtLeast(current: string, minimum: string): boolean {
  const parse = (v: string) => (/^\d+(\.\d+){0,2}$/.test(v.trim()) ? v.trim().split('.').map(Number) : null);
  const c = parse(current);
  const m = parse(minimum);
  if (!c || !m) return false;
  for (let i = 0; i < 3; i++) {
    const d = (c[i] ?? 0) - (m[i] ?? 0);
    if (d !== 0) return d > 0;
  }
  return true;
}

export interface CheckOptions {
  feed: URL | null;
  /** True only for an Authenticode signed release build. */
  releaseBuild: boolean;
  keys: Buffer[];
  current: string;
  arch: Arch;
  /** This PC's Windows version as os.release() gives it, such as 10.0.22631. */
  osVersion: string;
  fetch?: Fetch;
}

export async function checkAppUpdate(o: CheckOptions): Promise<UpdateCheck> {
  if (!o.releaseBuild) return { state: 'dev-build', message: 'This is a development build. It is not signed for distribution, so it never updates itself. Build or download a new one.' };
  if (!o.feed) return { state: 'not-configured', message: 'This build has no update feed. Updates come with a new download.' };
  if (!o.keys.length) return { state: 'no-key', message: 'This build has no release key to check updates with. Updates come with a new download.' };
  const f = o.fetch ?? fetch;
  try {
    const manifestBytes = await downloadCapped(f, new URL(MANIFEST, o.feed), MANIFEST_LIMIT, 30_000);
    const sig = await downloadCapped(f, new URL(`${MANIFEST}.sig`, o.feed), SIGNATURE_LIMIT, 30_000);
    const check = checkSignature(o.keys, manifestBytes, sig);
    if (!check.ok) return { state: 'error', message: `Refused the update information: ${check.reason}.` };
    const manifest = parseAppManifest(manifestBytes);
    const order = compareVersions(manifest.version, o.current);
    if (!(order > 0)) return { state: 'up-to-date', current: o.current, latest: manifest.version, message: `Bogen ${o.current} is up to date.` };
    const build = manifest.builds[o.arch];
    if (!build) return { state: 'error', message: `Bogen ${manifest.version} has no build for this PC (${o.arch}) yet.` };
    // Before anything is downloaded: an update this Windows cannot run is never offered.
    if (!osAtLeast(o.osVersion, manifest.minimumWindows)) {
      return { state: 'unsupported-os', current: o.current, latest: manifest.version, minimumWindows: manifest.minimumWindows, message: `Bogen ${manifest.version} needs Windows ${manifest.minimumWindows} or newer; this PC runs ${o.osVersion || 'an unknown version'}. Bogen ${o.current} stays.` };
    }
    return { state: 'available', current: o.current, manifest, build, message: `Bogen ${manifest.version} is available. You have ${o.current}.` };
  } catch (e) {
    const name = (e as Error).name;
    if (name === 'TimeoutError' || (e as { cause?: { code?: string } }).cause?.code) return { state: 'error', message: 'Could not reach the update feed. Are you online?' };
    return { state: 'error', message: (e as Error).message };
  }
}

/**
 * Streams the installer to `dest` while hashing it; keeps it only if the size and SHA-256 match the signed manifest.
 * `dest` is written as `<dest>.part` first and renamed at the end.
 */
export async function downloadVerified(build: AppBuild, feed: URL, dest: string, fetchImpl: Fetch = fetch, onProgress?: (done: number, total: number) => void): Promise<void> {
  const url = new URL(build.file, feed);
  await mkdir(dirname(dest), { recursive: true, mode: 0o700 });
  const part = `${dest}.part`;
  const res = await fetchImpl(url, { redirect: 'follow', signal: AbortSignal.timeout(30 * 60_000) });
  if (!res.ok || !res.body) throw new Error(`${build.file}: the feed answered ${res.status}.`);
  const hash = createHash('sha256');
  let size = 0;
  // Counts, caps and hashes on the way to disk. pipeline() propagates an error from any side (network, a full disk, a
  // permission problem) to all of them, destroys the streams and rejects; nothing is left waiting on 'drain'.
  const check = new Transform({
    transform(chunk: Buffer, _enc, done) {
      size += chunk.length;
      if (size > build.size) return done(new Error(`Refused ${build.file}: it is larger than the signed manifest says.`));
      hash.update(chunk);
      onProgress?.(size, build.size);
      done(null, chunk);
    },
  });
  try {
    await pipeline(Readable.fromWeb(res.body as never), check, createWriteStream(part, { mode: 0o600 }));
    if (size !== build.size) throw new Error(`Refused ${build.file}: it is ${size} bytes, the signed manifest says ${build.size}.`);
    if (hash.digest('hex') !== build.sha256) throw new Error(`Refused ${build.file}: its SHA-256 does not match the signed manifest.`);
    await rename(part, dest);
  } catch (e) {
    await rm(part, { force: true }).catch(() => {});
    const code = (e as NodeJS.ErrnoException).code;
    if (code === 'ENOSPC' || code === 'EDQUOT') throw new Error(`Not enough disk space to download ${build.file}. Nothing was installed; Bogen stays as it is.`);
    if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS') throw new Error(`Could not write ${build.file} (${code}). Nothing was installed; Bogen stays as it is.`);
    throw e;
  }
}

// ---------------------------------------------------------------- Authenticode

export interface Authenticode { status: string; thumbprint: string | null; subject: string | null }

/** System.Management.Automation.SignatureStatus: the only statuses Get-AuthenticodeSignature reports. */
export const SIGNATURE_STATUSES = ['Valid', 'UnknownError', 'NotSigned', 'HashMismatch', 'NotTrusted', 'NotSupportedFileFormat', 'Incompatible'] as const;

/**
 * The same script as apps/windows/scripts/lib.mjs AUTHENTICODE_SCRIPT (a test keeps them equal): stops on errors,
 * imports the module, refuses a missing file, uses -LiteralPath where the cmdlet has it (else -FilePath with wildcards
 * escaped), and prints status, signer thumbprint and subject as one JSON line. The path comes in through the
 * environment (BOGEN_VERIFY_PATH), never into the script text.
 */
export const AUTHENTICODE_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  'Import-Module Microsoft.PowerShell.Security',
  '$p = $env:BOGEN_VERIFY_PATH',
  "if (-not $p -or -not (Test-Path -LiteralPath $p -PathType Leaf)) { throw ('no such file: ' + $p) }",
  "$c = Get-Command Get-AuthenticodeSignature",
  "if ($c.Parameters.ContainsKey('LiteralPath')) { $s = Get-AuthenticodeSignature -LiteralPath $p } else { $s = Get-AuthenticodeSignature -FilePath ([System.Management.Automation.WildcardPattern]::Escape($p)) }",
  "if ($null -eq $s) { throw 'Get-AuthenticodeSignature returned nothing' }",
  '[pscustomobject]@{ status = [string]$s.Status; thumbprint = [string]$s.SignerCertificate.Thumbprint; subject = [string]$s.SignerCertificate.Subject; message = [string]$s.StatusMessage } | ConvertTo-Json -Compress',
].join('; ');

export function authenticodeArgs(): string[] {
  return ['-NoProfile', '-NonInteractive', '-NoLogo', '-Command', AUTHENTICODE_SCRIPT];
}

/**
 * The environment for Windows PowerShell 5.1: the caller's without PSModulePath, so 5.1 builds its own module path
 * and never loads PowerShell 7's modules (Bogen started from a pwsh terminal inherits PS7's path). Nothing else removed.
 */
export function windowsPowerShellEnv(env: NodeJS.ProcessEnv, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(env)) if (k.toUpperCase() !== 'PSMODULEPATH') out[k] = v;
  return { ...out, ...extra };
}

/** The verdict; anything but a known status (empty, garbage, a failed run) is 'Unknown', which never passes sameSigner. */
export function parseAuthenticode(stdout: string): Authenticode {
  try {
    const v = JSON.parse(stdout.trim()) as Record<string, unknown>;
    return {
      status: typeof v.status === 'string' && (SIGNATURE_STATUSES as readonly string[]).includes(v.status) ? v.status : 'Unknown',
      thumbprint: typeof v.thumbprint === 'string' && /^[0-9A-F]{40}$/i.test(v.thumbprint) ? v.thumbprint.toUpperCase() : null,
      subject: typeof v.subject === 'string' ? v.subject.slice(0, 400) : null,
    };
  } catch {
    return { status: 'Unknown', thumbprint: null, subject: null };
  }
}

/** Step 5: the installer is validly signed by the certificate that signed the running app. */
export function sameSigner(installer: Authenticode, running: Authenticode): { ok: true } | { ok: false; reason: string } {
  if (running.status !== 'Valid' || !running.thumbprint) return { ok: false, reason: `this copy of Bogen is not validly signed (${running.status}), so it cannot tell a genuine update` };
  if (installer.status !== 'Valid') return { ok: false, reason: `the installer's signature is ${installer.status}` };
  if (installer.thumbprint !== running.thumbprint) return { ok: false, reason: `the installer is signed by ${installer.subject ?? 'another certificate'}, not by Bogen's certificate` };
  return { ok: true };
}

/** What the installer is started with: silent, marked as an update, and Bogen started again afterwards. */
export const INSTALLER_ARGS = ['/S', '--updated', '--force-run'] as const;
