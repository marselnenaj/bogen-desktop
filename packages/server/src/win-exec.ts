// Starting a person's own CLI (claude, codex) on Windows without a shell.
//
// On Linux and macOS `spawn('claude', args)` finds the program on PATH and passes argv as it is. On Windows it does
// not quite: libuv searches PATH only for `.com` and `.exe`, and Node refuses to start a `.cmd` or `.bat` without
// `shell: true` (CVE-2024-27980), because cmd.exe re-parses the whole command line. Bogen's arguments carry text people
// wrote (a prompt, a file name in the system prompt), so going through cmd.exe would let a file name like
// `a" & calc & "` run a program. Bogen never does that.
//
// What it does instead, for a bare command name on Windows:
//   1. Search PATH in order, each folder with each PATHEXT extension, as cmd.exe would.
//   2. A `.exe` or `.com` (Claude Code's native installer puts `claude.exe` in %USERPROFILE%\.local\bin) runs directly.
//   3. A `.cmd`/`.bat` is accepted only when it is an npm, pnpm or yarn launcher shim (cmd-shim) that starts a
//      JavaScript file with Node: Bogen reads the script path out of the shim and runs `node <script> ...args`
//      itself, with Node from next to the shim when the shim would use that one, else `node.exe` from PATH.
//   4. Anything else is refused with a message that says what to install. Nothing falls back to a shell.
//
// Pure apart from the injected file checks, so tests run it on any OS.

import { readFileSync, statSync } from 'node:fs';
import { win32 } from 'node:path';

export interface ExecPlan {
  /** What spawn() gets as its file: an absolute path on Windows, the bare name elsewhere. */
  file: string;
  args: string[];
  /** How it was found, for logs and `bogen doctor`. */
  via: 'path' | 'exe' | 'npm-shim';
}

export interface WinExecDeps {
  isFile(path: string): boolean;
  read(path: string): string;
}

export class CommandNotFound extends Error {
  constructor(readonly command: string, message: string) {
    super(message);
  }
}

const DEFAULT_PATHEXT = ['.COM', '.EXE', '.BAT', '.CMD'];
const SCRIPT = /\.(?:c|m)?js$/i;

/**
 * CreateProcess takes at most 32,767 UTF-16 code units of command line including its terminating NUL
 * (https://learn.microsoft.com/en-us/windows/win32/api/processthreadsapi/nf-processthreadsapi-createprocessw).
 * Node builds that line from file and argv with the MSVC quoting rules; so does bogen-job.exe for its child.
 */
export const WINDOWS_COMMAND_LINE_LIMIT = 32_766;

export class CommandTooLong extends Error {
  constructor(readonly command: string, readonly length: number) {
    super(`The command line for ${command} would be ${length} characters, more than the ${WINDOWS_COMMAND_LINE_LIMIT} Windows allows. Nothing was started. Shorten the request or the brand and instructions attached to it.`);
  }
}

