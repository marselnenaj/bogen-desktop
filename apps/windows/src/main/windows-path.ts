// PATH for the backend, so it finds the person's own `claude` and `codex`.
//
// A Windows app started from the Start menu inherits Explorer's environment, which was read when the person signed in.
// A CLI installed since (Claude Code's native installer adds %USERPROFILE%\.local\bin, npm adds %APPDATA%\npm) is
// then missing from the app's PATH until the next sign-in. So the app reads the current user and system Path from
// the registry with %SystemRoot%\System32\reg.exe (no shell, fixed arguments), expands %VARIABLES% from its own
// environment, and puts that first, then its inherited PATH, then the usual install folders that exist.
//
// Only Path is read. API keys and other variables are not taken over or stripped: the backend gets the app's
// environment with this PATH, and both CLIs keep their own logins (`claude` and `codex` store theirs in the profile).

import { execFile } from 'node:child_process';
import { win32 } from 'node:path';

export const USER_KEY = 'HKCU\\Environment';
export const SYSTEM_KEY = 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment';

/** The value of `Path` in `reg query <key> /v Path` output (REG_SZ or REG_EXPAND_SZ), or null. */
export function parseRegPath(stdout: string): string | null {
  const m = /^\s*Path\s+REG_(?:EXPAND_)?SZ\s+(.*?)\s*$/im.exec(stdout);
  return m ? m[1]! : null;
}

/** %NAME% expanded from `env` (case-insensitively, as Windows does); unknown names stay as written. */
export function expandVars(value: string, env: NodeJS.ProcessEnv): string {
  const lookup = new Map(Object.entries(env).map(([k, v]) => [k.toUpperCase(), v]));
  return value.replace(/%([^%;]+)%/g, (all, name: string) => lookup.get(name.toUpperCase()) ?? all);
}

/** Install folders of the CLIs Bogen runs, in the order a person would expect them to win. */
export function knownDirs(env: NodeJS.ProcessEnv): string[] {
  const get = (k: string) => Object.entries(env).find(([n]) => n.toUpperCase() === k)?.[1];
  const profile = get('USERPROFILE');
  const appData = get('APPDATA');
  const local = get('LOCALAPPDATA');
  const out: string[] = [];
  if (profile) out.push(win32.join(profile, '.local', 'bin'), win32.join(profile, '.bun', 'bin'), win32.join(profile, '.cargo', 'bin'));
  if (appData) out.push(win32.join(appData, 'npm'));
  if (local) out.push(win32.join(local, 'pnpm'), win32.join(local, 'Volta', 'bin'));
  const programFiles = get('PROGRAMFILES');
  if (programFiles) out.push(win32.join(programFiles, 'nodejs'));
  return out;
}

/** Registry paths first (current), then the inherited PATH, then known folders that exist. No duplicates, no relatives. */
export function mergeWindowsPath(parts: (string | null | undefined)[], env: NodeJS.ProcessEnv, exists: (dir: string) => boolean): string {
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (p: string) => {
    const dir = p.trim().replace(/^"(.*)"$/, '$1');
    const key = dir.replace(/\\+$/, '').toLowerCase();
    if (!dir || !win32.isAbsolute(dir) || seen.has(key)) return;
    seen.add(key);
    out.push(dir);
  };
  for (const part of parts) if (part) expandVars(part, env).split(';').forEach(add);
  knownDirs(env).filter(exists).forEach(add);
  return out.join(';');
}

export function regPath(key: string, env: NodeJS.ProcessEnv = process.env): Promise<string | null> {
  const root = env.SystemRoot && win32.isAbsolute(env.SystemRoot) ? env.SystemRoot : 'C:\\Windows';
  return new Promise((resolve) => {
    execFile(win32.join(root, 'System32', 'reg.exe'), ['query', key, '/v', 'Path'], { timeout: 5000, windowsHide: true }, (err, stdout) => resolve(err ? null : parseRegPath(String(stdout))));
  });
}
