// Windows-specific server behaviour, checked on any OS with injected file systems: finding a CLI without a shell,
// ending a process tree by pid, the Windows app launch of `bogen mcp`, and the launcher command for MCP configs.

import { describe, expect, it } from 'vitest';
import { CommandNotFound, CommandTooLong, findOnWindowsPath, parseCmdShim, pathExts, quoteWindowsArg, resolveCommand, windowsCommandLineLength, windowsPathDirs, WINDOWS_COMMAND_LINE_LIMIT, type WinExecDeps } from '../src/win-exec.ts';
import { jobHelperPath, ownedSpawn, signalTree, taskkillArgs, taskkillPath, treeSpawnOptions } from '../src/process-tree.ts';
import { windowsAppLaunch } from '../src/daemon.ts';
import { windowsSelfCommand } from '../src/install.ts';
import { readMemory } from '../src/memory-pressure.ts';
import { tailscaleCommands } from '../src/tailnet.ts';

// The shim npm 10 writes for `npm install -g @anthropic-ai/claude-code` (cmd-shim 6), verbatim apart from the path.
const NPM_SHIM = [
  '@ECHO off', 'GOTO start', ':find_dp0', 'SET dp0=%~dp0', 'EXIT /b', ':start', 'SETLOCAL', 'CALL :find_dp0', '',
  'IF EXIST "%dp0%\\node.exe" (', '  SET "_prog=%dp0%\\node.exe"', ') ELSE (', '  SET "_prog=node"', '  SET PATHEXT=%PATHEXT:;.JS;=;%', ')', '',
  'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\@anthropic-ai\\claude-code\\cli.js" %*', '',
].join('\r\n');

const OLD_SHIM = '@IF EXIST "%~dp0\\node.exe" (\r\n  "%~dp0\\node.exe"  "%~dp0\\node_modules\\@openai\\codex\\bin\\codex.js" %*\r\n) ELSE (\r\n  @SETLOCAL\r\n  node  "%~dp0\\node_modules\\@openai\\codex\\bin\\codex.js" %*\r\n)\r\n';

function fs(files: Record<string, string>): WinExecDeps {
  const lower = new Map(Object.entries(files).map(([k, v]) => [k.toLowerCase(), v]));
  return {
    isFile: (p) => lower.has(p.toLowerCase()),
    read: (p) => {
      const v = lower.get(p.toLowerCase());
      if (v === undefined) throw new Error('ENOENT');
      return v;
    },
  };
}

const NPM = 'C:\\Users\\Zoë Müller\\AppData\\Roaming\\npm';
const LOCAL_BIN = 'C:\\Users\\Zoë Müller\\.local\\bin';
const NODE = 'C:\\Program Files\\nodejs\\node.exe';
const env = (path: string[]) => ({ Path: path.join(';'), PATHEXT: '.COM;.EXE;.BAT;.CMD;.VBS;.JS' });

