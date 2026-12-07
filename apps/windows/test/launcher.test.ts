// The app's launcher (resources\bin\bogen.cjs), run for real with Node against a stand-in cli.js that prints what it
// got. Paths here are POSIX temp folders; the launcher only joins them, which works the same on Windows.

import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const KEY = 'c3'.repeat(32);
let root: string;
let resources: string;
let local: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'bogen launcher Zoë '));
  resources = join(root, 'Programs', 'Bogen', 'resources');
  local = join(root, 'Local');
  mkdirSync(join(resources, 'bin'), { recursive: true });
  mkdirSync(join(resources, 'server', 'dist'), { recursive: true });
  mkdirSync(join(local, 'Bogen'), { recursive: true });
  copyFileSync(new URL('../resources/bin/bogen.cjs', import.meta.url), join(resources, 'bin', 'bogen.cjs'));
  writeFileSync(join(resources, 'server', 'dist', 'cli.js'), "process.stdout.write(JSON.stringify({ argv: process.argv.slice(2), env: process.env }));\n");
  writeFileSync(join(local, 'Bogen', 'cli.env'), 'BOGEN_PORT=29991\r\nBOGEN_TOKEN=must-not-be-read\r\n');
  writeFileSync(join(local, 'Bogen', 'session.key'), `${KEY}\n`);
});

afterEach(() => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));

function launch(args: string[], env: NodeJS.ProcessEnv): { argv: string[]; env: Record<string, string> } {
  const r = spawnSync(process.execPath, [join(resources, 'bin', 'bogen.cjs'), ...args], { encoding: 'utf8', env: { PATH: process.env.PATH, ...env } });
  expect(r.status, r.stderr).toBe(0);
  return JSON.parse(r.stdout);
}

describe('the bogen launcher of Bogen for Windows', () => {
  it('reaches the app: its port from cli.env, its key from session.key in the environment, its data folder', () => {
    const out = launch(['mcp'], { BOGEN_APP_LOCALAPPDATA: local, ANTHROPIC_API_KEY: 'kept', NODE_OPTIONS: '--max-old-space-size=4096' });
    expect(out.argv).toEqual(['mcp']);
    expect(out.env.BOGEN_PORT).toBe('29991');
    expect(out.env.BOGEN_TOKEN).toBe(KEY);
    expect(out.env.BOGEN_HOME).toBe(join(local, 'Bogen', 'data'));
    expect(JSON.parse(out.env.BOGEN_SELF_ARGS!)).toEqual([join(resources, 'bin', 'bogen.cjs')]);
    expect(out.env.BOGEN_SELF_COMMAND).toBe(process.execPath);
    expect(out.env.BOGEN_UPDATE_CHECK).toBe('off');
    expect(out.env.BOGEN_NO_SANDBOX).toBe('0');
    // Credentials pass through; Node options do not reach what the CLI starts.
    expect(out.env.ANTHROPIC_API_KEY).toBe('kept');
    expect(out.env.NODE_OPTIONS).toBeUndefined();
    // Only BOGEN_PORT is taken from cli.env.
    expect(out.env.BOGEN_TOKEN).not.toBe('must-not-be-read');
  });

  it('leaves a person\'s own server alone: BOGEN_URL or BOGEN_PORT given means no app key is added', () => {
    const viaUrl = launch(['status'], { BOGEN_APP_LOCALAPPDATA: local, BOGEN_URL: 'http://127.0.0.1:4000' });
    expect(viaUrl.env.BOGEN_TOKEN).toBeUndefined();
    const viaPort = launch(['status'], { BOGEN_APP_LOCALAPPDATA: local, BOGEN_PORT: '4001' });
    expect(viaPort.env.BOGEN_PORT).toBe('4001');
    expect(viaPort.env.BOGEN_TOKEN).toBe(KEY);
  });

  it('ignores a damaged key and a damaged port', () => {
    writeFileSync(join(local, 'Bogen', 'session.key'), 'not-a-key');
    writeFileSync(join(local, 'Bogen', 'cli.env'), 'BOGEN_PORT=80\n');
    const out = launch(['mcp'], { BOGEN_APP_LOCALAPPDATA: local });
    expect(out.env.BOGEN_TOKEN).toBeUndefined();
    expect(out.env.BOGEN_PORT).toBeUndefined();
  });
});
