// Ends what a dead backend left behind, and nothing else: the fallback for a server that ran without bogen-job.exe.
// With the helper, the Job Object already ended every process of the tree, and this finds nothing alive.
//
// The server writes every child it starts (agent CLIs, the headless render browser) to `<data>/children.json`
// (packages/server/src/child-registry.ts). After the backend exits, and before a new one starts, the app reads that file
// and ends a recorded child's tree only if the process with that pid
//   1. still exists, and
//   2. was created within a few seconds of when the server recorded it (Win32_Process.CreationDate),
// so a pid Windows has since given to an unrelated program is left alone. Windows has no process groups; the tree is
// ended with taskkill /PID <pid> /T /F (absolute path), by pid only.

import { execFile } from 'node:child_process';
import { readFileSync, rmSync } from 'node:fs';
import { win32 } from 'node:path';
import { windowsPowerShellEnv } from './update-core.ts';

export interface ChildRecord { pid: number; startedAt: number; kind: string }

const TOLERANCE_MS = 3000;

export function readChildren(file: string): ChildRecord[] {
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as { children?: unknown };
    if (!Array.isArray(parsed.children)) return [];
    return parsed.children.filter((c): c is ChildRecord => {
      const r = c as Record<string, unknown>;
      return Boolean(r) && Number.isInteger(r.pid) && (r.pid as number) > 4 && typeof r.startedAt === 'number' && Number.isFinite(r.startedAt) && typeof r.kind === 'string';
    });
  } catch {
    return [];
  }
}

/** Whether a live process is the recorded child: it was created when the record says. */
export function isRecordedChild(rec: ChildRecord, createdAt: number | null): boolean {
  if (createdAt === null) return false;
  return Math.abs(createdAt - rec.startedAt) <= TOLERANCE_MS;
}

const systemRoot = (env: NodeJS.ProcessEnv) => {
  const r = env.SystemRoot ?? env.SYSTEMROOT ?? 'C:\\Windows';
  return win32.isAbsolute(r) ? r : 'C:\\Windows';
};
export const powershellPath = (env: NodeJS.ProcessEnv = process.env) => win32.join(systemRoot(env), 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
export const taskkillPath = (env: NodeJS.ProcessEnv = process.env) => win32.join(systemRoot(env), 'System32', 'taskkill.exe');

/** PowerShell argv that prints one process's creation time (ISO, UTC), or nothing. The pid is a validated integer. */
export function creationTimeArgs(pid: number): string[] {
  if (!Number.isInteger(pid) || pid <= 4) throw new Error(`Not a pid: ${pid}`);
  return ['-NoProfile', '-NonInteractive', '-NoLogo', '-Command', `$p = Get-CimInstance -ClassName Win32_Process -Filter 'ProcessId=${pid}'; if ($p) { $p.CreationDate.ToUniversalTime().ToString('o') }`];
}

export function parseCreationTime(stdout: string): number | null {
  const t = Date.parse(stdout.trim());
  return Number.isFinite(t) ? t : null;
}

export function readCreationTime(pid: number, env: NodeJS.ProcessEnv = process.env): Promise<number | null> {
  return new Promise((resolve) => {
    execFile(powershellPath(env), creationTimeArgs(pid), { timeout: 8000, windowsHide: true, env: windowsPowerShellEnv(env) }, (err, stdout) => resolve(err ? null : parseCreationTime(String(stdout))));
  });
}

export function killTree(pid: number, env: NodeJS.ProcessEnv = process.env): Promise<void> {
  if (!Number.isInteger(pid) || pid <= 4) return Promise.resolve();
  return new Promise((resolve) => {
    execFile(taskkillPath(env), ['/PID', String(pid), '/T', '/F'], { timeout: 10_000, windowsHide: true }, () => resolve());
  });
}

export interface ReapDeps {
  createdAt(pid: number): Promise<number | null>;
  killTree(pid: number): Promise<void>;
  log(line: string): void;
}

export const systemReapDeps = (log: (line: string) => void): ReapDeps => ({ createdAt: (pid) => readCreationTime(pid), killTree: (pid) => killTree(pid), log });

/** Ends every recorded child that still is the recorded child, as a tree. Removes the file afterwards. */
export async function reapChildren(file: string, deps: ReapDeps): Promise<{ ended: ChildRecord[]; left: ChildRecord[] }> {
  const records = readChildren(file);
  const ended: ChildRecord[] = [];
  const left: ChildRecord[] = [];
  for (const rec of records) {
    if (isRecordedChild(rec, await deps.createdAt(rec.pid))) ended.push(rec);
    else left.push(rec);
  }
  for (const rec of ended) {
    deps.log(`reaper: ending ${rec.kind} tree ${rec.pid}, left by the server`);
    await deps.killTree(rec.pid);
  }
  for (const rec of left) deps.log(`reaper: left pid ${rec.pid} (${rec.kind}) alone: it is gone or is no longer the process Bogen started`);
  rmSync(file, { force: true });
  return { ended, left };
}