describe('Windows command lookup without a shell', () => {
  it('reads PATH and PATHEXT the way cmd.exe does', () => {
    expect(windowsPathDirs('"C:\\Program Files\\nodejs";;relative;C:\\x\\')).toEqual(['C:\\Program Files\\nodejs', 'C:\\x\\']);
    expect(pathExts(undefined)).toEqual(['.COM', '.EXE', '.BAT', '.CMD']);
    expect(pathExts('.exe;bad;.Cmd')).toEqual(['.EXE', '.CMD']);
  });

  it('passes names through unchanged off Windows', () => {
    expect(resolveCommand('claude', ['-p'], { platform: 'linux', deps: fs({}) })).toEqual({ file: 'claude', args: ['-p'], via: 'path' });
  });

  it('runs a native claude.exe directly, first match on PATH winning', () => {
    const deps = fs({ [`${LOCAL_BIN}\\claude.exe`]: '', [`${NPM}\\claude.cmd`]: NPM_SHIM });
    const plan = resolveCommand('claude', ['-p', 'a" & calc & "'], { platform: 'win32', env: env([LOCAL_BIN, NPM]), deps });
    expect(plan).toEqual({ file: `${LOCAL_BIN}\\claude.exe`, args: ['-p', 'a" & calc & "'], via: 'exe' });
  });

  it('turns an npm .cmd shim into node + script, so user text never meets cmd.exe', () => {
    const script = `${NPM}\\node_modules\\@anthropic-ai\\claude-code\\cli.js`;
    const deps = fs({ [`${NPM}\\claude.cmd`]: NPM_SHIM, [script]: '', [NODE]: '' });
    const hostile = 'design "x" & del /q C:\\* %PATH% ^&';
    const plan = resolveCommand('claude', ['--append-system-prompt', hostile], { platform: 'win32', env: env([NPM, 'C:\\Program Files\\nodejs']), deps });
    expect(plan.via).toBe('npm-shim');
    expect(plan.file).toBe(NODE);
    expect(plan.args).toEqual([script, '--append-system-prompt', hostile]);
  });

  it('prefers the node.exe next to the shim when the shim would', () => {
    const local = `${NPM}\\node.exe`;
    const script = `${NPM}\\node_modules\\@anthropic-ai\\claude-code\\cli.js`;
    const plan = resolveCommand('claude', [], { platform: 'win32', env: env([NPM]), deps: fs({ [`${NPM}\\claude.cmd`]: NPM_SHIM, [script]: '', [local]: '' }) });
    expect(plan.file).toBe(local);
  });

  it('understands the older cmd-shim layout', () => {
    expect(parseCmdShim(OLD_SHIM)).toEqual({ script: 'node_modules\\@openai\\codex\\bin\\codex.js', localNode: true });
  });

  it('refuses batch files that are not launcher shims, and never suggests a shell', () => {
    const deps = fs({ [`${NPM}\\codex.bat`]: '@echo off\r\npowershell -File "%~dp0\\codex.ps1" %*\r\n' });
    expect(() => resolveCommand('codex', [], { platform: 'win32', env: env([NPM]), deps })).toThrow(CommandNotFound);
    expect(() => resolveCommand('codex', [], { platform: 'win32', env: env([NPM]), deps })).toThrow(/cmd\.exe would read the prompt/);
  });

  it('refuses a shim whose script is gone, a missing node, relative paths and other file types', () => {
    expect(() => resolveCommand('claude', [], { platform: 'win32', env: env([NPM]), deps: fs({ [`${NPM}\\claude.cmd`]: NPM_SHIM }) })).toThrow(/missing/);
    const script = `${NPM}\\node_modules\\@anthropic-ai\\claude-code\\cli.js`;
    expect(() => resolveCommand('claude', [], { platform: 'win32', env: env([NPM]), deps: fs({ [`${NPM}\\claude.cmd`]: NPM_SHIM, [script]: '' }) })).toThrow(/node\.exe is not on PATH/);
    expect(() => resolveCommand('..\\claude', [], { platform: 'win32', env: env([NPM]), deps: fs({}) })).toThrow(/not a command name/);
    expect(() => resolveCommand('claude', [], { platform: 'win32', env: env([NPM]), deps: fs({}) })).toThrow(/not found on PATH/);
    // .JS is in this PATHEXT, but a script is not a program Bogen starts by itself.
    expect(() => resolveCommand('claude', [], { platform: 'win32', env: env([NPM]), deps: fs({ [`${NPM}\\claude.js`]: '' }) })).toThrow(/not a program/);
  });

  it('quotes like libuv and the MSVC runtime, and refuses a command line Windows would reject, before starting it', () => {
    expect(quoteWindowsArg('plain')).toBe('plain');
    expect(quoteWindowsArg('')).toBe('""');
    expect(quoteWindowsArg('a b')).toBe('"a b"');
    expect(quoteWindowsArg('say "hi"')).toBe('"say \\"hi\\""');
    expect(quoteWindowsArg('C:\\dir with space\\')).toBe('"C:\\dir with space\\\\"');
    expect(quoteWindowsArg('tail\\"')).toBe('"tail\\\\\\""');
    expect(windowsCommandLineLength('C:\\x\\a.exe', ['b c', 'd'])).toBe('C:\\x\\a.exe "b c" d'.length);
    const deps = fs({ [`${LOCAL_BIN}\\claude.exe`]: '' });
    const fits = 'x'.repeat(WINDOWS_COMMAND_LINE_LIMIT - windowsCommandLineLength(`${LOCAL_BIN}\\claude.exe`, ['-p', '']) );
    expect(() => resolveCommand('claude', ['-p', fits.slice(0, -2)], { platform: 'win32', env: env([LOCAL_BIN]), deps })).not.toThrow();
    expect(() => resolveCommand('claude', ['-p', 'x'.repeat(WINDOWS_COMMAND_LINE_LIMIT)], { platform: 'win32', env: env([LOCAL_BIN]), deps })).toThrow(CommandTooLong);
    // Non-ASCII counts in UTF-16 code units, as Windows does.
    expect(windowsCommandLineLength('a', ['😀'])).toBe(4);
  });

  it('finds PATH case-insensitively, as Windows keeps it', () => {
    expect(findOnWindowsPath('node', { PATH: 'C:\\Program Files\\nodejs' }, fs({ [NODE]: '' }))).toBe(NODE);
  });
});

