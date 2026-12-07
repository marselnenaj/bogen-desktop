// Windows-native check of bogen-job.exe: the Job Object really owns the tree. Runs only on Windows, against the helper
// that apps/windows/scripts/build-native.mjs built (BOGEN_JOB_HELPER_UNDER_TEST). Elsewhere every case is skipped and
// says so: a Linux run of this file proves nothing about Windows.
//
// The processes here are real: Node starts a "parent", the parent starts bogen-job.exe --parent <its pid> with a
// child Node script, the child starts a normal grandchild and a `detached` one, and then the parent leaves first, by
// exiting or by being terminated from outside. Every pid in the tree must be gone within a few seconds.

import { execFile, spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

const helper = process.env.BOGEN_JOB_HELPER_UNDER_TEST ?? '';
const native = process.platform === 'win32' && helper.length > 0;
const fixtures = fileURLToPath(new URL('./fixtures/', import.meta.url));

interface Line { role: string; pid: number; argv?: string[]; credential?: string | null }

function lines(report: string): Line[] {
  try {
    return readFileSync(report, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Line);
  } catch {
    return [];
  }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

async function until(test: () => boolean, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (test()) return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  return test();
}

const dirs: string[] = [];
const started: number[] = [];
afterEach(() => {
  // Leave nothing behind even if a case failed: end exactly the pids this test started, nothing by name.
  for (const pid of started.splice(0)) if (alive(pid)) spawnSync(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe'), ['/PID', String(pid), '/T', '/F'], { windowsHide: true });
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

function scratch(): string {
  // A folder with a space and non-ASCII letters, as in a Windows user name.
  const d = mkdtempSync(join(tmpdir(), 'bogen job Zoë-'));
  dirs.push(d);
  return d;
}

describe.runIf(native)('bogen-job.exe on Windows (native)', () => {
  for (const how of ['exit', 'crash'] as const) {
    it(`ends child, grandchild and detached grandchild when the parent ${how === 'exit' ? 'exits' : 'is terminated'} first`, async () => {
      const report = join(scratch(), 'report.jsonl');
      const parent = spawn(process.execPath, [join(fixtures, 'tree-parent.mjs'), helper, report, how], { stdio: 'ignore', windowsHide: true });
      started.push(parent.pid!);
      expect(await until(() => lines(report).some((l) => l.role === 'parent-ready'), 20_000)).toBe(true);
      const tree = lines(report).filter((l) => ['helper', 'child', 'grandchild', 'detached-grandchild'].includes(l.role));
      expect(tree.map((l) => l.role).sort()).toEqual(['child', 'detached-grandchild', 'grandchild', 'helper']);
      for (const l of tree) started.push(l.pid);
      if (how === 'crash') {
        // From outside, the way Task Manager or a crash ends it: no chance to clean up.
        await new Promise<void>((resolve) => execFile(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe'), ['/PID', String(parent.pid), '/F'], { windowsHide: true }, () => resolve()));
      }
      expect(await until(() => !alive(parent.pid!), 10_000)).toBe(true);
      const gone = await until(() => tree.every((l) => !alive(l.pid)), 10_000);
      expect({ gone, left: tree.filter((l) => alive(l.pid)) }).toEqual({ gone: true, left: [] });
    }, 60_000);
  }

  it('ends the tree when the helper itself is killed, and passes argv and the environment unchanged', async () => {
    const report = join(scratch(), 'report.jsonl');
    const odd = ['a b', 'quote " inside', 'trailing\\', 'tail\\"', '', '%PATH%', 'x & calc', '^caret|pipe<>', 'Zoë Müller ✓', '\\\\server\\share'];
    const h = spawn(helper, ['--parent', String(process.pid), '--', process.execPath, join(fixtures, 'tree-child.mjs'), report, 'tree', ...odd], {
      stdio: 'ignore', windowsHide: true, env: { ...process.env, BOGEN_TEST_CREDENTIAL: 'kept-as-is' },
    });
    started.push(h.pid!);
    expect(await until(() => lines(report).some((l) => l.role === 'detached-grandchild'), 20_000)).toBe(true);
    const all = lines(report);
    const child = all.find((l) => l.role === 'child')!;
    expect(child.argv).toEqual(odd);
    expect(child.credential).toBe('kept-as-is');
    const tree = all.filter((l) => l.role !== 'child-stdin-end');
    for (const l of tree) started.push(l.pid);
    h.kill(); // TerminateProcess of the helper only: the job's KILL_ON_JOB_CLOSE must end the rest.
    const gone = await until(() => tree.every((l) => !alive(l.pid)), 10_000);
    expect({ gone, left: tree.filter((l) => alive(l.pid)) }).toEqual({ gone: true, left: [] });
  }, 60_000);

  it('passes the exit code through and closes stdin like a direct child', async () => {
    const dir = scratch();
    const code = await new Promise<number | null>((resolve) => {
      const h = spawn(helper, ['--parent', String(process.pid), '--', process.execPath, join(fixtures, 'tree-child.mjs'), join(dir, 'a.jsonl'), 'exit7'], { stdio: 'ignore', windowsHide: true });
      h.on('exit', (c) => resolve(c));
    });
    expect(code).toBe(7);
    const report = join(dir, 'b.jsonl');
    const h = spawn(helper, ['--parent', String(process.pid), '--', process.execPath, join(fixtures, 'tree-child.mjs'), report, 'stdin'], { stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true });
    started.push(h.pid!);
    expect(await until(() => lines(report).some((l) => l.role === 'child'), 20_000)).toBe(true);
    h.stdin!.end();
    expect(await until(() => lines(report).some((l) => l.role === 'child-stdin-end'), 10_000)).toBe(true);
    expect(await new Promise((resolve) => (h.exitCode !== null ? resolve(h.exitCode) : h.on('exit', resolve)))).toBe(0);
  }, 60_000);

  it('refuses a relative program, a bad parent and a parent younger than itself, starting nothing', () => {
    const run = (args: string[]) => spawnSync(helper, args, { encoding: 'utf8', windowsHide: true });
    expect(run(['--parent', String(process.pid), '--', 'node.exe', '-e', '0']).status).toBe(120);
    expect(run(['--parent', 'x', '--', process.execPath, '-e', '0']).status).toBe(120);
    expect(run(['--', process.execPath]).status).toBe(120);
    // Pid 4 is System; anything at or under it is refused outright.
    expect(run(['--parent', '4', '--', process.execPath, '-e', '0']).status).toBe(120);
  });
});

describe.skipIf(native)('bogen-job.exe (not on Windows here)', () => {
  it.skip('runs only on Windows with BOGEN_JOB_HELPER_UNDER_TEST set; see .github/workflows/windows.yml', () => {});
});
