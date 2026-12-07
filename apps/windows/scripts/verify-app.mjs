#!/usr/bin/env node
// Checks a built Bogen for Windows, natively. Windows only. Exits non-zero on the first failed check and prints what it
// checked. Never starts a real agent CLI or reaches a model provider: offline stand-ins come first on PATH.
//
//   node scripts/verify-app.mjs --app release\dev\x64\Bogen-win32-x64 [--installer <Bogen-Setup-….exe> --disposable-ci] [--flavor dev|unsigned|release] [--release]
//
// Structure: Bogen.exe (x64 GUI PE, version resources), Electron fuses, resources\ layout (server, node.exe, headless
//   shell, bogen-job.exe as an x64 console PE with ASLR/DEP/CFG, launcher), licenses, nothing of Omarchy's or macOS's,
//   Authenticode: Valid for a signed release; NotSigned for a development or public unsigned build, each marked so in
//   resources\BUILD.txt (scripts/flavor.mjs), and only a development build's setup program named -unsigned-dev.
// Runtimes: node.exe reports the pinned version; the headless shell's version resource meets the browser floor.
// The app itself (isolated LocalAppData under a path with a space and non-ASCII letters):
//   - starts its server under the Job Object helper; the server answers only with the app's key:
//     anonymous and wrong-key requests to /api/status, /, /api/files and /mcp get 401;
//   - with the key: the editor page, a design made and rendered to PNG by the app's own server and headless shell;
//   - the app's own MCP through its launcher (node.exe bogen.cjs mcp) initializes and lists tools, with no key in its argv;
//   - Bogen.exe --quit stops the app and its whole tree;
//   - Bogen.exe killed from outside (TerminateProcess, no /T): the Job Object ends the server and every recorded child.
// --installer (only with --disposable-ci on a GitHub-hosted runner, and only when no Bogen install, entry, association
//   or data folder exists): per-user silent install without elevation, Start menu shortcut, Apps entry, .bogen
//   association; the installed app starts in the runner's real %LOCALAPPDATA%\Bogen and makes a design; installing
//   again while it runs (an update) replaces it; uninstalling exits 0, removes app, shortcut and entry, and keeps the
//   real data folder (a random marker byte-identical, the designs index unchanged); SHA256SUMS.txt matches and a
//   corrupted copy does not.

import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { parseArgs } from 'node:util';
import { FuseState, FuseV1Options, getCurrentFuseWire } from '@electron/fuses';
import { appRoot, authenticodeOf, fail, headlessShellVersion, inLayout, output, peInfo, requireWindows, runtime, system32, versionAtLeast, windowsPowerShellEnv } from './lib.mjs';
import { BUILD_NOTES, flavorArg } from './flavor.mjs';

const { values } = parseArgs({ options: { app: { type: 'string' }, installer: { type: 'string' }, 'disposable-ci': { type: 'boolean' }, flavor: { type: 'string' }, release: { type: 'boolean' } } });
const flavor = flavorArg(values);
if (flavor === 'store') fail('verify-app checks the setup program builds (dev, unsigned, release); the Store package is checked by the Store.');
const release = flavor === 'release';
requireWindows('verify-app');
const appDir = values.app ?? fail('--app <path to the Bogen-win32-x64 folder> is required.');
const exe = join(appDir, `${runtime.executableName}.exe`);
const resources = join(appDir, 'resources');
const ok = (what) => process.stdout.write(`ok    ${what}\n`);
const check = (cond, what) => (cond ? ok(what) : fail(`FAILED ${what}`));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const powershell = system32(join('WindowsPowerShell', 'v1.0', 'powershell.exe'));
// Windows PowerShell 5.1 with its own module path (lib.mjs windowsPowerShellEnv), and stopping on errors.
const ps = (command, env = {}) => output(powershell, ['-NoProfile', '-NonInteractive', '-NoLogo', '-Command', `$ErrorActionPreference = 'Stop'; ${command}`], { env: windowsPowerShellEnv(process.env, env) });

// ---------------------------------------------------------------- structure

