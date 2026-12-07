// The Windows backend supervisor against real processes on this machine (Linux here and in Linux CI; the native
// Windows runner runs it too). A stand-in server answers /api/status like Bogen in token mode: 401 without the app's
// key. On Linux and macOS a stand-in "helper" (a Node script started through its shebang, which only POSIX can do)
// passes its stdin and argv through to the server the way bogen-job.exe does, so the polite stop is exercised end to
// end. On Windows the job cases run against the real compiled bogen-job.exe (BOGEN_JOB_HELPER_UNDER_TEST, built by
// scripts/build-native.mjs) and additionally assert that ending the helper ended the server through its Job Object;
// without that helper they are skipped by name, never run against a POSIX stand-in. The Job Object's own guarantees
// (parent exits first, detached grandchildren) are proven by test/native/job-object.test.ts.

import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Backend, probeBogen, type BackendDeps } from '../src/main/backend.ts';

const KEY = 'f0'.repeat(32);

const FAKE_SERVER = `
const { createServer } = require('node:http');
const { writeFileSync } = require('node:fs');
const { join } = require('node:path');
const port = Number(process.env.BOGEN_PORT);
writeFileSync(join(process.env.BOGEN_HOME, 'server.json'), JSON.stringify({ pid: process.pid, port, instance: process.env.BOGEN_INSTANCE_ID }));
if (process.env.FAKE_CRASH_AFTER) setTimeout(() => process.exit(3), Number(process.env.FAKE_CRASH_AFTER));
createServer((req, res) => {
  if (req.headers.authorization !== 'Bearer ' + process.env.BOGEN_TOKEN) { res.statusCode = 401; return res.end('{}'); }
  if (req.url === '/api/status') return res.end(JSON.stringify({ version: '0.1.0', pid: process.pid, instance: process.env.BOGEN_INSTANCE_ID, helper: process.env.BOGEN_JOB_HELPER || null }));
  res.statusCode = 404; res.end();
}).listen(port, '127.0.0.1');
if (process.env.BOGEN_EXIT_WITH_STDIN === '1') process.stdin.on('end', () => process.exit(0)).resume();
`;

// Like bogen-job.exe's argv contract: --parent <pid> -- <program> <args...>, standard handles passed on.
const FAKE_HELPER = `
const { spawn } = require('node:child_process');
const argv = process.argv.slice(2);
if (argv[0] !== '--parent' || argv[2] !== '--') process.exit(120);
const child = spawn(argv[3], argv.slice(4), { stdio: 'inherit' });
child.on('exit', (code) => process.exit(code ?? 1));
`;

const WINDOWS = process.platform === 'win32';
const NATIVE_HELPER = process.env.BOGEN_JOB_HELPER_UNDER_TEST ?? '';
/** The helper for job cases: the compiled one on Windows, the shebang stand-in elsewhere. */
const jobHelper = () => (WINDOWS ? NATIVE_HELPER : helperScript);
const jobCase = !WINDOWS || NATIVE_HELPER.length > 0;

let dir: string;
let serverScript: string;
let helperScript: string;
const servers: Server[] = [];
const started = new Set<number>();

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

async function until(fn: () => boolean | Promise<boolean>, ms = 8000): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('Timed out');
}

async function freePort(): Promise<number> {
  const s = createServer();
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  const port = (s.address() as AddressInfo).port;
  await new Promise((r) => s.close(r));
  return port;
}

function deps(over: Partial<BackendDeps> = {}): BackendDeps & { killed: number[]; trees: number[] } {
  const killed: number[] = [];
  const trees: number[] = [];
  return {
    killed, trees,
    spawn: (command, args, options) => {
      const child = spawn(command, args, options);
      if (child.pid) started.add(child.pid);
      return child;
    },
    probe: (port) => probeBogen(port, KEY, 1000),
    kill: (pid) => {
      killed.push(pid);
      process.kill(pid, 'SIGKILL');
    },
    killTree: async (pid) => {
      trees.push(pid);
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        // Gone.
      }
    },
    alive,
    previousServer: () => null,
    newInstance: () => Math.random().toString(16).slice(2).padEnd(32, '0').slice(0, 32),
    reap: async () => {},
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    now: () => Date.now(),
    log: () => {},
    ...over,
  };
}

