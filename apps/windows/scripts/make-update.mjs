#!/usr/bin/env node
// Makes the update files for the app's own updater (src/main/update-core.ts) from a signed release installer.
// Windows only. Publishes nothing: it writes release\updates\, which the owner uploads to the update feed.
//
//   $env:BOGEN_RELEASE_KEY_FILE = "D:\keys\bogen-release.pem"; node scripts/make-update.mjs --arch x64 [--notes "…"]
//
// It copies release\release\<arch>\installer\Bogen-Setup-<version>-<arch>.exe to release\updates\, writes
// bogen-windows-release.json with its size and SHA-256 and the minimum Windows version, and
// bogen-windows-release.json.sig, the Ed25519 signature by the release key (the same key format and key list as
// `bogen verify`, packages/server/src/release-key.ts). It refuses a setup program that is not validly Authenticode
// signed, a key inside the repository, and a key file other accounts can read. The private key is never printed.

import { createPrivateKey, sign } from 'node:crypto';
import { copyFileSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { archArg, authenticodeOf, fail, output, releaseDir, repoRoot, requireWindows, runtime, sha256File, system32, windowsPowerShellEnv } from './lib.mjs';

const { values } = parseArgs({ options: { arch: { type: 'string', multiple: true }, notes: { type: 'string' } } });
requireWindows('make-update');
const arches = (values.arch?.length ? values.arch : runtime.architectures).map((a) => archArg(a));
const version = JSON.parse(readFileSync(join(repoRoot, 'packages', 'server', 'package.json'), 'utf8')).version;
const powershell = system32(join('WindowsPowerShell', 'v1.0', 'powershell.exe'));

const keyFile = process.env.BOGEN_RELEASE_KEY_FILE;
if (!keyFile) fail('Set BOGEN_RELEASE_KEY_FILE to the release signing key (npm run release:keygen). Nothing was written.');
const keyPath = resolve(keyFile);
if ((keyPath.toLowerCase() + sep).startsWith(resolve(repoRoot).toLowerCase() + sep)) fail('The release key lies inside the repository. Keep it outside.');
// Windows has no mode bits: read the file's ACL and refuse broad groups that could read it.
const acl = output(powershell, ['-NoProfile', '-NonInteractive', '-Command', "$ErrorActionPreference = 'Stop'; (Get-Acl -LiteralPath $env:K).Access | ForEach-Object { \"$($_.IdentityReference)|$($_.FileSystemRights)|$($_.AccessControlType)\" }"], { env: windowsPowerShellEnv(process.env, { K: keyPath }) });
if (!acl.trim()) fail(`Could not read the ACL of ${keyPath}.`);
const broad = acl.split(/\r?\n/).filter((l) => /^(Everyone|BUILTIN\\Users|NT AUTHORITY\\Authenticated Users)\|/i.test(l) && /\|Allow$/.test(l));
if (broad.length) fail(`${keyPath} can be read by ${broad.map((l) => l.split('|')[0]).join(', ')}. Restrict it to your account first (icacls "<file>" /inheritance:r /grant:r "%USERNAME%:R").`);
const key = createPrivateKey(readFileSync(keyPath));
if (key.asymmetricKeyType !== 'ed25519') fail('The release key is not an Ed25519 key.');

const out = join(releaseDir, 'updates');
mkdirSync(out, { recursive: true });
const builds = {};
for (const arch of arches) {
  const file = `Bogen-Setup-${version}-${arch}.exe`;
  const setup = join(releaseDir, 'release', arch, 'installer', file);
  statSync(setup);
  let signature;
  try {
    signature = authenticodeOf(setup);
  } catch (e) {
    fail(`Could not read the Authenticode signature of ${setup}: ${e.message}`);
  }
  if (signature.status !== 'Valid') fail(`${setup} is not validly Authenticode signed (${signature.status}). Updates ship signed installers only.`);
  copyFileSync(setup, join(out, file));
  builds[arch] = { file, size: statSync(setup).size, sha256: await sha256File(setup) };
}

const manifest = Buffer.from(`${JSON.stringify({
  schema: 1, product: 'bogen-windows', version, date: new Date().toISOString(), minimumWindows: runtime.minimumWindows,
  ...(values.notes ? { notes: values.notes } : {}), builds,
}, null, 2)}\n`);
writeFileSync(join(out, 'bogen-windows-release.json'), manifest);
writeFileSync(join(out, 'bogen-windows-release.json.sig'), `${sign(null, manifest, key).toString('base64')}\n`);
process.stdout.write(`Wrote ${out}: bogen-windows-release.json(.sig) and ${Object.values(builds).map((b) => b.file).join(', ')}. Upload them to the update feed; nothing was published.\n`);
