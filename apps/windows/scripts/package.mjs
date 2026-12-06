#!/usr/bin/env node
// Assembles Bogen for Windows (the app folder with Bogen.exe) for one architecture. Windows only.
//
//   node scripts/package.mjs --arch x64                       # unsigned development build
//   node scripts/package.mjs --arch x64 --flavor unsigned     # the public download before Authenticode signing
//   node scripts/package.mjs --arch x64 --flavor store        # the app folder the Store package (MSIX) is made from
//   node scripts/package.mjs --arch x64 --release [--update-feed https://…]   # signed: needs BOGEN_WIN_SIGN etc.
//                                                                            # (scripts/sign-config.mjs)
// Flavors: scripts/flavor.mjs.
//
// Needs, first: `npm ci && npm run build` at the repository root (server bundle and editor), `npm ci` here,
// `node scripts/build-native.mjs` (bogen-job.exe) and `node scripts/fetch-runtime.mjs --arch x64 --frozen`.
// Writes release\<flavor>\x64\Bogen-win32-x64\ (Bogen.exe and resources\); scripts/installer.mjs turns that into
// the setup program and the portable zip.
//
// What goes into resources\ besides Electron's own app.asar:
//   server\    dist\ (cli.js, shader-runtime.js, vectorize-worker.js, editor\) and the npm packages the bundle leaves
//              external (puppeteer-core, esbuild, tailwindcss and theirs), copied exactly as package-lock.json
//              resolves them; esbuild's Windows binary is fetched from the lock's URL and checked against its hash.
//   runtime\   node\ and headless-shell\ from vendor\<arch> (fetch-runtime.mjs), as runtime.json's layout names them
//   bin\       bogen-job.exe (the Job Object helper) and bogen.cjs (the launcher for `bogen mcp`)
//   licenses\  Bogen's GPL-3.0-or-later license and its exception, THIRD_PARTY_NOTICES.md, Electron's and Chromium's, Node's, the headless shell's
// Not shipped on Windows: the Omarchy portrait-background plugin and other Omarchy or macOS integrations.

import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parseArgs } from 'node:util';
import { FuseV1Options, FuseVersion, flipFuses } from '@electron/fuses';
import { packager } from '@electron/packager';
import { shippedPackages, isPlatform, nameOf } from '../../../scripts/shipped-packages.mjs';
import { appRoot, archArg, fail, inLayout, shipsOnWindows, outDir, peInfo, releaseDir, repoRoot, requireWindows, run, runtime, system32, vendorDir, versionAtLeast } from './lib.mjs';
import { signConfig, windowsSignOptions } from './sign-config.mjs';
import { BUILD_NOTES, FLAVOR_WORDS, flavorArg } from './flavor.mjs';

const { values } = parseArgs({ options: { arch: { type: 'string' }, flavor: { type: 'string' }, release: { type: 'boolean' }, 'update-feed': { type: 'string' } } });
requireWindows('package');
const arch = archArg(values.arch);
const flavor = flavorArg(values);
const release = flavor === 'release';
const signing = signConfig();
if (release && !signing.ok) fail(`--release needs Authenticode signing: ${signing.reason} See scripts/sign-config.mjs. Without it, build an unsigned development build (no --release).`);
if (!versionAtLeast(runtime.electron.chromium, runtime.browserFloor)) fail(`Electron ${runtime.electron.version} has Chromium ${runtime.electron.chromium}, below the floor ${runtime.browserFloor}.`);
const installedElectron = JSON.parse(readFileSync(join(appRoot, 'node_modules', 'electron', 'package.json'), 'utf8')).version;
if (installedElectron !== runtime.electron.version) fail(`node_modules has Electron ${installedElectron}, runtime.json pins ${runtime.electron.version}. Run npm ci.`);

const serverDist = join(repoRoot, 'packages', 'server', 'dist');
if (!existsSync(join(serverDist, 'cli.js')) || !existsSync(join(serverDist, 'editor', 'index.html'))) fail('The server or the editor is not built. Run npm ci && npm run build at the repository root.');
const vendor = vendorDir(arch);
for (const key of ['node', 'headlessShell']) if (!existsSync(inLayout(vendor, key))) fail(`${inLayout(vendor, key)} is missing. Run node scripts/fetch-runtime.mjs --arch ${arch} --frozen.`);
const helper = join(appRoot, 'out', 'native', 'bogen-job.exe');
const helperInfo = existsSync(helper) ? peInfo(readFileSync(helper)) : null;
if (!helperInfo || helperInfo.machine !== arch || !helperInfo.cfg) fail(`${helper} is missing or not an MSVC ${arch} build with Control Flow Guard. Run node scripts/build-native.mjs (the MinGW check build is not shipped).`);

