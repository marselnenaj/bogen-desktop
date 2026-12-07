// Bogen for Windows, the parts that decide things, tested on any OS without Electron: paths (spaces and non-ASCII user
// names), settings and what closing the window does, the session key and the editor's cookie, IPC, launch arguments,
// window placement across monitors, PATH from the registry, the menu, the tray, the icon, signing configuration,
// update checks and the fallback reaper.

import { readFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { bundleLayout, localAppData, RUNTIME_LAYOUT, windowsPaths, withAppRuntimePolicy } from '../src/main/paths.ts';
import { cliEnvText, closeAction, DEFAULTS, parseSettings } from '../src/main/settings.ts';
import { authHeader, editorCookie, loadOrCreateKey, rotateKey, type KeyFs } from '../src/main/session-key.ts';
import { parseIpc } from '../src/main/ipc.ts';
import { parseLaunchArgs } from '../src/main/launch-args.ts';
import { MIN_SIZE, restoreBounds } from '../src/main/window-state.ts';
import { expandVars, mergeWindowsPath, parseRegPath } from '../src/main/windows-path.ts';
import { menuTemplate, registeredAccelerators, type Item } from '../src/main/menu-template.ts';
import { trayItems } from '../src/main/tray-menu.ts';
import { COLORS, icoFile, markColor, markPng, trayRepresentations } from '../src/main/icon.ts';
import { authenticodeArgs, INSTALLER_ARGS, MANIFEST, parseAppManifest, parseAuthenticode, sameSigner } from '../src/main/update-core.ts';
import { creationTimeArgs, isRecordedChild, parseCreationTime, reapChildren } from '../src/main/reaper.ts';
import { launchCommand } from '../src/main/backend.ts';
import { LICENSE_NOTE, TERMS } from '../src/main/product.ts';
import { redactArgs, signConfig, windowsSignOptions } from '../scripts/sign-config.mjs';
import runtime from '../runtime.json' with { type: 'json' };

const LOCAL = 'C:\\Users\\Zoë Müller\\AppData\\Local';
const SHELL = 'bogen-shell://app/index.html?view=settings';

describe('where things live', () => {
  it('keeps everything in LocalAppData, with spaces and non-ASCII letters intact', () => {
    const p = windowsPaths(LOCAL);
    expect(p.support).toBe('C:\\Users\\Zoë Müller\\AppData\\Local\\Bogen');
    expect(p.data).toBe('C:\\Users\\Zoë Müller\\AppData\\Local\\Bogen\\data');
    expect(p.sessionKey).toBe('C:\\Users\\Zoë Müller\\AppData\\Local\\Bogen\\session.key');
    expect(p.backendLog).toBe('C:\\Users\\Zoë Müller\\AppData\\Local\\Bogen\\Logs\\backend.log');
    expect(() => windowsPaths('relative')).toThrow();
    expect(localAppData({ LOCALAPPDATA: LOCAL }, 'C:\\Users\\x')).toBe(LOCAL);
    expect(localAppData({}, 'C:\\Users\\Zoë Müller')).toBe(LOCAL);
  });

  it('lays out the bundle as runtime.json says, under resources', () => {
    const b = bundleLayout('C:\\Users\\Zoë Müller\\AppData\\Local\\Programs\\Bogen\\resources');
    expect(b.node.endsWith('resources\\runtime\\node\\node.exe')).toBe(true);
    expect(b.headlessShell.endsWith('resources\\runtime\\headless-shell\\chrome-headless-shell.exe')).toBe(true);
    expect(b.jobHelper.endsWith('resources\\bin\\bogen-job.exe')).toBe(true);
    expect(b.launcher.endsWith('resources\\bin\\bogen.cjs')).toBe(true);
    expect(RUNTIME_LAYOUT).toMatchObject({ node: runtime.layout.node, jobHelper: runtime.layout.jobHelper });
  });

  it('passes the environment on whole, credentials included, and forces only the runtime policy', () => {
    const env = withAppRuntimePolicy({ ANTHROPIC_API_KEY: 'k', OPENAI_API_KEY: 'o', HTTPS_PROXY: 'http://p', node_options: '--require x', ELECTRON_RUN_AS_NODE: '1', BOGEN_NO_SANDBOX: '1' });
    expect(env).toEqual({ ANTHROPIC_API_KEY: 'k', OPENAI_API_KEY: 'o', HTTPS_PROXY: 'http://p', BOGEN_NO_SANDBOX: '0' });
  });

  it('the launcher reads the same layout and files as the app', () => {
    const launcher = readFileSync(new URL('../resources/bin/bogen.cjs', import.meta.url), 'utf8');
    expect(launcher).toContain("join(resources, 'runtime', 'headless-shell', 'chrome-headless-shell.exe')");
    expect(runtime.layout.headlessShell).toBe('runtime/headless-shell/chrome-headless-shell.exe');
    expect(launcher).toContain("join(support, 'session.key')");
    expect(launcher).toContain("join(support, 'cli.env')");
  });
});

describe('settings and closing the window', () => {
  it('keeps defaults for damaged or foreign values', () => {
    expect(parseSettings('not json')).toEqual(DEFAULTS);
    expect(parseSettings(JSON.stringify({ port: 80, trayIcon: 'yes', closeToTray: false, window: { x: 1, y: 2, width: 10, height: 10 } }))).toEqual({ ...DEFAULTS, closeToTray: false });
  });

  it('hides to the tray only when there is a tray to come back from, and Exit always quits', () => {
    expect(closeAction({ closeToTray: true, trayIcon: true }, false)).toBe('hide');
    expect(closeAction({ closeToTray: false, trayIcon: true }, false)).toBe('quit');
    expect(closeAction({ closeToTray: true, trayIcon: false }, false)).toBe('quit');
    expect(closeAction({ closeToTray: true, trayIcon: true }, true)).toBe('quit');
  });

  it('cli.env holds the port and nothing secret', () => {
    expect(cliEnvText(29990)).toBe('BOGEN_PORT=29990\n');
    expect(() => cliEnvText(80)).toThrow();
  });
});

describe('the session key', () => {
  const memory = (): KeyFs & { files: Map<string, string> } => {
    const files = new Map<string, string>();
    return { files, read: (p) => { const v = files.get(p); if (v === undefined) throw new Error('ENOENT'); return v; }, write: (p, t) => void files.set(p, t) };
  };
  const KEY = 'ab'.repeat(32);

  it('is made once, kept across launches, replaced when damaged, and rotated on request', () => {
    const fs = memory();
    const first = loadOrCreateKey('k', fs, () => KEY);
    expect(first).toBe(KEY);
    expect(loadOrCreateKey('k', fs, () => 'cd'.repeat(32))).toBe(KEY);
    fs.files.set('k', 'garbage');
    expect(loadOrCreateKey('k', fs, () => 'cd'.repeat(32))).toBe('cd'.repeat(32));
    expect(rotateKey('k', fs, () => 'ef'.repeat(32))).toBe('ef'.repeat(32));
    expect(() => rotateKey('k', fs, () => 'short')).toThrow();
  });

  it('reaches the editor as an HttpOnly, SameSite=Strict cookie for exactly the server origin, never a URL', () => {
    const c = editorCookie(29990, KEY);
    expect(c).toEqual({ url: 'http://127.0.0.1:29990/', name: 'bogen_token', value: KEY, httpOnly: true, secure: false, sameSite: 'strict', path: '/' });
    expect(c.url).not.toContain(KEY);
    expect(authHeader(KEY)).toEqual({ Authorization: `Bearer ${KEY}` });
    expect(() => editorCookie(29990, 'x')).toThrow();
  });
});

describe('IPC from app pages only, with exact payloads', () => {
  it('refuses the editor and subframes, unknown channels and extra fields', () => {
    expect(() => parseIpc('settings:get', {}, 'http://127.0.0.1:29990/', true)).toThrow(/Only Bogen/);
    expect(() => parseIpc('settings:get', {}, SHELL, false)).toThrow(/Only Bogen/);
    expect(() => parseIpc('settings:install-cli', {}, SHELL, true)).toThrow(/Unknown channel/);
    expect(() => parseIpc('settings:set', { closeToTray: 'yes' }, SHELL, true)).toThrow();
    expect(() => parseIpc('settings:set', { path: 'C:\\x' }, SHELL, true)).toThrow(/Unexpected field/);
    expect(() => parseIpc('settings:connect-agent', { client: 'cursor' }, SHELL, true)).toThrow();
    expect(parseIpc('settings:set', { closeToTray: false, trayIcon: true }, SHELL, true)).toEqual({ channel: 'settings:set', closeToTray: false, trayIcon: true });
    expect(parseIpc('settings:reset-access', {}, SHELL, true)).toEqual({ channel: 'settings:reset-access' });
  });
});

describe('launch arguments', () => {
  it('opens absolute .bogen paths, knows --background, --quit and --new-design, ignores the rest', () => {
    const a = parseLaunchArgs(['C:\\Bogen\\Bogen.exe', '--allow-file-access-from-files', 'C:\\Users\\Zoë Müller\\Documents\\Plan v2.bogen', 'relative.bogen', 'C:\\x\\notes.txt', '--background']);
    expect(a).toEqual({ background: true, quit: false, newDesign: false, files: ['C:\\Users\\Zoë Müller\\Documents\\Plan v2.bogen'] });
    expect(parseLaunchArgs(['Bogen.exe', '--quit']).quit).toBe(true);
    expect(parseLaunchArgs(['Bogen.exe', '--new-design']).newDesign).toBe(true);
  });
});

describe('window placement across monitors and scaling', () => {
  const primary = { x: 0, y: 0, width: 1536, height: 824 }; // 1920 × 1080 at 125 %, minus the taskbar
  const right = { x: 1536, y: 0, width: 2560, height: 1392 }; // a second, larger monitor

  it('restores a frame on the second monitor, and fits it to that monitor', () => {
    expect(restoreBounds({ x: 1700, y: 100, width: 1400, height: 900 }, [primary, right], primary)).toEqual({ x: 1700, y: 100, width: 1400, height: 900 });
    expect(restoreBounds({ x: 1600, y: 0, width: 3000, height: 2000 }, [primary, right], primary)).toMatchObject({ width: 2560, height: 1392 });
  });

  it('centres on the primary monitor when the saved one was unplugged, and never goes below the minimum', () => {
    expect(restoreBounds({ x: 4200, y: 100, width: 1200, height: 800 }, [primary], primary)).toEqual({ x: 48, y: 0, width: 1440, height: 824 });
    expect(restoreBounds({ x: 10, y: 10, width: 300, height: 200 }, [primary], primary)).toMatchObject({ width: MIN_SIZE.width, height: MIN_SIZE.height });
    const small = { x: 0, y: 0, width: 911, height: 512 };
    const r = restoreBounds(undefined, [small], small);
    expect(r.width).toBeLessThanOrEqual(911);
    expect(MIN_SIZE.width).toBeLessThanOrEqual(911);
  });
});

describe('PATH from the registry', () => {
  it('reads reg.exe output and expands variables', () => {
    const out = '\r\nHKEY_CURRENT_USER\\Environment\r\n    Path    REG_EXPAND_SZ    %USERPROFILE%\\.local\\bin;%APPDATA%\\npm\r\n\r\n';
    expect(parseRegPath(out)).toBe('%USERPROFILE%\\.local\\bin;%APPDATA%\\npm');
    expect(parseRegPath('ERROR: The system was unable to find the specified registry key or value.')).toBeNull();
    expect(expandVars('%userprofile%\\x;%NOPE%\\y', { USERPROFILE: 'C:\\Users\\Zoë Müller' })).toBe('C:\\Users\\Zoë Müller\\x;%NOPE%\\y');
  });

  it('puts the current registry PATH first, drops duplicates and relative entries, adds known CLI folders that exist', () => {
    const env = { USERPROFILE: 'C:\\Users\\Zoë Müller', APPDATA: 'C:\\Users\\Zoë Müller\\AppData\\Roaming' };
    const merged = mergeWindowsPath(['%USERPROFILE%\\.local\\bin;C:\\Windows\\system32', 'C:\\Windows\\System32\\;relative;"C:\\Program Files\\Git\\cmd"', null], env, (d) => d.endsWith('npm'));
    expect(merged.split(';')).toEqual(['C:\\Users\\Zoë Müller\\.local\\bin', 'C:\\Windows\\system32', 'C:\\Program Files\\Git\\cmd', 'C:\\Users\\Zoë Müller\\AppData\\Roaming\\npm']);
  });
});

describe('the menu and the tray', () => {
  const all = (items: Item[]): Item[] => items.flatMap((i) => [i, ...(i.submenu ? all(i.submenu) : [])]);

  it('registers no shortcut the editor owns, and has Exit, Settings and About where Windows people look', () => {
    const accelerators = registeredAccelerators(menuTemplate());
    for (const editorKey of ['Ctrl+Z', 'Ctrl+Shift+Z', 'Ctrl+Y', 'Ctrl+A', 'Ctrl+=', 'Ctrl+-', 'Ctrl+0', 'Ctrl+K', 'Ctrl+R', 'F5']) expect(accelerators).not.toContain(editorKey);
    expect(accelerators).toEqual(expect.arrayContaining(['Ctrl+N', 'Ctrl+O', 'Ctrl+Shift+S', 'Ctrl+,', 'F11', 'F1']));
    const commands = all(menuTemplate()).map((i) => i.command);
    expect(commands).toEqual(expect.arrayContaining(['exit', 'settings', 'about', 'close-window']));
    expect(all(menuTemplate()).some((i) => i.role === 'quit' || i.role === 'services' || i.role === 'hide')).toBe(false);
  });

  it('the tray says only what is known and exits by name', () => {
    const items = trayItems({ backend: { phase: 'ready', port: 29990 }, agents: { kind: 'known', agents: [{ name: 'Claude', fileName: 'Plan', working: true }] } });
    expect(items.map((i) => i.label).filter(Boolean)).toEqual(['Open Bogen', 'New Design', 'Server running on 127.0.0.1:29990', 'Claude is working on Plan', 'Settings…', 'Hide Tray Icon', 'Exit Bogen']);
    expect(trayItems({ backend: { phase: 'failed', port: 29990 }, agents: { kind: 'server-off' } }).find((i) => i.command === 'new-design')?.enabled).toBe(false);
  });
});

describe('the icon', () => {
  function decode(png: Buffer): { width: number; rgba: Buffer } {
    expect(png.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
    const width = png.readUInt32BE(16);
    let at = 8;
    const idat: Buffer[] = [];
    while (at < png.length) {
      const len = png.readUInt32BE(at);
      const type = png.toString('latin1', at + 4, at + 8);
      if (type === 'IDAT') idat.push(png.subarray(at + 8, at + 8 + len));
      at += 12 + len;
    }
    const raw = inflateSync(Buffer.concat(idat));
    const rgba = Buffer.alloc(width * width * 4);
    for (let row = 0; row < width; row++) raw.copy(rgba, row * width * 4, row * (1 + width * 4) + 1, (row + 1) * (1 + width * 4));
    return { width, rgba };
  }

  it('draws the mark in its colours: blue page, darker fold, light prompt, transparent around', () => {
    expect(markColor(30, 20)).toEqual(COLORS.page);
    expect(markColor(70, 25)).toEqual(COLORS.fold);
    expect(markColor(60, 78)).toEqual(COLORS.glyph);
    expect(markColor(5, 50)).toBeNull();
    const { width, rgba } = decode(markPng(64));
    expect(width).toBe(64);
    expect(rgba[3]).toBe(0); // the corner is transparent
    const centre = ((10 * 64) + 16) * 4; // upper left of the page, clear of the fold and the prompt
    expect([...rgba.subarray(centre, centre + 4)]).toEqual([...COLORS.page, 255]);
  });

  it('gives the tray 16 to 32 px for 100 to 200 % scaling, and an ICO with every size up to 256', () => {
    expect(trayRepresentations().map((r) => [r.scaleFactor, decode(r.png).width])).toEqual([[1, 16], [1.25, 20], [1.5, 24], [2, 32]]);
    const ico = icoFile();
    expect(ico.readUInt16LE(2)).toBe(1);
    const count = ico.readUInt16LE(4);
    const sizes = Array.from({ length: count }, (_, i) => ico[6 + i * 16] || 256);
    expect(sizes).toEqual([16, 20, 24, 32, 40, 48, 64, 128, 256]);
    const last = 6 + (count - 1) * 16;
    const png = ico.subarray(ico.readUInt32LE(last + 12), ico.readUInt32LE(last + 12) + ico.readUInt32LE(last + 8));
    expect(decode(Buffer.from(png)).width).toBe(256);
  });
});

describe('signing configuration', () => {
  it('is absent by default, and says so', () => {
    expect(signConfig({})).toMatchObject({ ok: false });
    expect(signConfig({ BOGEN_WIN_SIGN: 'certificate' })).toMatchObject({ ok: false, reason: expect.stringMatching(/BOGEN_WIN_CERT_FILE/) });
    expect(signConfig({ BOGEN_WIN_SIGN: 'magic' })).toMatchObject({ ok: false });
    expect(() => windowsSignOptions(signConfig({}))).toThrow();
  });

  it('builds signtool options for a certificate, a hardware token or Azure Trusted Signing', () => {
    const pfx = signConfig({ BOGEN_WIN_SIGN: 'certificate', BOGEN_WIN_CERT_FILE: 'D:\\keys\\bogen.pfx', BOGEN_WIN_CERT_PASSWORD: 'secret' });
    expect(windowsSignOptions(pfx)).toMatchObject({ certificateFile: 'D:\\keys\\bogen.pfx', hashes: ['sha256'] });
    const token = signConfig({ BOGEN_WIN_SIGN: 'certificate', BOGEN_WIN_CERT_SHA1: 'a'.repeat(40) });
    expect(windowsSignOptions(token).signWithParams).toEqual(['/sha1', 'A'.repeat(40), '/fd', 'sha256', '/tr', 'http://timestamp.digicert.com', '/td', 'sha256']);
    const azure = signConfig({ BOGEN_WIN_SIGN: 'azure', BOGEN_WIN_AZURE_DLIB: 'C:\\Program Files\\Trusted Signing\\Azure.CodeSigning.Dlib.dll', BOGEN_WIN_AZURE_METADATA: 'C:\\sign\\metadata.json' });
    expect(windowsSignOptions(azure).signWithParams).toContain('C:\\Program Files\\Trusted Signing\\Azure.CodeSigning.Dlib.dll');
    expect(redactArgs(['/f', 'x.pfx', '/p', 'secret'])).toEqual(['/f', 'x.pfx', '/p', '***']);
  });
});

describe('updates', () => {
  const manifest = (over: Record<string, unknown> = {}) => Buffer.from(JSON.stringify({ schema: 1, product: 'bogen-windows', version: '0.2.0', minimumWindows: '10.0.19045', builds: { x64: { file: 'Bogen-Setup-0.2.0-x64.exe', size: 100, sha256: 'a'.repeat(64) } }, ...over }));

  it('reads only a Windows manifest with a setup program of the right name', () => {
    expect(MANIFEST).toBe('bogen-windows-release.json');
    expect(parseAppManifest(manifest()).builds.x64?.file).toBe('Bogen-Setup-0.2.0-x64.exe');
    expect(() => parseAppManifest(manifest({ product: 'bogen-macos' }))).toThrow(/Windows/);
    expect(() => parseAppManifest(manifest({ builds: { x64: { file: 'Bogen-0.2.0-x64.zip', size: 1, sha256: 'a'.repeat(64) } } }))).toThrow(/file name/);
    expect(() => parseAppManifest(manifest({ builds: { x64: { file: 'Bogen-Setup-0.3.0-x64.exe', size: 1, sha256: 'a'.repeat(64) } } }))).toThrow(/file name/);
  });

  it('installs only an installer signed by the running app\'s own certificate', () => {
    const ours = parseAuthenticode(JSON.stringify({ status: 'Valid', thumbprint: 'ab'.repeat(20), subject: 'CN=Bogen' }));
    expect(sameSigner(ours, ours)).toEqual({ ok: true });
    expect(sameSigner({ ...ours, thumbprint: 'CD'.repeat(20) }, ours)).toMatchObject({ ok: false });
    expect(sameSigner({ ...ours, status: 'HashMismatch' }, ours)).toMatchObject({ ok: false, reason: expect.stringMatching(/HashMismatch/) });
    expect(sameSigner(ours, { status: 'NotSigned', thumbprint: null, subject: null })).toMatchObject({ ok: false, reason: expect.stringMatching(/not validly signed/) });
    expect(parseAuthenticode('garbage').status).toBe('Unknown');
    // The path reaches PowerShell through the environment only.
    expect(authenticodeArgs().join(' ')).toContain('$env:BOGEN_VERIFY_PATH');
    expect(INSTALLER_ARGS).toEqual(['/S', '--updated', '--force-run']);
  });
});

describe('the fallback reaper', () => {
  it('reads creation times through CIM with a validated pid, and matches only the recorded start', () => {
    expect(creationTimeArgs(4242).at(-1)).toContain("ProcessId=4242");
    expect(() => creationTimeArgs(Number('4242; Remove-Item C:\\'))).toThrow();
    expect(() => creationTimeArgs(4)).toThrow();
    expect(parseCreationTime('2026-11-06T10:00:01.0000000Z\r\n')).toBe(Date.parse('2026-11-06T10:00:01Z'));
    expect(parseCreationTime('')).toBeNull();
    const rec = { pid: 900, startedAt: Date.parse('2026-11-06T10:00:00Z'), kind: 'agent:claude' };
    expect(isRecordedChild(rec, Date.parse('2026-11-06T10:00:02Z'))).toBe(true);
    expect(isRecordedChild(rec, Date.parse('2026-11-06T11:00:00Z'))).toBe(false);
    expect(isRecordedChild(rec, null)).toBe(false);
  });

  it('ends only recorded children that are still the same process, by pid', async () => {
    const { mkdtempSync, writeFileSync, existsSync } = await import('node:fs');
    const { join } = await import('node:path');
    const { tmpdir } = await import('node:os');
    const dir = mkdtempSync(join(tmpdir(), 'bogen-reap-'));
    const file = join(dir, 'children.json');
    const now = Date.now();
    writeFileSync(file, JSON.stringify({ children: [{ pid: 501, startedAt: now, kind: 'render-browser' }, { pid: 502, startedAt: now, kind: 'agent:codex' }, { pid: 2, startedAt: now, kind: 'bad' }] }));
    const killed: number[] = [];
    const out = await reapChildren(file, { createdAt: async (pid) => (pid === 501 ? now + 500 : now + 3_600_000), killTree: async (pid) => void killed.push(pid), log: () => {} });
    expect(killed).toEqual([501]);
    expect(out.left.map((r) => r.pid)).toEqual([502]);
    expect(existsSync(file)).toBe(false);
  });
});

describe('the backend command and the product', () => {
  it('runs the server under the job helper, watching the app\'s pid, with no secret on the command line', () => {
    const c = { node: 'C:\\P\\Bogen\\resources\\runtime\\node\\node.exe', cli: 'C:\\P\\Bogen\\resources\\server\\dist\\cli.js', jobHelper: 'C:\\P\\Bogen\\resources\\bin\\bogen-job.exe', appPid: 4100 };
    expect(launchCommand(c, 29990)).toEqual({ file: c.jobHelper, args: ['--parent', '4100', '--', c.node, c.cli, 'serve', '--port', '29990'], owned: 'job' });
    expect(launchCommand({ ...c, jobHelper: null }, 29990)).toEqual({ file: c.node, args: [c.cli, 'serve', '--port', '29990'], owned: 'tree' });
  });

  it('is free and open source, with nothing to buy or activate', () => {
    expect(TERMS.model).toBe('free');
    expect(TERMS.license).toBe('GPL-3.0-or-later');
    expect(`${TERMS.summary} ${LICENSE_NOTE}`).not.toMatch(/\$|USD|trial|licen[cs]e key|activate|purchase/i);
  });

});

describe('the binary packages the Windows app ships', () => {
  it('leaves out CUDA builds and builds for another architecture, and keeps the CPU and Vulkan ones', async () => {
    const { shipsOnWindows } = await import('../scripts/lib.mjs');
    const shipped = ['@esbuild/win32-x64', '@node-llama-cpp/win-x64', '@node-llama-cpp/win-x64-vulkan', '@fugood/node-whisper-win32-x64', '@fugood/node-whisper-win32-x64-vulkan', 'sherpa-onnx-win-x64', '@reflink/reflink-win32-x64-msvc'];
    const left = ['@node-llama-cpp/win-arm64', '@node-llama-cpp/win-x64-cuda', '@node-llama-cpp/win-x64-cuda-ext', '@fugood/node-whisper-win32-x64-cuda'];
    for (const n of shipped) expect(shipsOnWindows(n, 'x64'), n).toBe(true);
    for (const n of left) expect(shipsOnWindows(n, 'x64'), n).toBe(false);
  });
});
