#!/usr/bin/env node
// Downloads the runtimes Bogen for Windows bundles, as pinned in runtime.json, and verifies them:
//
//   vendor\<arch>\runtime\node\node.exe                              official Node.js for Windows (node.exe and LICENSE)
//   vendor\<arch>\runtime\headless-shell\chrome-headless-shell.exe   Chrome for Testing's headless shell with every
//                                                                    file of its archive (licenses, paks, ICU, DLLs)
//
//   node scripts/fetch-runtime.mjs --arch x64 [--frozen]
//
// Verification, before anything is unpacked:
// - Node: the zip's size and SHA-256 must equal the pins in runtime.json, AND its SHA-256 must be listed for that file
//   in nodejs.org's SHASUMS256.txt for that version.
// - Headless shell: Chrome for Testing publishes no checksum list, so the size and SHA-256 pinned in runtime.json are
//   the check (an observation of the complete official archive, recorded with its provenance there).
// - --frozen (CI and releases) refuses an unpinned file. Without it, an unpinned hash is printed for review.
// - After unpacking: the binaries must report the pinned versions, and the shell's must meet the browser floor.
// Unpacking uses %SystemRoot%\System32\tar.exe (bsdtar, part of Windows 10 1803 and later), by absolute path.

import { copyFileSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parseArgs } from 'node:util';
import { archArg, fail, headlessShellVersion, inLayout, output, requireWindows, run, runtime, sha256File, system32, template, vendorDir, versionAtLeast } from './lib.mjs';

const { values } = parseArgs({ options: { arch: { type: 'string' }, frozen: { type: 'boolean' } } });
requireWindows('fetch-runtime');
const arch = archArg(values.arch);
const frozen = Boolean(values.frozen);
const dest = vendorDir(arch);
const cache = join(dest, '..', 'cache');
mkdirSync(cache, { recursive: true });

async function download(url, file) {
  if (existsSync(file)) return file;
  process.stdout.write(`Downloading ${url}\n`);
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok) fail(`${url}: HTTP ${res.status}`);
  const part = `${file}.part`;
  writeFileSync(part, Buffer.from(await res.arrayBuffer()));
  renameSync(part, file);
  return file;
}

async function checkPinned(what, file, pin, bytes) {
  const actual = await sha256File(file);
  const size = statSync(file).size;
  if (bytes && size !== bytes) {
    rmSync(file, { force: true });
    fail(`${what}: ${size} bytes, the pin says ${bytes}. Refusing it (removed from the cache).`);
  }
  if (pin && pin !== actual) {
    rmSync(file, { force: true });
    fail(`${what}: SHA-256 ${actual} does not match the pinned ${pin}. Refusing it (removed from the cache).`);
  }
  if (!pin) {
    if (frozen) fail(`${what}: no SHA-256 is pinned in runtime.json, and --frozen refuses unpinned files. Observed ${actual}.`);
    process.stdout.write(`UNPINNED ${what}: sha256 ${actual}, ${size} bytes. Review, then pin it in runtime.json.\n`);
  }
  return actual;
}

const tar = system32('tar.exe');
if (!existsSync(tar)) fail(`${tar} is missing; it ships with Windows 10 1803 and later.`);

// ---------------------------------------------------------------- Node.js

{
  const v = runtime.node.version;
  const url = template(runtime.node.url, { version: v, arch });
  const name = url.split('/').pop();
  const zip = await download(url, join(cache, name));
  const actual = await checkPinned(`node-v${v}-win-${arch}`, zip, runtime.node.sha256[arch], runtime.node.bytes?.[arch]);
  const sums = await (await fetch(template(runtime.node.shasums, { version: v }))).text();
  const listed = sums.split('\n').find((l) => l.trim().endsWith(`  ${name}`))?.split(/\s+/)[0];
  if (!listed) fail(`${name} is not listed in SHASUMS256.txt for Node ${v}.`);
  if (listed !== actual) fail(`${name}: SHA-256 ${actual} differs from nodejs.org's ${listed}. Refusing it.`);

  const unpack = join(cache, `node-${arch}`);
  rmSync(unpack, { recursive: true, force: true });
  mkdirSync(unpack, { recursive: true });
  run(tar, ['-xf', zip, '-C', unpack]);
  const top = join(unpack, readdirSync(unpack)[0]);
  const nodeExe = inLayout(dest, 'node');
  const target = dirname(nodeExe);
  rmSync(target, { recursive: true, force: true });
  mkdirSync(target, { recursive: true });
  // Only the interpreter: the server needs no npm, corepack or headers inside the app.
  copyFileSync(join(top, 'node.exe'), nodeExe);
  copyFileSync(join(top, 'LICENSE'), join(target, 'LICENSE'));
  if (arch === process.arch) {
    const reported = output(nodeExe, ['--version']);
    if (reported !== `v${v}`) fail(`The bundled node.exe says ${reported}, expected v${v}.`);
  }
  process.stdout.write(`Node ${v} (${arch}) ready, sha256 ${actual}\n`);
}

// ---------------------------------------------------------------- headless shell

{
  const v = runtime.headlessShell.version;
  if (!versionAtLeast(v, runtime.browserFloor)) fail(`The pinned headless shell ${v} is below the browser floor ${runtime.browserFloor}.`);
  const platform = runtime.headlessShell.platforms[arch];
  const url = template(runtime.headlessShell.url, { version: v, platform });
  const zip = await download(url, join(cache, `chrome-headless-shell-${v}-${platform}.zip`));
  const actual = await checkPinned(`chrome-headless-shell-${v}-${platform}`, zip, runtime.headlessShell.sha256[arch], runtime.headlessShell.bytes?.[arch]);
  const unpack = join(cache, `shell-${arch}`);
  rmSync(unpack, { recursive: true, force: true });
  mkdirSync(unpack, { recursive: true });
  run(tar, ['-xf', zip, '-C', unpack]);
  const top = join(unpack, readdirSync(unpack).find((d) => d.startsWith('chrome-headless-shell')));
  const executable = inLayout(dest, 'headlessShell');
  const target = dirname(executable);
  rmSync(target, { recursive: true, force: true });
  mkdirSync(dirname(target), { recursive: true });
  renameSync(top, target);
  if (!existsSync(executable)) fail(`${executable} is not in the archive where runtime.json's layout expects it.`);
  // The binary's own answer (lib.mjs headlessShellVersion): it must be exactly the pinned version, which is at or above
  // the browser floor (checked above). Nothing is accepted when it reports none.
  let reported;
  try {
    reported = headlessShellVersion(executable);
  } catch (e) {
    fail(e.message);
  }
  if (reported.version !== v) fail(`The headless shell reports ${reported.version} (${reported.source}), expected ${v}.`);
  process.stdout.write(`chrome-headless-shell ${v} (${arch}) ready, version from ${reported.source}, sha256 ${actual}\n`);
}
