// Shared by the Windows packaging scripts. Plain Node, no dependencies.

import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, readFileSync } from 'node:fs';
import { dirname, join, win32 } from 'node:path';
import { fileURLToPath } from 'node:url';

export const appRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
export const repoRoot = join(appRoot, '..', '..');
export const runtime = JSON.parse(readFileSync(join(appRoot, 'runtime.json'), 'utf8'));
export const ARCHES = runtime.architectures;
/** runtime.json's layout entry as a path under `root` (layout uses forward slashes). */
export const inLayout = (root, key) => join(root, ...runtime.layout[key].split('/'));

export function fail(message) {
  process.stderr.write(`bogen-windows: ${message}\n`);
  process.exit(1);
}

/** Packaging steps run Windows tools (the real Electron for Windows, signtool, the installer); say so elsewhere. */
export function requireWindows(step) {
  if (process.platform !== 'win32') fail(`${step} runs on Windows only (this is ${process.platform}). See docs/windows/building.md; on Linux run the unit tests and npm run build.`);
}

export function archArg(value) {
  const arch = value ?? process.arch;
  if (!ARCHES.includes(arch)) fail(`--arch must be one of ${ARCHES.join(', ')}, not ${arch}. Windows arm64 is not offered (no headless shell build for it).`);
  return arch;
}

export function run(file, args, options = {}) {
  process.stdout.write(`> ${file} ${args.map((a) => (/[\s"']/.test(a) ? JSON.stringify(a) : a)).join(' ')}\n`);
  const r = spawnSync(file, args, { stdio: 'inherit', windowsHide: true, ...options });
  if (r.status !== 0) fail(`${file} exited with ${r.status ?? r.signal}${r.error ? ` (${r.error.message})` : ''}`);
}

export function output(file, args, options = {}) {
  return execFileSync(file, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, ...options }).trim();
}

export function sha256File(path) {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    createReadStream(path).on('data', (d) => hash.update(d)).on('end', () => resolve(hash.digest('hex'))).on('error', reject);
  });
}

export const template = (text, vars) => text.replace(/\{(\w+)\}/g, (_, k) => {
  if (!(k in vars)) throw new Error(`No value for {${k}}`);
  return vars[k];
});

/** a ≥ b for dotted numeric versions such as Chromium's 156.0.8078.80. */
export function versionAtLeast(a, b) {
  const x = a.split('.').map(Number);
  const y = b.split('.').map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d !== 0) return d > 0;
  }
  return true;
}

/** %SystemRoot%\System32\<tool>: Windows tools by absolute path, never from PATH or the working folder. */
export const system32 = (tool) => join(process.env.SystemRoot && /^[A-Za-z]:\\/.test(process.env.SystemRoot) ? process.env.SystemRoot : 'C:\\Windows', 'System32', tool);

/**
 * BUILD ONLY: how build-native.mjs reads the MSVC environment, `cmd.exe /d /s /c ""<vcvars64.bat>" >nul && set"`.
 *
 * A batch file can only run in cmd.exe, and cmd.exe does not parse the MSVC-runtime escaping (`\"`) that Node applies
 * to every argument containing a quote; the first native CI run failed on exactly that ('\"C:\Program Files\…
 * vcvars64.bat\"' is not recognized). So the one command line is built here and passed verbatim
 * (windowsVerbatimArguments), the way Node itself runs `shell: true`: /s makes cmd.exe strip only the outer pair of
 * quotes and keep the quoted path inside intact. The path is vswhere's fixed install folder, never user text, and is
 * still refused unless it is an absolute path to vcvars64.bat without a character cmd.exe would interpret.
 * Agent CLIs are never started this way: they go through packages/server/src/win-exec.ts, with no shell.
 */
