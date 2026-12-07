// Starting a child whose whole tree Bogen owns, and ending it, on every platform.
//
// - Linux and macOS: the child leads a process group of its own (`detached: true`), and the group is signalled
//   (`kill(-pid)`), which reaches everything it started.
// - Windows, with Bogen for Windows: the child runs under `bogen-job.exe` (apps/windows/native/bogen-job.c), which puts
//   it in a Job Object with KILL_ON_JOB_CLOSE and no breakaway, and watches this server's pid. Ending the helper ends
//   the job, and with it every process in the tree; so does this server dying first, or the helper being killed.
//   The app passes the helper's absolute path in `BOGEN_JOB_HELPER`.
// - Windows without the helper (a plain `bogen serve` from npm): the child is started attached and hidden, and its tree
//   is ended by pid with `%SystemRoot%\System32\taskkill.exe /PID <pid> /T /F`. That only reaches the tree while its
//   processes are alive and linked; it is the weaker fallback, and docs/windows/architecture.md says so.
//
// Only a pid Bogen started itself is ever passed on; nothing is ended by name or by port.

import { execFile, type SpawnOptions } from 'node:child_process';
import { statSync } from 'node:fs';
import { win32 } from 'node:path';
import { assertWindowsCommandLine } from './win-exec.ts';

/** How a child's tree is owned: its POSIX group, a Windows job through the helper, or a Windows pid tree. */
export type Ownership = 'group' | 'job' | 'tree';

export interface OwnedPlan {
  file: string;
  args: string[];
  owned: Ownership;
  options: Pick<SpawnOptions, 'detached' | 'windowsHide'>;
}

/** Spawn options for a child that should be endable as a tree. */
export function treeSpawnOptions(platform: NodeJS.Platform = process.platform): Pick<SpawnOptions, 'detached' | 'windowsHide'> {
  return platform === 'win32' ? { detached: false, windowsHide: true } : { detached: true };
}

const HELPER = /^[A-Za-z]:\\[^"<>|?*\0]+\\bogen-job\.exe$/i;

/** `BOGEN_JOB_HELPER`, checked: an absolute path to a `bogen-job.exe` that exists. Null otherwise. */
export function jobHelperPath(env: NodeJS.ProcessEnv = process.env, isFile: (p: string) => boolean = fileExists): string | null {
  const p = env.BOGEN_JOB_HELPER;
  if (!p || p.length > 1024 || !HELPER.test(p) || !isFile(p)) return null;
  return p;
}

function fileExists(p: string): boolean {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
}

/**
 * The spawn for `file args` with its tree owned. On Windows with the helper: `bogen-job.exe --parent <this pid> --
 * <file> <args>`; `file` must then be absolute (win-exec.ts makes it so).
 */
export function ownedSpawn(file: string, args: string[], o: { platform?: NodeJS.Platform; env?: NodeJS.ProcessEnv; parentPid?: number; isFile?: (p: string) => boolean } = {}): OwnedPlan {
  const platform = o.platform ?? process.platform;
  if (platform !== 'win32') return { file, args, owned: 'group', options: { detached: true } };
  const helper = jobHelperPath(o.env ?? process.env, o.isFile);
  const options = { detached: false, windowsHide: true };
  if (helper && win32.isAbsolute(file)) {
    const wrapped = ['--parent', String(o.parentPid ?? process.pid), '--', file, ...args];
    // The helper's own line is the longest one; the child's, which the helper builds, is shorter.
    assertWindowsCommandLine(helper, wrapped);
    return { file: helper, args: wrapped, owned: 'job', options };
  }
  assertWindowsCommandLine(file, args);
  return { file, args, owned: 'tree', options };
}

/** The absolute taskkill.exe: never one from PATH or the working directory. */
export function taskkillPath(env: NodeJS.ProcessEnv = process.env): string {
  const root = env.SystemRoot ?? env.SYSTEMROOT ?? env.windir ?? 'C:\\Windows';
  return win32.join(win32.isAbsolute(root) ? root : 'C:\\Windows', 'System32', 'taskkill.exe');
}

/** taskkill's argv for one pid's whole tree. Validated: only a positive whole pid. */
export function taskkillArgs(pid: number): string[] {
  if (!Number.isInteger(pid) || pid <= 4) throw new Error(`Not a pid Bogen ends: ${pid}`);
  return ['/PID', String(pid), '/T', '/F'];
}

export interface TreeDeps {
  platform?: NodeJS.Platform;
  owned?: Ownership;
  kill?(pid: number, signal: NodeJS.Signals): void;
  run?(file: string, args: string[]): Promise<void>;
  env?: NodeJS.ProcessEnv;
}

const runFile = (file: string, args: string[]) => new Promise<void>((resolve) => {
  execFile(file, args, { timeout: 10_000, windowsHide: true }, () => resolve());
});

/**
 * Ends the tree of a child started with `ownedSpawn`. POSIX: the signal goes to its group. Windows job: the helper is
 * terminated, which closes the job and ends every process in it. Windows tree: taskkill /T /F, as Windows has no polite
 * stop for a console program without a window. Never throws.
 */
export async function signalTree(pid: number | undefined, signal: NodeJS.Signals, deps: TreeDeps = {}): Promise<void> {
  if (!pid) return;
  const platform = deps.platform ?? process.platform;
  const kill = deps.kill ?? process.kill;
  if (platform === 'win32') {
    if (deps.owned === 'job') {
      try {
        kill(pid, 'SIGKILL');
      } catch {
        // The helper is gone, and with it the job.
      }
      return;
    }
    try {
      await (deps.run ?? runFile)(taskkillPath(deps.env), taskkillArgs(pid));
    } catch {
      // Gone already, or not ours to end.
    }
    return;
  }
  try {
    kill(-pid, signal);
  } catch {
    // The group is gone.
  }
}
