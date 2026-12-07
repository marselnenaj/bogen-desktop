// Managed by Bogen. The `bogen` command of Bogen for Windows (resources\bin\bogen.cjs), run with the app's own Node:
//
//   "%LOCALAPPDATA%\Programs\Bogen\resources\runtime\node\node.exe" "%LOCALAPPDATA%\Programs\Bogen\resources\bin\bogen.cjs" mcp
//
// That is what Settings › Connect writes into Claude Code's or Codex's own MCP settings: two absolute paths and `mcp`,
// no secret. This file runs the app's own server code against the app's data folder, port and access key, so `bogen
// mcp` reaches the app. When the app is not running, `bogen mcp` starts Bogen.exe in the tray (BOGEN_WINDOWS_APP_EXE)
// instead of a server of its own.
//
// It reads, from the person's own profile, only:
//   %LOCALAPPDATA%\Bogen\cli.env      BOGEN_PORT=<digits>, nothing else is taken from it
//   %LOCALAPPDATA%\Bogen\session.key  64 hex digits, handed to the CLI as BOGEN_TOKEN in its environment
// and passes everything else of its environment through unchanged (credentials included). No shell is involved.

'use strict';

const { existsSync, readFileSync } = require('node:fs');
const { join, win32 } = require('node:path');
const { pathToFileURL } = require('node:url');

const resources = join(__dirname, '..');
const env = process.env;
const local = env.BOGEN_APP_LOCALAPPDATA && win32.isAbsolute(env.BOGEN_APP_LOCALAPPDATA) ? env.BOGEN_APP_LOCALAPPDATA
  : env.LOCALAPPDATA && win32.isAbsolute(env.LOCALAPPDATA) ? env.LOCALAPPDATA : join(require('node:os').homedir(), 'AppData', 'Local');
const support = join(local, 'Bogen');

function read(file) {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return '';
  }
}

// An explicit BOGEN_URL or BOGEN_PORT means the person points this command at another server: leave it to them.
if (!env.BOGEN_URL) {
  if (!env.BOGEN_PORT) {
    const port = /^BOGEN_PORT=(\d{4,5})\r?$/m.exec(read(join(support, 'cli.env')))?.[1];
    if (port && Number(port) >= 1024 && Number(port) <= 65535) env.BOGEN_PORT = port;
  }
  if (!env.BOGEN_TOKEN) {
    const key = read(join(support, 'session.key')).trim();
    if (/^[0-9a-f]{64}$/.test(key)) env.BOGEN_TOKEN = key;
  }
}
env.BOGEN_HOME = env.BOGEN_HOME || join(support, 'data');
// How MCP client configs start this command again: this node.exe and this file, both absolute.
env.BOGEN_SELF_COMMAND = process.execPath;
env.BOGEN_SELF_ARGS = JSON.stringify([__filename]);
const exe = join(resources, '..', 'Bogen.exe');
if (existsSync(exe)) env.BOGEN_WINDOWS_APP_EXE = exe;
// The app updates itself; the npm updater of the server code has nothing to do here.
env.BOGEN_UPDATE_CHECK = 'off';
// runtime.json's layout (a test keeps them equal).
const browser = join(resources, 'runtime', 'headless-shell', 'chrome-headless-shell.exe');
if (existsSync(browser)) env.BOGEN_BROWSER = browser;
const helper = join(resources, 'bin', 'bogen-job.exe');
if (existsSync(helper)) env.BOGEN_JOB_HELPER = helper;
// The export browser always keeps its sandbox. NODE_OPTIONS is removed for what the CLI starts (the server, its
// children); this node.exe read it already, as every node.exe does, from the person's own environment.
env.BOGEN_NO_SANDBOX = '0';
for (const key of Object.keys(env)) if (key.toUpperCase() === 'NODE_OPTIONS') delete env[key];

const cli = join(resources, 'server', 'dist', 'cli.js');
if (!existsSync(cli)) {
  process.stderr.write(`bogen: ${cli} is missing. Install Bogen for Windows again.\n`);
  process.exit(1);
}
import(pathToFileURL(cli).href).catch((e) => {
  process.stderr.write(`bogen: ${e && e.message ? e.message : e}\n`);
  process.exit(1);
});
