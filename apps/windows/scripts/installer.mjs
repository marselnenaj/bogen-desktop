#!/usr/bin/env node
// Makes the setup program and the portable zip from a packaged Bogen for Windows (scripts/package.mjs). Windows only.
//
//   node scripts/installer.mjs --arch x64 [--flavor dev|unsigned|release|store] [--release]
//
// dev, unsigned and release make the setup program and the zip below. store makes the Store package (appx target)
// from the store flavor's app folder, with the identity Partner Center reserved, from the environment:
// BOGEN_STORE_IDENTITY_NAME, BOGEN_STORE_PUBLISHER (CN=…) and BOGEN_STORE_PUBLISHER_NAME. The Store signs it.
//
// The installer is electron-builder's NSIS target (https://www.electron.build/nsis), used on the already packaged and
// fused app (`prepackaged`), so the app folder that verify-app.mjs checks is exactly what gets installed:
//   - per user, one click, no administrator rights: %LOCALAPPDATA%\Programs\Bogen (perMachine false, no elevation)
//   - a Start menu shortcut "Bogen" with the app's AppUserModelID, no desktop shortcut
//   - an entry in Settings › Apps › Installed apps (HKCU uninstall key), with Bogen's icon and version
//   - .bogen files open in Bogen (per-user file association)
//   - uninstalling removes the app folder and the shortcut and keeps %LOCALAPPDATA%\Bogen (designs, settings, key)
//   - a running Bogen from the same install folder is closed before files are replaced (electron-builder's own check)
// The portable zip is the same app folder; it is not an installer and does not register anything.
// SHA256SUMS.txt lists both, for a person or CI to check a download before running it.
//
// Signing: a --release build signs the setup program and its uninstaller with the same configuration as the app
// (scripts/sign-config.mjs), through electron-builder's custom sign hook. A development build is unsigned and named so.

import { createHash } from 'node:crypto';
import { createReadStream, existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { archArg, fail, outDir, releaseDir, requireWindows, runtime } from './lib.mjs';
import { signConfig, windowsSignOptions } from './sign-config.mjs';
import { INSTALLER_TARGETS, STORE_TARGETS, installerConfig } from './installer-config.mjs';
import { FLAVOR_WORDS, flavorArg } from './flavor.mjs';

const { values } = parseArgs({ options: { arch: { type: 'string' }, flavor: { type: 'string' }, release: { type: 'boolean' } } });
requireWindows('installer');
const arch = archArg(values.arch);
const flavor = flavorArg(values);
const release = flavor === 'release';
const store = flavor === 'store'
  ? { identityName: process.env.BOGEN_STORE_IDENTITY_NAME ?? '', publisher: process.env.BOGEN_STORE_PUBLISHER ?? '', publisherDisplayName: process.env.BOGEN_STORE_PUBLISHER_NAME ?? '' }
  : undefined;
const signing = signConfig();
if (release && !signing.ok) fail(`--release needs Authenticode signing: ${signing.reason}`);

const folder = join(releaseDir, flavor, arch, `${runtime.productName}-win32-${arch}`);
if (!existsSync(join(folder, `${runtime.executableName}.exe`))) fail(`${folder} has no ${runtime.executableName}.exe. Run node scripts/package.mjs --arch ${arch} --flavor ${flavor} first.`);
const appMeta = JSON.parse(readFileSync(join(outDir, 'app', 'package.json'), 'utf8'));
const version = appMeta.version;
const icon = join(outDir, 'icon', 'Bogen.ico');
if (!existsSync(icon)) fail(`${icon} is missing; package.mjs makes it.`);
const output = join(releaseDir, flavor, arch, 'installer');
rmSync(output, { recursive: true, force: true });

const { build, Platform, Arch } = await import('electron-builder');

let windowsSign;
if (release) {
  const { sign } = await import('@electron/windows-sign');
  const options = windowsSignOptions(signing);
  windowsSign = async (task) => {
    await sign({ ...options, files: [task.path] });
  };
}

await build({
  targets: Platform.WINDOWS.createTarget(store ? STORE_TARGETS : INSTALLER_TARGETS, Arch[arch]),
  prepackaged: folder,
  projectDir: join(outDir, 'app'),
  publish: 'never',
  // installer-config.mjs; test/installer-config.test.ts validates this object against electron-builder's scheme.json.
  config: installerConfig({ runtime, output, buildResources: join(outDir, 'icon'), icon, flavor, ...(store ? { store } : {}), ...(windowsSign ? { sign: windowsSign } : {}) }),
});

const sha256 = (file) => new Promise((resolve, reject) => {
  const h = createHash('sha256');
  createReadStream(file).on('data', (d) => h.update(d)).on('end', () => resolve(h.digest('hex'))).on('error', reject);
});
const artifacts = readdirSync(output).filter((f) => /\.(exe|zip|appx|msix)$/i.test(f) && f.startsWith('Bogen'));
const setup = store ? artifacts.find((f) => /\.(appx|msix)$/i.test(f)) : artifacts.find((f) => f.startsWith('Bogen-Setup-') && f.endsWith('.exe'));
if (!setup) fail(`No ${store ? 'Store package' : 'setup program'} in ${output}: ${artifacts.join(', ')}`);
const lines = [];
for (const f of artifacts.sort()) lines.push(`${await sha256(join(output, f))}  ${f}`);
writeFileSync(join(output, 'SHA256SUMS.txt'), `${lines.join('\n')}\n`);
process.stdout.write(`\n${FLAVOR_WORDS[flavor]} ${store ? 'package' : 'installer'} for Bogen ${version} (${arch}):\n${lines.map((l) => `  ${l}`).join('\n')}\nin ${output}\n`);
if (!store) process.stdout.write(`Next: node scripts/verify-app.mjs --app "${folder}" --installer "${join(output, setup)}" --flavor ${flavor}\n`);