const version = JSON.parse(readFileSync(join(repoRoot, 'packages', 'server', 'package.json'), 'utf8')).version;

// ---------------------------------------------------------------- the Electron app folder and the icon

run(process.execPath, [join(appRoot, 'scripts', 'build.mjs'), '--flavor', flavor, ...(values['update-feed'] ? ['--update-feed', values['update-feed']] : [])]);
run(process.execPath, [join(appRoot, 'scripts', 'make-icon.mjs')]);
const icon = join(outDir, 'icon', 'Bogen.ico');

// ---------------------------------------------------------------- stage resources

const stage = join(outDir, `stage-${arch}`);
rmSync(stage, { recursive: true, force: true });
mkdirSync(join(stage, 'server'), { recursive: true });
cpSync(serverDist, join(stage, 'server', 'dist'), { recursive: true });
writeFileSync(join(stage, 'server', 'package.json'), `${JSON.stringify({ name: 'bogen-design', version, private: true, type: 'module' }, null, 2)}\n`);

const { packages, merged } = shippedPackages(repoRoot);
const modules = join(stage, 'server', 'node_modules');
for (const { path, groups } of merged.values()) {
  if (!groups.has('npm')) continue;
  const entry = packages[path];
  const name = nameOf(path);
  const target = join(modules, ...name.split('/'));
  if (isPlatform(entry)) {
    if (!(entry.os ?? []).includes('win32') || !(entry.cpu ?? []).includes(arch)) continue;
    if (!shipsOnWindows(name, arch)) continue;
    // The target's binary package: from the lock's URL, checked against the lock's integrity hash before use.
    const res = await fetch(entry.resolved);
    if (!res.ok) fail(`${entry.resolved}: HTTP ${res.status}`);
    const bytes = Buffer.from(await res.arrayBuffer());
    const [algo, expected] = entry.integrity.split('-');
    if (createHash(algo).update(bytes).digest('base64') !== expected) fail(`${name}: the download does not match package-lock.json's integrity. Refusing it.`);
    const tgz = join(outDir, `${name.replace('/', '-')}.tgz`);
    writeFileSync(tgz, bytes);
    mkdirSync(target, { recursive: true });
    run(system32('tar.exe'), ['-xzf', tgz, '-C', target, '--strip-components', '1']);
    continue;
  }
  const from = join(repoRoot, ...path.split('/'));
  if (!existsSync(from)) fail(`${path} is not installed. Run npm ci at the repository root.`);
  cpSync(from, target, { recursive: true, dereference: true });
}

// Exactly the two runtimes runtime.json names, each folder whole.
for (const key of ['node', 'headlessShell']) {
  const rel = dirname(runtime.layout[key]);
  cpSync(join(vendor, ...rel.split('/')), join(stage, ...rel.split('/')), { recursive: true });
}
mkdirSync(join(stage, 'bin'), { recursive: true });
cpSync(helper, inLayout(stage, 'jobHelper'));
cpSync(join(appRoot, 'resources', 'bin', 'bogen.cjs'), inLayout(stage, 'launcher'));

const licenses = join(stage, 'licenses');
mkdirSync(licenses, { recursive: true });
cpSync(join(repoRoot, 'LICENSE'), join(licenses, 'Bogen-LICENSE.txt'));
cpSync(join(repoRoot, 'LICENSE-EXCEPTION.md'), join(licenses, 'Bogen-LICENSE-EXCEPTION.md'));
cpSync(join(repoRoot, 'THIRD_PARTY_NOTICES.md'), join(licenses, 'THIRD_PARTY_NOTICES.md'));
cpSync(join(vendor, 'runtime', 'node', 'LICENSE'), join(licenses, 'Node.js-LICENSE.txt'));
const shellDir = dirname(inLayout(vendor, 'headlessShell'));
for (const f of readdirSync(shellDir)) if (/license|notice|credits/i.test(f)) cpSync(join(shellDir, f), join(licenses, `chrome-headless-shell-${f}`));
writeFileSync(join(licenses, 'README.txt'), [
  'Licenses of what Bogen for Windows contains.',
  '',
  'Bogen-LICENSE.txt         Bogen, GPL-3.0-or-later, the Windows app included.',
  'Bogen-LICENSE-EXCEPTION.md  The additional permission for the code Bogen writes into your exports.',
  'THIRD_PARTY_NOTICES.md    Packages bundled into the server, the editor and the shader runtime, and those next to it.',
  'Electron-*                Electron (MIT) and Chromium with its third-party components.',
  'Node.js-LICENSE.txt       Node.js and its bundled dependencies.',
  'chrome-headless-shell-*   Chrome for Testing headless shell, used for exports and screenshots.',
  'bogen-job.exe             Bogen\'s own Job Object helper (GPL-3.0-or-later), built from apps/windows/native/bogen-job.c.',
  'Icons                     Bogen\'s mark, drawn in code (apps/windows/src/main/icon.ts) from apps/editor/public/icons/icon.svg.',
  '',
].join('\r\n'));