describe('ending a process tree', () => {
  it('starts children hidden and attached on Windows, in their own group elsewhere', () => {
    expect(treeSpawnOptions('win32')).toEqual({ detached: false, windowsHide: true });
    expect(treeSpawnOptions('linux')).toEqual({ detached: true });
  });

  it('uses the absolute taskkill with /T /F on one validated pid', async () => {
    expect(taskkillPath({ SystemRoot: 'D:\\Win' })).toBe('D:\\Win\\System32\\taskkill.exe');
    expect(taskkillPath({ SystemRoot: 'relative' })).toBe('C:\\Windows\\System32\\taskkill.exe');
    expect(() => taskkillArgs(0)).toThrow();
    expect(() => taskkillArgs(4)).toThrow();
    expect(() => taskkillArgs(1.5)).toThrow();
    const calls: [string, string[]][] = [];
    await signalTree(4242, 'SIGTERM', { platform: 'win32', env: { SystemRoot: 'C:\\Windows' }, run: async (file, args) => void calls.push([file, args]) });
    expect(calls).toEqual([['C:\\Windows\\System32\\taskkill.exe', ['/PID', '4242', '/T', '/F']]]);
  });

  const HELPER = 'C:\\Users\\Zoë Müller\\AppData\\Local\\Programs\\Bogen\\resources\\bin\\bogen-job.exe';

  it('runs a child under the job helper when the app provides one', () => {
    const isFile = (p: string) => p === HELPER;
    expect(jobHelperPath({ BOGEN_JOB_HELPER: HELPER }, isFile)).toBe(HELPER);
    expect(jobHelperPath({ BOGEN_JOB_HELPER: 'bogen-job.exe' }, () => true)).toBeNull();
    expect(jobHelperPath({ BOGEN_JOB_HELPER: 'C:\\x\\other.exe' }, () => true)).toBeNull();
    expect(jobHelperPath({ BOGEN_JOB_HELPER: HELPER }, () => false)).toBeNull();
    const plan = ownedSpawn('C:\\Program Files\\nodejs\\node.exe', ['cli.js', 'a b'], { platform: 'win32', env: { BOGEN_JOB_HELPER: HELPER }, parentPid: 5150, isFile });
    expect(plan).toEqual({ file: HELPER, args: ['--parent', '5150', '--', 'C:\\Program Files\\nodejs\\node.exe', 'cli.js', 'a b'], owned: 'job', options: { detached: false, windowsHide: true } });
    // Without the helper, or for a name that is not absolute, it falls back to the pid tree.
    expect(ownedSpawn('C:\\x\\claude.exe', [], { platform: 'win32', env: {}, isFile }).owned).toBe('tree');
    expect(ownedSpawn('claude', [], { platform: 'win32', env: { BOGEN_JOB_HELPER: HELPER }, isFile }).owned).toBe('tree');
    expect(ownedSpawn('claude', ['-p'], { platform: 'linux' })).toEqual({ file: 'claude', args: ['-p'], owned: 'group', options: { detached: true } });
    // The helper's wrapped command line is bounded too, not only the program's.
    expect(() => ownedSpawn('C:\\Program Files\\nodejs\\node.exe', ['x'.repeat(32_700)], { platform: 'win32', env: { BOGEN_JOB_HELPER: HELPER }, isFile })).toThrow(/more than the 32766/);
  });

  it('ends a job by ending its helper, never by name', async () => {
    const sent: [number, string][] = [];
    const ran: string[] = [];
    await signalTree(900, 'SIGTERM', { platform: 'win32', owned: 'job', kill: (pid, s) => void sent.push([pid, s]), run: async (f) => void ran.push(f) });
    expect(sent).toEqual([[900, 'SIGKILL']]);
    expect(ran).toEqual([]);
  });

  it('signals the group on POSIX and never throws', async () => {
    const sent: [number, string][] = [];
    await signalTree(77, 'SIGTERM', { platform: 'linux', kill: (pid, s) => void sent.push([pid, s]) });
    expect(sent).toEqual([[-77, 'SIGTERM']]);
    await expect(signalTree(77, 'SIGKILL', { platform: 'darwin', kill: () => { throw new Error('ESRCH'); } })).resolves.toBeUndefined();
    await expect(signalTree(undefined, 'SIGKILL')).resolves.toBeUndefined();
  });
});