const exeInfo = peInfo(readFileSync(exe));
check(exeInfo?.machine === 'x64' && exeInfo.subsystem === 'gui', `Bogen.exe is an x64 GUI program (${JSON.stringify(exeInfo)})`);
const versionInfo = JSON.parse(ps('$v = (Get-Item -LiteralPath $env:F).VersionInfo; [pscustomobject]@{ product = $v.ProductName; description = $v.FileDescription; original = $v.OriginalFilename } | ConvertTo-Json -Compress', { F: exe }));
check(versionInfo.product === 'Bogen' && versionInfo.original === 'Bogen.exe', `version resources name Bogen (${JSON.stringify(versionInfo)})`);

const wire = await getCurrentFuseWire(exe);
const want = {
  RunAsNode: false, EnableCookieEncryption: true, EnableNodeOptionsEnvironmentVariable: false, EnableNodeCliInspectArguments: false,
  EnableEmbeddedAsarIntegrityValidation: true, OnlyLoadAppFromAsar: true, GrantFileProtocolExtraPrivileges: false,
};
for (const [name, on] of Object.entries(want)) check(wire[FuseV1Options[name]] === (on ? FuseState.ENABLE : FuseState.DISABLE), `fuse ${name} ${on ? 'on' : 'off'}`);

const node = inLayout(resources, 'node');
const shell = inLayout(resources, 'headlessShell');
const helper = inLayout(resources, 'jobHelper');
const launcher = inLayout(resources, 'launcher');
for (const p of [join(resources, 'app.asar'), join(resources, 'server', 'dist', 'cli.js'), join(resources, 'server', 'dist', 'editor', 'index.html'), node, shell, helper, launcher]) check(existsSync(p), `${p.slice(resources.length + 1)} is there`);
const helperInfo = peInfo(readFileSync(helper));
check(helperInfo?.machine === 'x64' && helperInfo.subsystem === 'console' && helperInfo.aslr && helperInfo.nx && helperInfo.cfg, `bogen-job.exe is an x64 console PE with ASLR, DEP and CFG (${JSON.stringify(helperInfo)})`);
for (const f of ['Bogen-LICENSE.txt', 'THIRD_PARTY_NOTICES.md', 'Node.js-LICENSE.txt', 'Electron-LICENSE', 'Electron-LICENSES.chromium.html']) check(existsSync(join(resources, 'licenses', f)), `licenses\\${f}`);
const esbuildExe = join(resources, 'server', 'node_modules', '@esbuild', 'win32-x64', 'esbuild.exe');
check(existsSync(esbuildExe), 'esbuild\'s Windows binary from the lock file');
const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? [join(dir, e.name), ...walk(join(dir, e.name))] : [join(dir, e.name)]));
const foreign = walk(resources).filter((p) => /portrait-background|integrations[\\/](omarchy|macos)|\.plist$|LaunchAgents/i.test(p));
check(foreign.length === 0, `nothing of Omarchy's or macOS's integrations ships${foreign.length ? `: ${foreign.slice(0, 5).join(', ')}` : ''}`);

// lib.mjs authenticodeOf: a known SignatureStatus or a failure, never an empty status (the fourth native CI run's).
const authenticode = (file) => {
  try {
    return authenticodeOf(file);
  } catch (e) {
    return fail(`FAILED reading the Authenticode signature of ${file}: ${e.message}`);
  }
};
const sig = authenticode(exe);
if (release) {
  check(sig.status === 'Valid', `Bogen.exe has a valid Authenticode signature (${sig.subject})`);
  for (const f of [node, helper, shell]) check(authenticode(f).status === 'Valid', `${basename(f)} is signed`);
} else {
  check(sig.status === 'NotSigned', `${flavor} build: Bogen.exe is not signed (${sig.status}), as expected`);
  check(readFileSync(join(resources, 'BUILD.txt'), 'utf8').startsWith(BUILD_NOTES[flavor]), `${flavor} build says what it is in resources\\BUILD.txt`);
}

// ---------------------------------------------------------------- runtimes