export function vcvarsEnvCommand(cmdExe, vcvars) {
  if (!win32.isAbsolute(cmdExe) || win32.basename(cmdExe).toLowerCase() !== 'cmd.exe') throw new Error(`Not an absolute cmd.exe: ${cmdExe}`);
  if (!/^[A-Za-z]:\\/.test(vcvars) || win32.basename(vcvars).toLowerCase() !== 'vcvars64.bat') throw new Error(`Not an absolute path to vcvars64.bat: ${vcvars}`);
  // Quotes, variables, escapes, redirections, pipes, command separators and line breaks would all mean something to cmd.exe.
  if (/["%!^&|<>\r\n\0]/.test(vcvars)) throw new Error(`The Visual Studio path contains a character cmd.exe would interpret: ${vcvars}`);
  return { file: cmdExe, args: ['/d', '/s', '/c', `""${vcvars}" >nul && set"`], options: { windowsVerbatimArguments: true, windowsHide: true } };
}

/**
 * The Chromium version (four dotted numbers) in a program's output or version text, or null. The whole number must
 * stand alone: "1156.0.8078.80" is read whole (and then fails the exact pin), never as 156.0.8078.80; "156.0.8078.80.1"
 * and "156.0.8078.80x" are no version; empty text is no version.
 */
export function parseChromeVersion(text) {
  const m = /(?<![\w.])(\d{1,4}\.\d{1,4}\.\d{1,6}\.\d{1,6})(?![\w.])/.exec(String(text ?? ''));
  return m ? m[1] : null;
}

/**
 * The version of chrome-headless-shell.exe as the binary itself reports it. Chrome for Testing's headless shell for
 * Windows carries no ProductVersion resource (the second native CI run read ""), so the binary is run with --version,
 * bounded to 30 s and with no other switch (its sandbox is not touched), and both stdout and stderr are read. Only if
 * that prints no version are the file's FileVersion and ProductVersion fields tried. Throws when neither gives one:
 * an empty answer is never accepted.
 */
export function headlessShellVersion(exe) {
  const run = spawnSync(exe, ['--version'], { encoding: 'utf8', timeout: 30_000, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const said = `${run.stdout ?? ''}\n${run.stderr ?? ''}`;
  const fromRun = run.error ? null : parseChromeVersion(said);
  if (fromRun) return { version: fromRun, source: '--version' };
  const powershell = system32(join('WindowsPowerShell', 'v1.0', 'powershell.exe'));
  const fields = spawnSync(powershell, ['-NoProfile', '-NonInteractive', '-Command', '$v = (Get-Item -LiteralPath $env:BOGEN_SHELL).VersionInfo; "$($v.FileVersion) $($v.ProductVersion)"'], { encoding: 'utf8', timeout: 30_000, windowsHide: true, env: windowsPowerShellEnv(process.env, { BOGEN_SHELL: exe }) });
  const fromFile = parseChromeVersion(fields.stdout);
  if (fromFile) return { version: fromFile, source: 'version resource' };
  throw new Error(`${exe} reported no version: --version exited ${run.status ?? run.signal ?? run.error?.message} with ${JSON.stringify(said.trim().slice(0, 200))}, and its version resource is ${JSON.stringify((fields.stdout ?? '').trim())}.`);
}

// ---------------------------------------------------------------- Authenticode (Windows PowerShell 5.1)

/** System.Management.Automation.SignatureStatus: the only statuses Get-AuthenticodeSignature reports. */
export const SIGNATURE_STATUSES = ['Valid', 'UnknownError', 'NotSigned', 'HashMismatch', 'NotTrusted', 'NotSupportedFileFormat', 'Incompatible'];

/**
 * The environment for %SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe: the caller's, without
 * PSModulePath. Started from PowerShell 7 (a `shell: pwsh` CI step, or a pwsh terminal), a child inherits PS7's
 * module path, and Windows PowerShell 5.1 then loads PS7's incompatible Microsoft.PowerShell.Security and its
 * Get-AuthenticodeSignature fails; the fourth native CI run read an empty status that way. Without the variable,
 * 5.1 builds its own default module path. Nothing else is removed.
 */
export function windowsPowerShellEnv(env, extra = {}) {
  const out = {};
  for (const [k, v] of Object.entries(env)) if (k.toUpperCase() !== 'PSMODULEPATH') out[k] = v;
  return { ...out, ...extra };
}

/**
 * The script that prints one file's Authenticode verdict as one JSON line. The path comes in through the environment
 * (BOGEN_VERIFY_PATH), never into the script text. Errors stop it ($ErrorActionPreference = 'Stop'), so a cmdlet that
 * cannot load or a missing file ends with a non-zero exit instead of an empty status. -LiteralPath is used where the
 * cmdlet has it; otherwise -FilePath with wildcard characters escaped, so "[" or "*" in a path are never patterns.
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

export const authenticodeArgs = () => ['-NoProfile', '-NonInteractive', '-NoLogo', '-Command', AUTHENTICODE_SCRIPT];

/** The verdict from the script's output. Throws on anything but one of the known statuses: never an empty status. */
export function parseAuthenticodeStrict(stdout) {
  let v;
  try {
    v = JSON.parse(String(stdout ?? '').trim());
  } catch {
    throw new Error(`Get-AuthenticodeSignature printed no verdict: ${JSON.stringify(String(stdout ?? '').trim().slice(0, 200))}`);
  }
  if (!v || !SIGNATURE_STATUSES.includes(v.status)) throw new Error(`Get-AuthenticodeSignature gave no known status: ${JSON.stringify(v)}`);
  const thumbprint = typeof v.thumbprint === 'string' && /^[0-9A-F]{40}$/i.test(v.thumbprint) ? v.thumbprint.toUpperCase() : null;
  if (v.status === 'Valid' && !thumbprint) throw new Error('A valid signature without a signer thumbprint is not a verdict.');
  return { status: v.status, thumbprint, subject: v.subject || null, message: v.message || '' };
}

/** One file's Authenticode verdict through Windows PowerShell 5.1, strictly. Throws when it cannot be read. */
export function authenticodeOf(file, env = process.env) {
  const r = spawnSync(system32(join('WindowsPowerShell', 'v1.0', 'powershell.exe')), authenticodeArgs(), {
    encoding: 'utf8', timeout: 60_000, windowsHide: true, env: windowsPowerShellEnv(env, { BOGEN_VERIFY_PATH: file }),
  });
  if (r.error) throw new Error(`powershell.exe did not run: ${r.error.message}`);
  if (r.status !== 0) throw new Error(`Get-AuthenticodeSignature failed for ${file} (exit ${r.status}): ${(r.stderr || r.stdout || '').trim().slice(0, 600)}`);
  return parseAuthenticodeStrict(r.stdout);
}

export const outDir = join(appRoot, 'out');
export const vendorDir = (arch) => join(appRoot, 'vendor', arch);
export const releaseDir = join(appRoot, 'release');

/** Machine and subsystem of a PE file, from its headers. */
export function peInfo(bytes) {
  if (bytes.readUInt16LE(0) !== 0x5a4d) return null;
  const pe = bytes.readUInt32LE(0x3c);
  if (bytes.readUInt32LE(pe) !== 0x00004550) return null;
  const machine = bytes.readUInt16LE(pe + 4);
  const optional = pe + 24;
  const magic = bytes.readUInt16LE(optional);
  const subsystem = bytes.readUInt16LE(optional + 68);
  const dllCharacteristics = bytes.readUInt16LE(optional + 70);
  return { machine: machine === 0x8664 ? 'x64' : machine === 0xaa64 ? 'arm64' : `0x${machine.toString(16)}`, pe32plus: magic === 0x20b, subsystem: subsystem === 3 ? 'console' : subsystem === 2 ? 'gui' : String(subsystem), aslr: Boolean(dllCharacteristics & 0x40), nx: Boolean(dllCharacteristics & 0x100), cfg: Boolean(dllCharacteristics & 0x4000) };
}

/**
 * Binary packages left out of the Windows app: CUDA builds of llama.cpp and whisper (about 650 MB, for NVIDIA cards
 * only; the Vulkan and CPU builds stay, and both libraries fall back to them by themselves), and any build for another
 * architecture that a package lists under this one's cpu as well.
 */
/** @param {string} name @param {string} arch */
export function shipsOnWindows(name, arch) {
  if (/-cuda(?:-ext)?$/.test(name)) return false;
  const other = arch === 'x64' ? /(?:^|[-/])(?:win-)?arm64(?:[-/]|$)/ : /(?:^|[-/])(?:win-)?x64(?:[-/]|$)/;
  return !other.test(name);
}