// ---------------------------------------------------------------- package

const out = join(outDir, 'package');
rmSync(out, { recursive: true, force: true });
const [built] = await packager({
  dir: join(outDir, 'app'),
  out,
  name: runtime.productName,
  executableName: runtime.executableName,
  platform: 'win32',
  arch,
  electronVersion: runtime.electron.version,
  appVersion: version,
  buildVersion: version,
  appCopyright: 'Free and open source under GPL-3.0-or-later.',
  asar: true,
  icon,
  win32metadata: {
    CompanyName: 'Bogen',
    FileDescription: 'Bogen',
    ProductName: 'Bogen',
    InternalName: 'Bogen',
    OriginalFilename: `${runtime.executableName}.exe`,
    // Never elevated: per-user app, per-user data.
    'requested-execution-level': 'asInvoker',
  },
  extraResource: ['server', 'runtime', 'bin', 'licenses'].map((d) => join(stage, d)),
  prune: false,
  overwrite: true,
  quiet: true,
  // Electron's zip from its GitHub release, checked against the SHASUMS256.txt that release publishes.
  download: { checksums: JSON.parse(readFileSync(join(appRoot, 'node_modules', 'electron', 'checksums.json'), 'utf8')) },
  // Release only: Bogen.exe, its DLLs, node.exe, bogen-job.exe and the headless shell, Authenticode signed.
  ...(release ? { windowsSign: windowsSignOptions(signing) } : {}),
});
const exe = join(built, `${runtime.executableName}.exe`);
for (const f of ['LICENSE', 'LICENSES.chromium.html']) {
  if (!existsSync(join(built, f))) fail(`Electron's ${f} is missing from the packaged output. Refusing to ship without it.`);
  cpSync(join(built, f), join(built, 'resources', 'licenses', `Electron-${f}`));
}
for (const forbidden of [join('server', 'integrations'), 'portrait-background']) {
  if (existsSync(join(built, 'resources', forbidden))) fail(`resources\\${forbidden} must not ship on Windows.`);
}

// ---------------------------------------------------------------- fuses

// Electron features Bogen never uses, switched off in Bogen.exe itself, so it cannot be turned into a general Node
// interpreter or have code injected through environment variables or command line switches. A signed release is
// signed above, before this: flipping fuses changes the binary, so for a release the order is flip, then sign again.
await flipFuses(exe, {
  version: FuseVersion.V1,
  [FuseV1Options.RunAsNode]: false,
  [FuseV1Options.EnableCookieEncryption]: true,
  [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
  [FuseV1Options.EnableNodeCliInspectArguments]: false,
  [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
  [FuseV1Options.OnlyLoadAppFromAsar]: true,
  [FuseV1Options.LoadBrowserProcessSpecificV8Snapshot]: false,
  [FuseV1Options.GrantFileProtocolExtraPrivileges]: false,
});
if (release) {
  const { sign } = await import('@electron/windows-sign');
  await sign({ ...windowsSignOptions(signing), files: [exe] });
}

// ---------------------------------------------------------------- place

const dest = join(releaseDir, flavor, arch);
rmSync(dest, { recursive: true, force: true });
mkdirSync(dest, { recursive: true });
const folder = join(dest, `${runtime.productName}-win32-${arch}`);
renameSync(built, folder);
writeFileSync(join(folder, 'resources', 'BUILD.txt'), `${BUILD_NOTES[flavor]}\r\nBogen ${version} for Windows ${arch}\r\n`);
process.stdout.write(`\n${FLAVOR_WORDS[flavor]} Bogen ${version} for Windows ${arch}: ${folder}\n`);
process.stdout.write(`Next: node scripts/installer.mjs --arch ${arch} --flavor ${flavor}, then node scripts/verify-app.mjs --app "${folder}" --flavor ${flavor}\n`);