check(output(node, ['--version']) === `v${runtime.node.version}`, `bundled node.exe v${runtime.node.version}`);
let shellVersion;
try {
  shellVersion = headlessShellVersion(shell);
} catch (e) {
  fail(`FAILED ${e.message}`);
}
check(shellVersion.version === runtime.headlessShell.version && versionAtLeast(shellVersion.version, runtime.browserFloor), `headless shell ${shellVersion.version} (from ${shellVersion.source}) is the pinned ${runtime.headlessShell.version}, ≥ floor ${runtime.browserFloor}`);

// ---------------------------------------------------------------- the app, functionally

const offlineBin = join(appRoot, 'test', 'fixtures', 'offline-bin');
// Offline stand-ins first, then only Windows' own folders and the folder of the Node that runs this script.
const OFFLINE_PATH = [offlineBin, dirname(process.execPath), system32(''), join(system32(''), '..'), join(system32(''), 'WindowsPowerShell', 'v1.0')].join(';');
const started = new Set();

async function freePort() {
  const s = createServer();
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  const { port } = s.address();
  await new Promise((r) => s.close(r));
  return port;
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
}

async function waitFor(fn, ms, what) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn().catch(() => null);
    if (v) return v;
    await sleep(250);
  }
  throw new Error(`FAILED waiting for ${what}`);
}
const must = (cond, what) => {
  if (!cond) throw new Error(`FAILED ${what}`);
  ok(what);
};

/** Ends exactly the pids this script started (and their trees), never by name. */
function cleanup() {
  for (const pid of started) if (alive(pid)) spawnSync(system32('taskkill.exe'), ['/PID', String(pid), '/T', '/F'], { windowsHide: true });
  started.clear();
}

/** A fresh isolated LocalAppData: a space and non-ASCII letters, as in C:\Users\Zoë Müller. */
function isolatedHome(port) {
  const local = mkdtempSync(join(tmpdir(), 'Bogen verify Zoë Müller '));
  mkdirSync(join(local, 'Bogen'), { recursive: true });
  writeFileSync(join(local, 'Bogen', 'settings.json'), JSON.stringify({ port, welcomed: true, closeNoticeShown: true }));
  return local;
}

function appEnv(local, port) {
  // LOCALAPPDATA itself points at the isolated folder, so every flavor (a public or signed build ignores the development
  // override BOGEN_APP_LOCALAPPDATA) keeps out of the runner's real profile; the override stays for development builds.
  const env = { ...process.env, Path: OFFLINE_PATH, LOCALAPPDATA: local, BOGEN_APP_LOCALAPPDATA: local, BOGEN_PORT: String(port), BOGEN_NO_SANDBOX: '0' };
  delete env.PATH;
  return env;
}

async function startApp(file, local, port, env = appEnv(local, port)) {
  const child = spawn(file, [], { env, stdio: 'ignore', windowsHide: false });
  started.add(child.pid);
  const keyFile = join(local, 'Bogen', 'session.key');
  const key = await waitFor(async () => {
    const k = existsSync(keyFile) ? readFileSync(keyFile, 'utf8').trim() : '';
    return /^[0-9a-f]{64}$/.test(k) ? k : null;
  }, 30_000, 'the app to make its access key');
  const status = await waitFor(async () => {
    const r = await fetch(`http://127.0.0.1:${port}/api/status`, { headers: { Authorization: `Bearer ${key}` } });
    return r.ok ? r.json() : null;
  }, 90_000, 'the app to start its server');
  return { child, key, status };
}

const children = (local) => {
  try {
    return JSON.parse(readFileSync(join(local, 'Bogen', 'data', 'children.json'), 'utf8')).children ?? [];
  } catch {
    return [];
  }
};