/** One argument quoted as Node (libuv) and the MSVC runtime do: so that CommandLineToArgvW reads it back unchanged. */
export function quoteWindowsArg(arg: string): string {
  if (arg && !/[ \t\n\v"]/.test(arg)) return arg;
  let out = '"';
  let slashes = 0;
  for (const ch of arg) {
    if (ch === '\\') {
      slashes++;
      continue;
    }
    out += '\\'.repeat(ch === '"' ? slashes * 2 + 1 : slashes) + ch;
    slashes = 0;
  }
  return `${out}${'\\'.repeat(slashes * 2)}"`;
}

/** The length, in UTF-16 code units, of the command line Windows gets for `file args`. */
export function windowsCommandLineLength(file: string, args: readonly string[]): number {
  return [file, ...args].reduce((n, a, i) => n + (i ? 1 : 0) + quoteWindowsArg(a).length, 0);
}

/** Refuses, before anything starts, a command line Windows would reject. No shell, no truncation. */
export function assertWindowsCommandLine(file: string, args: readonly string[]): void {
  const length = windowsCommandLineLength(file, args);
  if (length > WINDOWS_COMMAND_LINE_LIMIT) throw new CommandTooLong(win32.basename(file), length);
}

/** PATH folders, in order, without quotes and empty entries. */
export function windowsPathDirs(pathValue: string | undefined): string[] {
  return (pathValue ?? '').split(';').map((d) => d.trim().replace(/^"(.*)"$/, '$1')).filter((d) => d && win32.isAbsolute(d));
}

/** PATHEXT entries, upper case, each starting with a dot. */
export function pathExts(value: string | undefined): string[] {
  const list = (value ?? '').split(';').map((e) => e.trim().toUpperCase()).filter((e) => /^\.[A-Z0-9]+$/.test(e));
  return list.length ? list : DEFAULT_PATHEXT;
}

/** Windows keeps environment names case-insensitively; Node's process.env does too, a copied object does not. */
function envValue(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const key = Object.keys(env).find((k) => k.toUpperCase() === name);
  return key === undefined ? undefined : env[key];
}

/** The first file cmd.exe would run for `name`. Null when there is none. */
export function findOnWindowsPath(name: string, env: NodeJS.ProcessEnv, deps: WinExecDeps): string | null {
  const exts = pathExts(envValue(env, 'PATHEXT'));
  const hasExt = /\.[A-Za-z0-9]+$/.test(name);
  for (const dir of windowsPathDirs(envValue(env, 'PATH'))) {
    if (hasExt && deps.isFile(win32.join(dir, name))) return win32.join(dir, name);
    for (const ext of exts) {
      const candidate = win32.join(dir, `${name}${ext.toLowerCase()}`);
      if (deps.isFile(candidate)) return candidate;
    }
  }
  return null;
}

/**
 * The JavaScript file a cmd-shim launcher starts, and whether it prefers a node.exe next to itself. Recognises the
 * shims npm (all versions since 7), pnpm and yarn write: `"%_prog%" "%dp0%\path\to\cli.js" %*` and the older
 * `"%~dp0\node.exe" "%~dp0\path\to\cli.js" %*`. Null for anything else.
 */
export function parseCmdShim(text: string): { script: string; localNode: boolean } | null {
  if (text.length > 16 * 1024) return null;
  const flat = text.replace(/\r/g, '');
  const target = /"%(?:_prog|~dp0\\node\.exe|dp0%\\node\.exe)%?"\s+"%(?:dp0%|~dp0)\\?([^"%<>|&^]+)"\s+%\*/i.exec(flat)
    ?? /\bnode(?:\.exe)?"?\s+"%(?:dp0%|~dp0)\\?([^"%<>|&^]+)"\s+%\*/i.exec(flat);
  if (!target) return null;
  const rel = target[1]!.replace(/\//g, '\\');
  // A shim may climb out of its folder (pnpm: ..\pnpm-global\...); that is where the person installed it.
  if (!SCRIPT.test(rel)) return null;
  return { script: rel, localNode: /%dp0%\\node\.exe|%~dp0\\node\.exe/i.test(flat) };
}

/**
 * How to start `command` with `args`. On Windows a bare name is resolved as described at the top; an absolute path
 * must be an `.exe` or `.com`. Elsewhere the name is passed on unchanged.
 */
export function resolveCommand(command: string, args: string[], options: { platform?: NodeJS.Platform; env?: NodeJS.ProcessEnv; deps: WinExecDeps }): ExecPlan {
  const platform = options.platform ?? process.platform;
  if (platform !== 'win32') return { file: command, args, via: 'path' };
  const env = options.env ?? process.env;
  const { deps } = options;
  let found: string | null;
  if (win32.isAbsolute(command)) found = deps.isFile(command) ? command : null;
  else if (/[\\/:]/.test(command)) throw new CommandNotFound(command, `${command} is not a command name or an absolute path.`);
  else found = findOnWindowsPath(command, env, deps);
  if (!found) throw new CommandNotFound(command, `${command} was not found on PATH.`);
  const ext = win32.extname(found).toLowerCase();
  if (ext === '.exe' || ext === '.com') {
    assertWindowsCommandLine(found, args);
    return { file: found, args, via: 'exe' };
  }
  if (ext === '.cmd' || ext === '.bat') {
    let shim: ReturnType<typeof parseCmdShim> = null;
    try {
      shim = parseCmdShim(deps.read(found));
    } catch {
      shim = null;
    }
    if (!shim) {
      throw new CommandNotFound(command, `${found} is a batch launcher Bogen does not run, because cmd.exe would read the prompt as commands. Install ${command} so that it is a program (.exe) or an npm launcher for a Node script.`);
    }
    const dir = win32.dirname(found);
    const script = win32.resolve(dir, shim.script);
    if (!deps.isFile(script)) throw new CommandNotFound(command, `${found} starts ${script}, which is missing. Reinstall ${command}.`);
    const besideShim = win32.join(dir, 'node.exe');
    const node = shim.localNode && deps.isFile(besideShim) ? besideShim : findOnWindowsPath('node.exe', env, deps);
    if (!node) throw new CommandNotFound(command, `${command} is a Node program, and node.exe is not on PATH.`);
    assertWindowsCommandLine(node, [script, ...args]);
    return { file: node, args: [script, ...args], via: 'npm-shim' };
  }
  throw new CommandNotFound(command, `${found} is not a program Bogen starts (${ext || 'no extension'}).`);
}

export const systemWinExecDeps: WinExecDeps = {
  isFile: (path) => {
    try {
      return statSync(path).isFile();
    } catch {
      return false;
    }
  },
  read: (path) => readFileSync(path, 'utf8'),
};

/** `resolveCommand` against the real file system and this process's PATH. */
export function planCommand(command: string, args: string[], env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): ExecPlan {
  return resolveCommand(command, args, { platform, env, deps: systemWinExecDeps });
}