function backend(port: number, d: BackendDeps, helper: string | null, extraEnv: NodeJS.ProcessEnv = {}): Backend {
  return new Backend({
    node: process.execPath, cli: serverScript, jobHelper: helper, appPid: process.pid, port,
    env: { ...process.env, BOGEN_HOME: dir, BOGEN_TOKEN: KEY, ...extraEnv }, cwd: dir, readyTimeoutMs: 10_000, stopTimeoutMs: 3000, backoffMs: [50],
  }, d);
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'bogen win backend Zoë '));
  serverScript = join(dir, 'fake-server.cjs');
  helperScript = join(dir, 'fake-helper.cjs');
  writeFileSync(serverScript, FAKE_SERVER);
  writeFileSync(helperScript, `#!${process.execPath}\n${FAKE_HELPER}`, { mode: 0o755 });
});

afterEach(async () => {
  for (const s of servers.splice(0)) await new Promise((r) => s.close(r));
  for (const pid of started) if (alive(pid)) process.kill(pid, 'SIGKILL');
  started.clear();
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

describe('the Windows backend supervisor (real processes)', () => {
  it('is ready only when the server answers with the app key and this launch\'s instance id, and stops politely through stdin', async () => {
    const port = await freePort();
    const d = deps();
    const b = backend(port, d, null);
    const state = await b.start();
    expect(state).toMatchObject({ phase: 'ready', owned: 'tree' });
    const anonymous = await fetch(`http://127.0.0.1:${port}/api/status`);
    expect(anonymous.status).toBe(401);
    const pid = state.pid!;
    await b.stop();
    expect(b.current.phase).toBe('stopped');
    expect(alive(pid)).toBe(false);
    // It went on its own when stdin closed: nothing was killed.
    expect(d.trees).toEqual([]);
    expect(d.killed).toEqual([]);
  });

  it.runIf(jobCase)('runs the server under the helper, which passes argv and stdin on; the server learns the helper for its agents', async () => {
    const port = await freePort();
    const d = deps();
    const b = backend(port, d, jobHelper());
    const state = await b.start();
    expect(state).toMatchObject({ phase: 'ready', owned: 'job' });
    const status = await (await fetch(`http://127.0.0.1:${port}/api/status`, { headers: { Authorization: `Bearer ${KEY}` } })).json() as { pid: number; helper: string };
    // The server is the helper's child: its pid is not the one spawn() returned, and identity came from the instance id.
    expect(status.helper).toBe(jobHelper());
    expect(state.pid).toBe(status.pid);
    await b.stop();
    expect(alive(status.pid)).toBe(false);
    expect(d.killed).toEqual([]);
  });

  it.runIf(jobCase)('ends a server that ignores stdin: the helper is terminated (its job ends the tree on Windows)', async () => {
    const port = await freePort();
    writeFileSync(serverScript, FAKE_SERVER.replace("if (process.env.BOGEN_EXIT_WITH_STDIN === '1') process.stdin.on('end', () => process.exit(0)).resume();", 'process.stdin.resume();'));
    const d = deps();
    const b = backend(port, d, jobHelper());
    const state = await b.start();
    // On POSIX there is no job: the stand-in server outlives its killed helper, so the test ends it itself.
    started.add(state.pid!);
    await b.stop();
    expect(d.killed.length).toBe(1);
    expect(b.current.phase).toBe('stopped');
    // On Windows the real helper's job ended the server when the helper was terminated.
    if (WINDOWS) await until(() => !alive(state.pid!), 10_000);
  }, 20_000);

  it('never takes another program on the port, or a Bogen with another key, for its own', async () => {
    const port = await freePort();
    const other = createServer((_req, res) => {
      res.statusCode = 401;
      res.end('{}');
    });
    servers.push(other);
    await new Promise<void>((r) => other.listen(port, '127.0.0.1', r));
    const d = deps();
    const state = await backend(port, d, null).start();
    expect(state).toMatchObject({ phase: 'failed', reason: { code: 'port-other', port } });
    expect(d.killed).toEqual([]);
    expect(d.trees).toEqual([]);
  });

  it('restarts a server that crashed after it was ready, and gives up after a crash loop', async () => {
    const port = await freePort();
    const d = deps();
    const b = new Backend({
      node: process.execPath, cli: serverScript, jobHelper: null, appPid: process.pid, port,
      env: { ...process.env, BOGEN_HOME: dir, BOGEN_TOKEN: KEY, FAKE_CRASH_AFTER: '600' }, cwd: dir, readyTimeoutMs: 10_000, backoffMs: [50], maxRestarts: 2,
    }, d);
    const phases: string[] = [];
    b.onChange((s) => phases.push(s.phase));
    await b.start();
    await until(() => b.current.phase === 'failed', 15_000);
    expect(b.current.reason?.code).toBe('crash-loop');
    expect(phases.filter((p) => p === 'restarting').length).toBeGreaterThanOrEqual(2);
  }, 20_000);
});