async function functional(file, label) {
  const port = await freePort();
  const local = isolatedHome(port);
  try {
    const { child, key, status } = await startApp(file, local, port);
    must(typeof status.pid === 'number' && status.pid !== child.pid, `${label}: the server runs as its own process (pid ${status.pid}), started under bogen-job.exe`);
    started.add(status.pid);
    const base = `http://127.0.0.1:${port}`;

    // Anonymous and wrong-key requests: nothing.
    for (const [path, init] of [['/api/status', {}], ['/', {}], ['/api/files', {}], ['/mcp', { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'verify', version: '1' } } }) }]]) {
      const anon = await fetch(`${base}${path}`, init);
      must(anon.status === 401, `${label}: anonymous ${init.method ?? 'GET'} ${path} is refused (${anon.status})`);
      const wrong = await fetch(`${base}${path}`, { ...init, headers: { ...(init.headers ?? {}), Authorization: `Bearer ${'0'.repeat(64)}` } });
      must(wrong.status === 401, `${label}: a wrong key on ${path} is refused (${wrong.status})`);
    }
    const auth = { Authorization: `Bearer ${key}` };
    const editor = await fetch(`${base}/`, { headers: auth });
    must(editor.ok && (await editor.text()).includes('<div id="root"'), `${label}: the editor page answers with the app's key`);
    must(!readFileSync(join(local, 'Bogen', 'Logs', 'app.log'), 'utf8').includes(key), `${label}: app.log does not contain the access key`);
    must(!readFileSync(join(local, 'Bogen', 'Logs', 'backend.log'), 'utf8').includes(key), `${label}: backend.log does not contain the access key`);

    // A design made and rendered by the app's own server and its bundled headless shell, sandbox on.
    const made = await (await fetch(`${base}/api/welcome`, { method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' }, body: '{}' })).json();
    must(typeof made.id === 'string', `${label}: the server made a design (${made.id})`);
    const png = await fetch(`${base}/api/export`, { method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' }, body: JSON.stringify({ fileId: made.id, format: 'png', scale: 1 }) });
    const bytes = Buffer.from(await png.arrayBuffer());
    must(png.ok && bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) && bytes.length > 1000, `${label}: rendered it to PNG in the bundled headless shell (${bytes.length} bytes)`);
    const recorded = children(local);
    for (const c of recorded) started.add(c.pid);

    // The app's own MCP, through its launcher, as Claude Code or Codex would start it after Connect.
    const resourcesOf = join(dirname(file), 'resources');
    const mcp = spawn(inLayout(resourcesOf, 'node'), [inLayout(resourcesOf, 'launcher'), 'mcp'], { env: { ...appEnv(local, port), BOGEN_PORT: '' }, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    started.add(mcp.pid);
    must(!mcp.spawnargs.some((a) => a.includes(key)), `${label}: the MCP command line carries no key`);
    let buffer = '';
    mcp.stdout.setEncoding('utf8').on('data', (d) => { buffer += d; });
    const send = (msg) => mcp.stdin.write(`${JSON.stringify(msg)}\n`);
    send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'verify', version: '1' } } });
    await waitFor(async () => buffer.includes('"id":1'), 30_000, 'the app MCP to initialize');
    send({ jsonrpc: '2.0', method: 'notifications/initialized' });
    send({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    await waitFor(async () => buffer.includes('"id":2'), 30_000, 'the app MCP to list its tools');
    must(buffer.includes('"file_list"'), `${label}: the app's own MCP works through its launcher with the key from the profile`);
    mcp.stdin.end();
    await waitFor(async () => mcp.exitCode !== null || !alive(mcp.pid), 15_000, 'the MCP relay to end with its stdin');

    // Bogen.exe killed from outside, no chance to clean up: the Job Object must end the server and its children.
    const tree = [status.pid, ...recorded.map((c) => c.pid)];
    spawnSync(system32('taskkill.exe'), ['/PID', String(child.pid), '/F'], { windowsHide: true });
    await waitFor(async () => !alive(child.pid), 15_000, 'Bogen.exe to be gone');
    await waitFor(async () => tree.every((pid) => !alive(pid)), 20_000, `the server and its children (${tree.join(', ')}) to end with the app's job`);
    ok(`${label}: after Bogen.exe was killed, the server and ${recorded.length} recorded children are gone`);

    // Start again: the polite way out. Bogen.exe --quit asks the running instance, which stops its tree first.
    const again = await startApp(file, local, port);
    started.add(again.status.pid);
    spawnSync(file, ['--quit'], { env: appEnv(local, port), windowsHide: true, timeout: 30_000 });
    await waitFor(async () => !alive(again.child.pid) && !alive(again.status.pid), 30_000, 'Bogen.exe --quit to end the app and its server');
    ok(`${label}: Bogen.exe --quit ended the app and its server`);
    return local;
  } finally {
    cleanup();
  }
}

try {
  const local = await functional(exe, 'packaged app');
  rmSync(local, { recursive: true, force: true });
} catch (e) {
  cleanup();
  fail(e.message);
}

// ---------------------------------------------------------------- the installer

if (values.installer) {
  // Installing and uninstalling change the account they run in (Programs folder, Start menu, HKCU). That is only done
  // on a disposable GitHub-hosted runner, asked for explicitly, and only when nothing of Bogen is there yet: never on a
  // developer's or anyone's own machine, and never over an existing install or existing designs.
  if (!values['disposable-ci'] || process.env.GITHUB_ACTIONS !== 'true' || process.env.RUNNER_ENVIRONMENT !== 'github-hosted') {
    fail('--installer installs into and uninstalls from this Windows account. It runs only on a disposable GitHub-hosted runner with --disposable-ci (GITHUB_ACTIONS=true, RUNNER_ENVIRONMENT=github-hosted). Nothing was installed.');
  }
  const local = process.env.LOCALAPPDATA;
  if (!local || !/^[A-Za-z]:\\/.test(local)) fail('LOCALAPPDATA is not an absolute folder.');
  const programs = join(local, 'Programs', runtime.productName);
  const realData = join(local, 'Bogen');
  const shortcut = join(process.env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs', `${runtime.productName}.lnk`);
  const regQuery = (args) => spawnSync(system32('reg.exe'), ['query', ...args], { encoding: 'utf8', windowsHide: true });
  const uninstallEntries = () => regQuery(['HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall', '/s', '/f', runtime.productName, '/d']);
  // Preflight: a fresh profile, or nothing happens.
  check(!existsSync(programs), `no Bogen is installed in ${programs} yet`);
  check(!existsSync(realData), `no Bogen data folder exists in ${realData} yet (nothing of anyone's could be touched)`);
  check(!existsSync(shortcut), 'no Bogen Start menu shortcut exists yet');
  check(!/DisplayName\s+REG_SZ\s+Bogen/.test(uninstallEntries().stdout ?? ''), 'no Bogen uninstall entry exists yet');
  check(regQuery(['HKCU\\Software\\Classes\\.bogen']).status !== 0, 'no .bogen association exists yet');

  const setup = values.installer;
  const sums = readFileSync(join(dirname(setup), 'SHA256SUMS.txt'), 'utf8');
  const digest = (f) => createHash('sha256').update(readFileSync(f)).digest('hex');
  check(sums.includes(`${digest(setup)}  ${basename(setup)}`), 'SHA256SUMS.txt matches the setup program');
  const corruptDir = mkdtempSync(join(tmpdir(), 'bogen-corrupt-'));
  try {
    const bad = join(corruptDir, basename(setup));
    copyFileSync(setup, bad);
    const bytes = readFileSync(bad);
    bytes[bytes.length >> 1] ^= 0xff;
    writeFileSync(bad, bytes);
    check(!sums.includes(`${digest(bad)}  `), 'a corrupted copy of the setup program does not match SHA256SUMS.txt');
  } finally {
    rmSync(corruptDir, { recursive: true, force: true });
  }
  if (release) check(authenticode(setup).status === 'Valid', 'the setup program is validly signed');
  else check(authenticode(setup).status === 'NotSigned' && basename(setup).includes('unsigned-dev') === (flavor === 'dev'), `${flavor} setup program is unsigned, and named -unsigned-dev only as a development build`);

  const installed = join(programs, `${runtime.executableName}.exe`);
  const run = (file, args) => spawnSync(file, args, { windowsHide: true, timeout: 300_000 });
  // Silent, per user: it must neither ask for nor get administrator rights.
  const install = run(setup, ['/S']);
  check(install.status === 0 && existsSync(installed), `per-user silent install into ${programs} (exit ${install.status})`);
  check(existsSync(shortcut), 'Start menu shortcut');
  const uninstallKeys = uninstallEntries().stdout ?? '';
  check(/DisplayName\s+REG_SZ\s+Bogen/.test(uninstallKeys), 'listed in Apps (HKCU uninstall entry named Bogen)');
  const uninstallString = /UninstallString\s+REG_SZ\s+"([^"]+)"/.exec(uninstallKeys)?.[1];
  check(Boolean(uninstallString && existsSync(uninstallString) && uninstallString.toLowerCase().startsWith(programs.toLowerCase())), `uninstaller inside the install folder: ${uninstallString}`);
  check(regQuery(['HKCU\\Software\\Classes\\.bogen']).status === 0, '.bogen is associated for this user');

  try {
    // The installed app, in the runner's real profile: %LOCALAPPDATA%\Bogen is what the uninstaller could touch.
    const port = await freePort();
    mkdirSync(realData, { recursive: true });
    writeFileSync(join(realData, 'settings.json'), JSON.stringify({ port, welcomed: true, closeNoticeShown: true }));
    const realEnv = () => {
      const env = { ...process.env, Path: OFFLINE_PATH, BOGEN_NO_SANDBOX: '0' };
      delete env.PATH;
      delete env.BOGEN_APP_LOCALAPPDATA;
      return env;
    };
    const first = await startApp(installed, local, port, realEnv());
    started.add(first.status.pid);
    must(existsSync(join(realData, 'data', 'server.json')), 'the installed app keeps its data in the real %LOCALAPPDATA%\\Bogen\\data');
    const auth = { Authorization: `Bearer ${first.key}` };
    const made = await (await fetch(`http://127.0.0.1:${port}/api/welcome`, { method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' }, body: '{}' })).json();
    must(typeof made.id === 'string', `the installed app made a design (${made.id})`);
    // A marker with random content, in the real data folder, and its hash.
    const marker = join(realData, 'data', 'verify-marker.txt');
    const markerText = `kept ${randomBytes(16).toString('hex')}\n`;
    writeFileSync(marker, markerText);
    const markerHash = createHash('sha256').update(markerText).digest('hex');
    // The server writes its index a moment after a change: wait until it is there and stays the same for a second.
    const indexPath = join(realData, 'data', 'index.json');
    const indexBefore = await waitFor(async () => {
      if (!existsSync(indexPath)) return null;
      const first = digest(indexPath);
      await sleep(1000);
      return existsSync(indexPath) && digest(indexPath) === first ? first : null;
    }, 30_000, 'the designs index to be written');

    // An update over a running app: the installer closes Bogen from its install folder and replaces it.
    const reinstall = run(setup, ['/S', '--updated']);
    must(reinstall.status === 0 && existsSync(installed), `installing again while Bogen runs succeeds (exit ${reinstall.status})`);
    await waitFor(async () => !alive(first.child.pid), 60_000, 'the running app to be closed by the installer');
    await waitFor(async () => !alive(first.status.pid), 30_000, 'the old server to end with the closed app\'s job');
    ok('the running app and its server were closed for the update, nothing of them left');
    cleanup();

    // electron-builder's per-user uninstaller: /currentuser as in its UninstallString, /S for silent. It copies itself
    // to a temporary folder, starts that copy and exits 0; the removal itself is then awaited.
    const uninstall = run(uninstallString, ['/currentuser', '/S']);
    must(uninstall.status === 0, `the uninstaller started and exited 0 (exit ${uninstall.status})`);
    await waitFor(async () => !existsSync(installed), 120_000, 'the uninstaller to remove the app');
    await waitFor(async () => !/DisplayName\s+REG_SZ\s+Bogen/.test(uninstallEntries().stdout ?? ''), 60_000, 'the uninstall entry to go');
    must(!existsSync(installed), 'uninstall removes the app');
    must(!existsSync(shortcut), 'uninstall removes the Start menu shortcut');
    must(existsSync(marker) && createHash('sha256').update(readFileSync(marker)).digest('hex') === markerHash, 'uninstall keeps the real data folder: the marker is there with the same SHA-256');
    must(digest(join(realData, 'data', 'index.json')) === indexBefore, 'uninstall keeps the designs index unchanged');
  } catch (e) {
    cleanup();
    fail(e.message);
  }
}

process.stdout.write('\nAll checks passed.\n');