describe('Bogen for Windows as the owner of the server', () => {
  it('bogen mcp starts the app in the tray when the launcher says where it is', () => {
    expect(windowsAppLaunch({ BOGEN_WINDOWS_APP_EXE: 'C:\\Users\\Zoë Müller\\AppData\\Local\\Programs\\Bogen\\Bogen.exe' }, 'win32'))
      .toEqual({ command: 'C:\\Users\\Zoë Müller\\AppData\\Local\\Programs\\Bogen\\Bogen.exe', args: ['--background'] });
    expect(windowsAppLaunch({ BOGEN_WINDOWS_APP_EXE: 'C:\\x\\Bogen.exe' }, 'linux')).toBeNull();
    expect(windowsAppLaunch({ BOGEN_WINDOWS_APP_EXE: 'Bogen.exe' }, 'win32')).toBeNull();
    expect(windowsAppLaunch({ BOGEN_WINDOWS_APP_EXE: 'C:\\x\\Bogen.cmd' }, 'win32')).toBeNull();
    expect(windowsAppLaunch({ BOGEN_WINDOWS_APP_EXE: 'C:\\x\\a" & calc.exe' }, 'win32')).toBeNull();
  });

  it('MCP configs name the app\'s node.exe and launcher, both absolute', () => {
    const node = 'C:\\Users\\Zoë Müller\\AppData\\Local\\Programs\\Bogen\\resources\\runtime\\node\\node.exe';
    const launcher = 'C:\\Users\\Zoë Müller\\AppData\\Local\\Programs\\Bogen\\resources\\bin\\bogen.cjs';
    expect(windowsSelfCommand({ BOGEN_SELF_COMMAND: node, BOGEN_SELF_ARGS: JSON.stringify([launcher]) })).toEqual({ command: node, args: [launcher, 'mcp'] });
    expect(windowsSelfCommand({ BOGEN_SELF_COMMAND: node, BOGEN_SELF_ARGS: '["relative.cjs"]' })).toBeNull();
    expect(windowsSelfCommand({ BOGEN_SELF_COMMAND: node, BOGEN_SELF_ARGS: 'not json' })).toBeNull();
    expect(windowsSelfCommand({ BOGEN_SELF_COMMAND: 'C:\\x\\bogen.cmd' })).toBeNull();
    expect(windowsSelfCommand({ BOGEN_SELF_COMMAND: '/Applications/Bogen.app/Contents/Resources/bin/bogen' })).toBeNull();
  });

  it('reads available memory on Windows and knows where Tailscale installs', () => {
    expect(readMemory({}, 'win32').available).toBeGreaterThan(0);
    expect(tailscaleCommands('win32')).toContain('C:\\Program Files\\Tailscale\\tailscale.exe');
    expect(tailscaleCommands('linux')).not.toContain('C:\\Program Files\\Tailscale\\tailscale.exe');
  });
});
