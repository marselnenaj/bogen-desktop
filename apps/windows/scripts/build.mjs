#!/usr/bin/env node
// Builds the Electron app folder apps/windows/out/app: the main process, the preload and the app-owned pages.
// Runs on any OS (it is plain esbuild); the native helper, the runtimes, packaging and the installer are Windows steps.
//
//   node scripts/build.mjs [--flavor dev|unsigned|release|store] [--update-feed https://…]
//
// The flavor says how the build reaches people (scripts/flavor.mjs):
//   dev       an unsigned development build: dev tools on, says so everywhere, never updates itself (the default)
//   unsigned  the public download before Authenticode signing: dev tools off, no updater; new versions are on bogen.dev
//   release   Authenticode signed: the updater may install a signed update (and still refuses one from another signer)
//   store     the Microsoft Store package (MSIX): signed by the Store, which also updates it; no updater of its own
// --release is the same as --flavor release. scripts/package.mjs passes the flavor; release needs signing.

import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { build } from 'esbuild';
import { appRoot as root, repoRoot as repo, runtime } from './lib.mjs';
import { flavorArg, FLAVOR_WORDS } from './flavor.mjs';

const out = join(root, 'out', 'app');
const { values } = parseArgs({ options: { flavor: { type: 'string' }, release: { type: 'boolean' }, 'update-feed': { type: 'string' } } });
const flavor = flavorArg(values);
const serverPkg = JSON.parse(readFileSync(join(repo, 'packages', 'server', 'package.json'), 'utf8'));

const feed = values['update-feed'] ?? '';
if (feed && !/^https:\/\/[^\s?#@]+$/.test(feed)) throw new Error('--update-feed must be a plain https URL without credentials.');
if (feed && flavor !== 'release') throw new Error(`--update-feed is for a signed release; a ${flavor} build has no updater.`);

function commit() {
  try {
    return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }).trim();
  } catch {
    return 'unknown';
  }
}

rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, 'dist'), { recursive: true });

const define = {
  __BOGEN_FLAVOR__: JSON.stringify(flavor),
  __BOGEN_UPDATE_FEED__: JSON.stringify(feed),
  __BOGEN_APP_ID__: JSON.stringify(runtime.appId),
  __BOGEN_BUILD__: JSON.stringify(commit()),
};

await build({
  entryPoints: [join(root, 'src', 'main', 'main.ts')],
  outfile: join(out, 'dist', 'main.cjs'),
  bundle: true, platform: 'node', format: 'cjs', target: 'node22', external: ['electron'], define, legalComments: 'none', logLevel: 'warning',
});
await build({
  entryPoints: [join(root, 'src', 'preload', 'preload.ts')],
  outfile: join(out, 'dist', 'preload.cjs'),
  bundle: true, platform: 'node', format: 'cjs', target: 'chrome140', external: ['electron'], legalComments: 'none', logLevel: 'warning',
});
await build({
  entryPoints: [join(root, 'src', 'shell', 'shell.ts')],
  outfile: join(out, 'shell', 'shell.js'),
  bundle: true, platform: 'browser', format: 'iife', target: 'chrome140', legalComments: 'none', logLevel: 'warning',
});
cpSync(join(root, 'src', 'shell', 'index.html'), join(out, 'shell', 'index.html'));
cpSync(join(root, 'src', 'shell', 'shell.css'), join(out, 'shell', 'shell.css'));

// The app's package.json: what Electron reads from app.asar. No dependencies: everything is bundled.
writeFileSync(join(out, 'package.json'), `${JSON.stringify({
  name: 'bogen', productName: runtime.productName, version: serverPkg.version, main: 'dist/main.cjs', license: 'GPL-3.0-or-later', private: true,
  description: 'Bogen for Windows', author: 'Bogen',
}, null, 2)}\n`);

console.log(`Built ${FLAVOR_WORDS[flavor]} app ${serverPkg.version} into ${out}${feed ? ` (update feed ${feed})` : ''}.`);
