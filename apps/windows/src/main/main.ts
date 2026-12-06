// Bogen for Windows: the Electron main process. See docs/windows/architecture.md for why it is built this way.
//
// It owns: the windows and their menu, the notification-area icon, the backend's life (backend.ts, under a Job Object),
// opening and saving .bogen files with native dialogs, the app's settings, updates (updater.ts), the server secret
// (session-key.ts) and the policy for what windows may load and ask for (policy.ts). It does not own designs: the
// backend does, exactly as on Omarchy and macOS.

import { execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createWriteStream, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { release as osRelease } from 'node:os';
import { basename, join, normalize, sep, win32 } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { pathToFileURL } from 'node:url';
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, nativeTheme, net, protocol, screen, session, shell, Tray, type MenuItemConstructorOptions, type WebContents } from 'electron';
import { planCommand } from '../../../../packages/server/src/win-exec.ts';
import { Backend, describeFailure, probeBogen } from './backend.ts';
import { trayRepresentations } from './icon.ts';
import { IpcRefused, parseIpc, type AgentClient } from './ipc.ts';
import { parseLaunchArgs } from './launch-args.ts';
import { menuTemplate, type Command, type Item } from './menu-template.ts';
import { bundleLayout, devLayout, localAppData, windowsPaths, withAppRuntimePolicy, type BundleLayout } from './paths.ts';
import { decideNavigation, decidePermission, decideWindowOpen, editorOrigin, isEditorUrl, isShellUrl, SHELL_CSP, SHELL_ORIGIN, SHELL_SCHEME } from './policy.ts';
import { LICENSE_NOTE, TERMS } from './product.ts';
import { killTree, reapChildren, systemReapDeps } from './reaper.ts';
import { authHeader, editorCookie, loadOrCreateKey, rotateKey } from './session-key.ts';
import { cliEnvText, closeAction, loadSettings, saveSettings, type Settings } from './settings.ts';
import { TRAY_GUID, TrayIcon, type TrayCommand, type TrayHandle, type TrayItem } from './tray-menu.ts';
import { AppUpdater, type UpdateStatus } from './updater.ts';
import { MIN_SIZE, restoreBounds } from './window-state.ts';
import { mergeWindowsPath, regPath, SYSTEM_KEY, USER_KEY } from './windows-path.ts';

declare const __BOGEN_FLAVOR__: 'dev' | 'unsigned' | 'release' | 'store';
declare const __BOGEN_UPDATE_FEED__: string;
declare const __BOGEN_APP_ID__: string;

/** How this build reaches people (scripts/flavor.mjs). Everything but `dev` is a distribution build. */
const FLAVOR = __BOGEN_FLAVOR__;
const RELEASE = FLAVOR !== 'dev';
/** Only an Authenticode-signed release installs updates itself; the Store updates its own package. */
const SELF_UPDATE = FLAVOR === 'release';
/** Where people get a new version of a build that does not update itself. */
const DOWNLOAD_PAGE = 'https://bogen.dev/windows';
const APP_ID = __BOGEN_APP_ID__;
const FILE_ID = /^[0-9a-zA-Z_-]{1,64}$/;
const OPEN_LIMIT = 512 * 1024 * 1024;

// ---------------------------------------------------------------- before ready

protocol.registerSchemesAsPrivileged([{ scheme: SHELL_SCHEME, privileges: { standard: true, secure: true } }]);

const launch = parseLaunchArgs(process.argv);

app.setName('Bogen');
// Taskbar grouping, notifications and the Start menu shortcut the installer makes all use this id.
app.setAppUserModelId(APP_ID);
// Development builds only: an isolated LocalAppData for automated runs, so they never touch a person's real data.
// A release build ignores it.
const devRoot = !RELEASE && process.env.BOGEN_APP_LOCALAPPDATA && win32.isAbsolute(process.env.BOGEN_APP_LOCALAPPDATA) ? process.env.BOGEN_APP_LOCALAPPDATA : null;
const paths = windowsPaths(devRoot ?? localAppData(process.env, app.getPath('home')));
app.setPath('userData', paths.support);
// The lock belongs to userData, so it is taken after setting it: one Bogen per profile, and an isolated development run
// never collides with the person's own Bogen. The running instance gets our argv through 'second-instance'.
if (!app.requestSingleInstanceLock()) app.exit(0);
app.setPath('crashDumps', join(paths.caches, 'Crashpad'));
app.setAppLogsPath(paths.logs);
for (const dir of [paths.support, paths.data, paths.caches, paths.logs]) mkdirSync(dir, { recursive: true });

const layout: BundleLayout = app.isPackaged ? bundleLayout(process.resourcesPath) : devLayout(app.getAppPath(), process.arch);
const shellRoot = join(app.getAppPath(), 'shell');
let settings: Settings = loadSettings(paths.settings);
let sessionKey = loadOrCreateKey(paths.sessionKey);
let mainWindow: BrowserWindow | null = null;
let settingsWindow: BrowserWindow | null = null;
let quitting = false;
let shellView: { view: string; detail?: unknown } = { view: 'starting' };
const pendingOpens: string[] = [...launch.files];

function appLog(line: string): void {
  try {
    writeFileSync(join(paths.logs, 'app.log'), `${new Date().toISOString()} ${line}\n`, { flag: 'a' });
  } catch {
    // Logging must never take the app down.
  }
}

// ---------------------------------------------------------------- backend

function rotate(path: string, limit = 5 * 1024 * 1024): void {
  try {
    if (statSync(path).size > limit) renameSync(path, path.replace(/\.log$/, '.1.log'));
  } catch {
    // No log yet.
  }
}

rotate(paths.backendLog);
const backendLog = createWriteStream(paths.backendLog, { flags: 'a' });

/** The node.exe that runs the server: the bundled one, or in development the one on PATH, resolved without a shell. */
function nodePath(): string {
  if (app.isPackaged) return layout.node;
  try {
    return planCommand('node', []).file;
  } catch {
    return 'node';
  }
}

/** PATH from the registry as it is now, then the inherited one, then known CLI folders (windows-path.ts). */
async function currentPath(): Promise<string> {
  const [user, system] = await Promise.all([regPath(USER_KEY), regPath(SYSTEM_KEY)]);
  const inherited = process.env.Path ?? process.env.PATH ?? '';
  return mergeWindowsPath([user, system, inherited], process.env, (dir) => existsSync(dir));
}

function jobHelper(): string | null {
  return existsSync(layout.jobHelper) && win32.isAbsolute(layout.jobHelper) ? layout.jobHelper : null;
}

function backendEnv(path: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  // One PATH entry, whatever its case: Windows keeps one, a copied object may have two.
  for (const key of Object.keys(env)) if (key.toUpperCase() === 'PATH') delete env[key];
  Object.assign(env, {
    Path: path,
    BOGEN_HOME: paths.data,
    // The server's token mode: nothing reaches it over loopback without this secret (session-key.ts).
    BOGEN_TOKEN: sessionKey,
    // The app updates itself; the server's npm updater must not even look.
    BOGEN_UPDATE_CHECK: 'off',
    // MCP client configs name the app's node.exe and launcher (install.ts windowsSelfCommand), never a secret.
    BOGEN_SELF_COMMAND: nodePath(),
    BOGEN_SELF_ARGS: JSON.stringify([layout.launcher]),
  });
  if (app.isPackaged) env.BOGEN_WINDOWS_APP_EXE = process.execPath;
  if (existsSync(layout.headlessShell)) env.BOGEN_BROWSER = layout.headlessShell;
  const helper = jobHelper();
  if (helper) env.BOGEN_JOB_HELPER = helper;
  return withAppRuntimePolicy(env);
}

function previousServer(): { pid: number; instance: string } | null {
  try {
    const { pid, instance } = JSON.parse(readFileSync(join(paths.data, 'server.json'), 'utf8')) as { pid?: unknown; instance?: unknown };
    if (typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 4) return null;
    if (typeof instance !== 'string' || !/^[0-9a-f]{32}$/.test(instance)) return null;
    return { pid, instance };
  } catch {
    return null;
  }
}

const backend = new Backend(
  { node: nodePath(), cli: layout.cli, jobHelper: jobHelper(), appPid: process.pid, port: settings.port, env: { ...process.env }, cwd: paths.data },
  {
    spawn: (command, args, options) => spawn(command, args, options),
    probe: (port) => probeBogen(port, sessionKey),
    kill: (pid) => process.kill(pid),
    killTree: (pid) => killTree(pid),
    alive: (pid) => {
      try {
        process.kill(pid, 0);
        return true;
      } catch (e) {
        return (e as NodeJS.ErrnoException).code === 'EPERM';
      }
    },
    previousServer,
    newInstance: () => randomBytes(16).toString('hex'),
    reap: async () => {
      await reapChildren(join(paths.data, 'children.json'), systemReapDeps(appLog));
    },
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    now: () => Date.now(),
    log: (chunk) => backendLog.write(chunk),
  },
);

backend.onChange((state) => {
  appLog(`backend: ${state.phase}${state.reason ? ` (${state.reason.code})` : ''}${state.owned ? ` [${state.owned}]` : ''}`);
  if (state.phase === 'ready') {
    writeCliEnv(state.port);
    if (mainWindow && !isEditorUrl(mainWindow.webContents.getURL(), state.port) && isShellUrl(mainWindow.webContents.getURL()) && shellView.view !== 'welcome') void showEditor();
    void drainOpens();
  } else if (state.phase === 'failed' && state.reason) {
    showShell('error', describeFailure(state.reason));
  }
  pushState();
  tray.update();
});

function writeCliEnv(port: number): void {
  try {
    writeFileSync(paths.cliEnv, cliEnvText(port));
  } catch (e) {
    appLog(`cli.env: ${(e as Error).message}`);
  }
}

async function startBackend(): Promise<void> {
  if (!shellView.view.startsWith('welcome')) showShell('starting');
  const path = await currentPath();
  appLog(`backend PATH has ${path.split(';').length} folders`);
  backend.setPort(settings.port);
  backend.setEnv(backendEnv(path));
  const missing = [layout.cli, ...(app.isPackaged ? [layout.node, layout.jobHelper] : [])].find((p) => !existsSync(p));
  if (missing) {
    showShell('error', { title: 'This copy of Bogen is incomplete', detail: `${missing} is missing. ${app.isPackaged ? 'Install Bogen again; your designs are kept.' : 'Run npm run build in the checkout and npm run build-native in apps\\windows first.'}`, choices: ['quit'] });
    return;
  }
  await backend.start();
}

// ---------------------------------------------------------------- windows

const webPreferences = (): Electron.WebPreferences => ({
  preload: join(app.getAppPath(), 'dist', 'preload.cjs'),
  contextIsolation: true,
  sandbox: true,
  nodeIntegration: false,
  nodeIntegrationInSubFrames: false,
  nodeIntegrationInWorker: false,
  webSecurity: true,
  allowRunningInsecureContent: false,
  webviewTag: false,
  navigateOnDragDrop: false,
  safeDialogs: true,
  spellcheck: true,
  devTools: !RELEASE,
});

const background = () => (nativeTheme.shouldUseDarkColors ? '#1f1f1f' : '#ffffff');
const windowIcon = () => {
  const image = nativeImage.createEmpty();
  for (const r of trayRepresentations()) image.addRepresentation({ scaleFactor: r.scaleFactor, buffer: r.png });
  return image;
};

function createMainWindow(show: boolean): BrowserWindow {
  const frame = restoreBounds(settings.window, screen.getAllDisplays().map((d) => d.workArea), screen.getPrimaryDisplay().workArea);
  const win = new BrowserWindow({
    ...frame,
    minWidth: MIN_SIZE.width,
    minHeight: MIN_SIZE.height,
    title: 'Bogen',
    show: false,
    backgroundColor: background(),
    icon: windowIcon(),
    webPreferences: webPreferences(),
  });
  if (frame.maximized) win.maximize();
  if (frame.fullScreen) win.setFullScreen(true);
  if (show) win.once('ready-to-show', () => win.show());
  const remember = () => {
    if (win.isDestroyed()) return;
    const normal = win.getNormalBounds();
    settings = { ...settings, window: { ...normal, ...(win.isMaximized() ? { maximized: true } : {}), ...(win.isFullScreen() ? { fullScreen: true } : {}) } };
    saveSettings(paths.settings, settings);
  };
  win.on('close', (event) => {
    remember();
    if (closeAction(settings, quitting) === 'hide') {
      event.preventDefault();
      win.hide();
      if (!settings.closeNoticeShown) {
        settings = { ...settings, closeNoticeShown: true };
        saveSettings(paths.settings, settings);
        tray.notice('Bogen is still running', 'Agents keep their server. Open Bogen from this icon; Exit Bogen in its menu quits. Settings › General changes what closing the window does.');
      }
    }
  });
  win.on('closed', () => {
    if (mainWindow === win) mainWindow = null;
  });
  return win;
}

function ensureMainWindow(show = true): BrowserWindow {
  if (!mainWindow || mainWindow.isDestroyed()) {
    mainWindow = createMainWindow(show);
    if (backend.current.phase === 'ready' && !shellView.view.startsWith('welcome')) void showEditor();
    else void mainWindow.loadURL(shellUrl(shellView.view));
  }
  return mainWindow;
}

function bringForward(win: BrowserWindow): void {
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function shellUrl(view: string): string {
  return `${SHELL_ORIGIN}/index.html?view=${encodeURIComponent(view)}`;
}

function showShell(view: string, detail?: unknown): void {
  shellView = { view, detail };
  const win = ensureMainWindow(!launch.background);
  if (!isShellUrl(win.webContents.getURL()) || !win.webContents.getURL().includes(`view=${view}`)) void win.loadURL(shellUrl(view));
  pushState();
}

async function showEditor(hash = ''): Promise<void> {
  const win = ensureMainWindow(!launch.background);
  const port = backend.current.port;
  // The editor's session: an HttpOnly, SameSite=Strict cookie for exactly the server's origin. Never in the URL, so it
  // is in no history, no log and no Referer; and page script, including design HTML, cannot read it.
  await session.defaultSession.cookies.set(editorCookie(port, sessionKey)).catch((e: Error) => appLog(`cookie: ${e.message}`));
  shellView = { view: 'editor' };
  await win.loadURL(`${editorOrigin(port)}/${hash}`).catch((e: Error) => appLog(`editor load: ${e.message}`));
}

function stateForShell(): unknown {
  return { ...shellView, backend: backend.current, updates: updater.current, settings: { port: settings.port, updateChecks: settings.updateChecks }, release: RELEASE, flavor: FLAVOR, version: app.getVersion() };
}

function pushState(): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed() && isShellUrl(win.webContents.getURL())) win.webContents.send('bogen:state', stateForShell());
  }
}

function openSettings(): void {
  if (settingsWindow && !settingsWindow.isDestroyed()) {
    bringForward(settingsWindow);
    return;
  }
  settingsWindow = new BrowserWindow({
    width: 680, height: 680, minWidth: 420, minHeight: 360, minimizable: false, fullscreenable: false, title: 'Bogen Settings', show: false,
    backgroundColor: background(), icon: windowIcon(), autoHideMenuBar: true, webPreferences: webPreferences(),
  });
  settingsWindow.setMenu(null);
  settingsWindow.once('ready-to-show', () => settingsWindow?.show());
  void settingsWindow.loadURL(shellUrl('settings'));
  settingsWindow.on('closed', () => {
    settingsWindow = null;
  });
}

function openShellWindow(view: 'help' | 'licenses' | 'about', title: string): void {
  const win = new BrowserWindow({ width: view === 'about' ? 520 : 760, height: view === 'about' ? 460 : 680, title, icon: windowIcon(), autoHideMenuBar: true, webPreferences: webPreferences(), backgroundColor: background() });
  win.setMenu(null);
  void win.loadURL(shellUrl(view));
}

// ---------------------------------------------------------------- web contents policy

app.on('web-contents-created', (_e, contents: WebContents) => {
  contents.on('will-attach-webview', (event) => event.preventDefault());
  contents.setWindowOpenHandler(({ url }) => {
    const d = decideWindowOpen(url, backend.current.port);
    if (d.action === 'external') void shell.openExternal(d.url);
    if (d.action === 'child') return { action: 'allow', overrideBrowserWindowOptions: { width: 1280, height: 860, icon: windowIcon(), webPreferences: webPreferences() } };
    return { action: 'deny' };
  });
  // Only navigations a page starts reach here; main's own loadURL (shell ⇄ editor) does not. So a page may move to an
  // app page only from an app page: the editor, which shows untrusted design HTML, can never reach the shell bridge.
  const guard = (event: Electron.Event, url: string) => {
    if (isShellUrl(url)) {
      if (!isShellUrl(contents.getURL())) {
        event.preventDefault();
        appLog(`blocked navigation from ${contents.getURL().slice(0, 120)} to an app page`);
      }
      return;
    }
    const d = decideNavigation(url, backend.current.port);
    if (d.action === 'allow') return;
    event.preventDefault();
    if (d.action === 'external') void shell.openExternal(d.url);
    else appLog(`blocked navigation to ${url.slice(0, 200)}`);
  };
  contents.on('will-navigate', guard);
  contents.on('will-redirect', guard);
  contents.on('will-frame-navigate', (event) => {
    const url = event.url;
    if (event.isMainFrame) return;
    if (isEditorUrl(url, backend.current.port) || /^(about|blob|data):/.test(url)) return;
    event.preventDefault();
  });
});

function installSessionPolicy(): void {
  const ses = session.defaultSession;
  ses.setPermissionRequestHandler((wc, permission, callback, details) => {
    callback(decidePermission(permission, details.requestingUrl || wc.getURL(), backend.current.port));
  });
  ses.setPermissionCheckHandler((_wc, permission, requestingOrigin) => decidePermission(permission, requestingOrigin, backend.current.port));
  ses.setDevicePermissionHandler(() => false);
  ses.setDisplayMediaRequestHandler((_req, callback) => callback({}));
  ses.on('will-download', (_e, item) => {
    item.setSaveDialogOptions({ title: 'Save', defaultPath: join(app.getPath('downloads'), item.getFilename()) });
  });
}

function serveShellProtocol(): void {
  protocol.handle(SHELL_SCHEME, async (request) => {
    const url = new URL(request.url);
    if (url.host !== 'app') return new Response('Not found', { status: 404 });
    const rel = normalize(decodeURIComponent(url.pathname)).replace(/^([/\\])+/, '');
    const file = join(shellRoot, rel || 'index.html');
    if (!file.startsWith(shellRoot + sep)) return new Response('Not found', { status: 404 });
    const res = await net.fetch(pathToFileURL(file).toString()).catch(() => null);
    if (!res || !res.ok) return new Response('Not found', { status: 404 });
    const headers = new Headers(res.headers);
    headers.set('Content-Security-Policy', SHELL_CSP);
    headers.set('X-Content-Type-Options', 'nosniff');
    return new Response(res.body, { status: 200, headers });
  });
}

// ---------------------------------------------------------------- files

async function api(path: string, init: RequestInit = {}): Promise<Response> {
  if (backend.current.phase !== 'ready') throw new Error('The Bogen server is not running.');
  return fetch(`${backend.url}${path}`, { ...init, headers: { ...(init.headers as Record<string, string> | undefined), ...authHeader(sessionKey) } });
}

async function importBogenFile(path: string): Promise<string> {
  const info = statSync(path);
  if (!info.isFile()) throw new Error(`${path} is not a file.`);
  if (info.size > OPEN_LIMIT) throw new Error('The file is larger than 512 MB, which is more than Bogen opens.');
  const bytes = await readFile(path);
  const res = await api('/api/files/import', { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'X-Bogen-Filename': encodeURIComponent(basename(path)).replace(/%20/g, ' ') }, body: bytes });
  const body = await res.json().catch(() => ({})) as { id?: string; error?: string };
  if (!res.ok || !body.id || !FILE_ID.test(body.id)) throw new Error(body.error ?? `The server answered ${res.status}.`);
  return body.id;
}

async function drainOpens(): Promise<void> {
  if (backend.current.phase !== 'ready') return;
  while (pendingOpens.length) {
    const path = pendingOpens.shift()!;
    try {
      if (!path.toLowerCase().endsWith('.bogen')) throw new Error('Bogen opens .bogen files. Import HTML, images, SVG, Figma and websites from inside a design.');
      const id = await importBogenFile(path);
      bringForward(ensureMainWindow());
      await showEditor(`#/file/${id}`);
      app.addRecentDocument(path);
    } catch (e) {
      void dialog.showMessageBox({ type: 'warning', message: `Could not open ${basename(path)}`, detail: (e as Error).message });
    }
  }
}

function currentFileId(): string | null {
  const url = mainWindow?.webContents.getURL() ?? '';
  const m = /#\/file\/([^/?#]+)/.exec(url);
  return m && FILE_ID.test(m[1]!) && isEditorUrl(url, backend.current.port) ? m[1]! : null;
}

async function saveCopy(): Promise<void> {
  const id = currentFileId();
  if (!id) {
    void dialog.showMessageBox({ type: 'info', message: 'Open a design first', detail: 'Save a Copy writes the design that is open as a .bogen file.' });
    return;
  }
  const list = await (await api('/api/files')).json() as { id: string; name: string }[];
  // Characters Windows does not allow in file names, and trailing dots or spaces.
  const name = (list.find((f) => f.id === id)?.name ?? 'Design').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-').replace(/[. ]+$/, '') || 'Design';
  const target = await dialog.showSaveDialog(mainWindow!, { title: 'Save a Copy', defaultPath: join(app.getPath('documents'), `${name}.bogen`), filters: [{ name: 'Bogen design', extensions: ['bogen'] }] });
  if (target.canceled || !target.filePath) return;
  const res = await api(`/api/files/${id}/download`);
  if (!res.ok || !res.body) throw new Error(`The server answered ${res.status}.`);
  const tmp = `${target.filePath}.bogen-part`;
  await pipeline(Readable.fromWeb(res.body as never), createWriteStream(tmp));
  renameSync(tmp, target.filePath);
  app.addRecentDocument(target.filePath);
}

async function newDesign(): Promise<void> {
  const res = await api('/api/files', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  const body = await res.json() as { id?: string };
  if (!res.ok || !body.id || !FILE_ID.test(body.id)) throw new Error(`The server answered ${res.status}.`);
  bringForward(ensureMainWindow());
  await showEditor(`#/file/${body.id}`);
}

async function openDialog(): Promise<void> {
  const picked = await dialog.showOpenDialog({ title: 'Open', properties: ['openFile', 'multiSelections'], filters: [{ name: 'Bogen design', extensions: ['bogen'] }] });
  if (picked.canceled) return;
  pendingOpens.push(...picked.filePaths);
  await drainOpens();
}

// ---------------------------------------------------------------- agents

/**
 * Runs `bogen install <client>` through the app's launcher: the client's config then starts `bogen mcp` with the app's
 * node.exe and launcher (absolute paths, no secret). No shell: the launcher's argv is fixed, the client is validated.
 */
function connectAgent(client: AgentClient): Promise<{ ok: boolean; message: string }> {
  return currentPath().then((path) => new Promise((resolve) => {
    execFile(nodePath(), [layout.launcher, 'install', client], { timeout: 60_000, windowsHide: true, env: backendEnv(path) }, (err, stdout, stderr) => {
      resolve({ ok: !err, message: `${String(stdout)}${String(stderr)}`.trim() || (err ? err.message : 'Done.') });
    });
  }));
}

async function agentsFound(): Promise<{ claude: string | null; codex: string | null; ffmpeg: string | null }> {
  const env = { ...process.env, Path: await currentPath() };
  const find = (name: string) => {
    try {
      return planCommand(name, [], env, 'win32').file;
    } catch {
      return null;
    }
  };
  return { claude: find('claude'), codex: find('codex'), ffmpeg: find('ffmpeg') };
}

// ---------------------------------------------------------------- IPC

ipcMain.handle('bogen', async (event, channel: unknown, payload: unknown) => {
  const frame = event.senderFrame;
  let req;
  try {
    req = parseIpc(channel, payload, frame?.url ?? '', Boolean(frame && frame.parent === null));
  } catch (e) {
    appLog(`ipc refused from ${(frame?.url ?? '?').slice(0, 120)}: ${(e as Error).message}`);
    throw e instanceof IpcRefused ? new Error(e.message) : e;
  }
  switch (req.channel) {
    case 'shell:state':
      return stateForShell();
    case 'shell:retry':
      void startBackend();
      return true;
    case 'shell:use-port':
      settings = { ...settings, port: req.port };
      saveSettings(paths.settings, settings);
      void startBackend();
      return true;
    case 'shell:open-editor':
      shellView = { view: 'editor' };
      if (backend.current.phase === 'ready') void showEditor();
      else showShell('starting');
      return true;
    case 'shell:show-logs':
      shell.showItemInFolder(paths.backendLog);
      return true;
    case 'shell:quit':
      app.quit();
      return true;
    case 'settings:get':
      return { port: settings.port, updateChecks: settings.updateChecks, trayIcon: settings.trayIcon, closeToTray: settings.closeToTray, data: paths.data, logs: paths.logs, release: RELEASE, flavor: FLAVOR };
    case 'settings:set':
      settings = {
        ...settings,
        ...(req.updateChecks !== undefined ? { updateChecks: req.updateChecks } : {}),
        ...(req.port !== undefined ? { port: req.port } : {}),
        ...(req.trayIcon !== undefined ? { trayIcon: req.trayIcon } : {}),
        ...(req.closeToTray !== undefined ? { closeToTray: req.closeToTray } : {}),
      };
      saveSettings(paths.settings, settings);
      if (req.trayIcon !== undefined) tray.setVisible(req.trayIcon);
      if (req.port !== undefined && req.port !== backend.current.port) {
        await backend.stop();
        void startBackend();
      }
      return { port: settings.port, updateChecks: settings.updateChecks, trayIcon: settings.trayIcon, closeToTray: settings.closeToTray };
    case 'settings:connect-agent':
      return connectAgent(req.client);
    case 'settings:reveal-data':
      void shell.openPath(paths.data);
      return true;
    case 'settings:reset-access': {
      // A new secret: terminal agents and other windows must reconnect. The server restarts with it.
      sessionKey = rotateKey(paths.sessionKey);
      await session.defaultSession.cookies.remove(editorOrigin(backend.current.port), 'bogen_token').catch(() => {});
      await backend.stop();
      void startBackend();
      appLog('session key rotated by the person');
      return { ok: true, message: 'Bogen made a new access key and restarted its server. Agents in a terminal reconnect the next time they start.' };
    }
    case 'updates:check':
      return checkForUpdates();
    case 'updates:install':
      if (updater.current.state === 'available') return updater.download();
      if (updater.current.state === 'ready') updater.restartToInstall();
      return updater.current;
    case 'about:info':
      return {
        version: app.getVersion(), electron: process.versions.electron, chromium: process.versions.chrome, arch: process.arch, windows: osRelease(),
        terms: TERMS, license: LICENSE_NOTE, release: RELEASE, flavor: FLAVOR, licenses: layout.licenses, jobObject: Boolean(jobHelper()),
        ...(await agentsFound()),
      };
  }
});

// ---------------------------------------------------------------- menu

function runCommand(command: Command, item: Item): void {
  const wc = BrowserWindow.getFocusedWindow()?.webContents;
  if (item.sendKey && wc) {
    if (isShellUrl(wc.getURL())) {
      if (command === 'undo') wc.undo();
      else if (command === 'redo') wc.redo();
      else if (command === 'select-all') wc.selectAll();
      return;
    }
    const keyCode = item.sendKey.key;
    wc.sendInputEvent({ type: 'keyDown', keyCode, modifiers: item.sendKey.modifiers });
    wc.sendInputEvent({ type: 'char', keyCode, modifiers: item.sendKey.modifiers });
    wc.sendInputEvent({ type: 'keyUp', keyCode, modifiers: item.sendKey.modifiers });
    return;
  }
  const fail = (e: Error) => void dialog.showMessageBox({ type: 'warning', message: 'That did not work', detail: e.message });
  switch (command) {
    case 'about': openShellWindow('about', 'About Bogen'); break;
    case 'settings': openSettings(); break;
    case 'check-updates': void checkForUpdates().then((s) => dialog.showMessageBox({ type: 'info', message: 'Updates', detail: s.message, buttons: s.state === 'available' ? ['Download and Install', 'Later'] : ['OK'] }).then((r) => {
      if (s.state === 'available' && r.response === 0) void updater.download();
    })); break;
    case 'new-design': newDesign().catch(fail); break;
    case 'open': openDialog().catch(fail); break;
    case 'save-copy': saveCopy().catch(fail); break;
    case 'home': if (backend.current.phase === 'ready') void showEditor('#/'); break;
    case 'close-window': BrowserWindow.getFocusedWindow()?.close(); break;
    case 'exit': app.quit(); break;
    case 'reload-editor': if (backend.current.phase === 'ready') void showEditor(currentFileId() ? `#/file/${currentFileId()}` : ''); break;
    case 'show-logs': shell.showItemInFolder(paths.backendLog); break;
    case 'show-data': void shell.openPath(paths.data); break;
    case 'help': openShellWindow('help', 'Bogen Help'); break;
    case 'acknowledgements': openShellWindow('licenses', 'Acknowledgements'); break;
    default: break;
  }
}

function buildMenu(items: Item[]): MenuItemConstructorOptions[] {
  return items.filter((i) => !(i.devOnly && RELEASE)).map((i): MenuItemConstructorOptions => {
    if (i.separator) return { type: 'separator' };
    const out: MenuItemConstructorOptions = {};
    if (i.label) out.label = i.label;
    if (i.role) out.role = i.role as MenuItemConstructorOptions['role'];
    if (i.accelerator) out.accelerator = i.accelerator;
    if (i.registerAccelerator === false) out.registerAccelerator = false;
    if (i.submenu) out.submenu = buildMenu(i.submenu);
    if (i.command) {
      const command = i.command;
      out.click = () => runCommand(command, i);
    }
    return out;
  });
}

// ---------------------------------------------------------------- notification-area icon

function runTrayCommand(command: TrayCommand): void {
  const fail = (e: Error) => void dialog.showMessageBox({ type: 'warning', message: 'That did not work', detail: e.message });
  switch (command) {
    case 'open': bringForward(ensureMainWindow()); break;
    case 'new-design': newDesign().catch(fail); break;
    case 'settings': openSettings(); break;
    case 'hide-icon':
      settings = { ...settings, trayIcon: false };
      saveSettings(paths.settings, settings);
      tray.setVisible(false);
      void dialog.showMessageBox({ type: 'info', message: 'The tray icon is hidden', detail: 'Closing Bogen’s window now quits Bogen. To show the icon again, open File › Settings and turn on Show Bogen in the notification area.' });
      break;
    case 'quit': app.quit(); break;
  }
}

function trayMenu(items: TrayItem[]): Menu {
  return Menu.buildFromTemplate(items.map((i): MenuItemConstructorOptions => {
    if (i.separator) return { type: 'separator' };
    const command = i.command;
    return { label: i.label ?? '', enabled: i.enabled !== false, ...(command ? { click: () => runTrayCommand(command) } : {}) };
  }));
}

let electronTray: Tray | null = null;

function createTray(onOpen: () => void, onMenu: () => void): TrayHandle {
  const image = nativeImage.createEmpty();
  for (const r of trayRepresentations()) image.addRepresentation({ scaleFactor: r.scaleFactor, buffer: r.png });
  const t = new Tray(image, TRAY_GUID);
  electronTray = t;
  t.on('click', onOpen);
  t.on('double-click', onOpen);
  t.on('right-click', onMenu);
  return {
    setToolTip: (text) => t.setToolTip(text),
    popUp: (items) => t.popUpContextMenu(trayMenu(items)),
    destroy: () => {
      t.destroy();
      if (electronTray === t) electronTray = null;
    },
    isDestroyed: () => t.isDestroyed(),
  };
}

// Held for the app's whole life: a Tray nobody references is collected and vanishes from the notification area.
const trayIcon = new TrayIcon({
  create: createTray,
  backend: () => backend.current,
  status: async (signal) => {
    const res = await api('/api/status', { signal });
    if (!res.ok) throw new Error(`status ${res.status}`);
    return res.json();
  },
  timeout: (ms) => AbortSignal.timeout(ms),
  openWindow: () => bringForward(ensureMainWindow()),
});
const tray = {
  setVisible: (on: boolean) => trayIcon.setVisible(on),
  update: () => trayIcon.update(),
  destroy: () => trayIcon.destroy(),
  /** A one-line notice from the tray icon (a Windows notification balloon), when the icon is shown. */
  notice: (title: string, content: string) => {
    if (electronTray && !electronTray.isDestroyed()) electronTray.displayBalloon({ title, content, iconType: 'info', noSound: true });
  },
};

// ---------------------------------------------------------------- updates

const updater = new AppUpdater({
  feed: __BOGEN_UPDATE_FEED__ || undefined, releaseBuild: SELF_UPDATE && app.isPackaged, version: app.getVersion(), cacheDir: paths.caches,
  exePath: process.execPath, osVersion: osRelease(), log: appLog, quit: () => app.quit(),
});
updater.onChange(() => pushState());

/**
 * Check for Updates, from the menu and from Settings. A signed release asks its feed; a build that does not update itself
 * opens the download page (or, from the Store, says the Store does it) and changes nothing.
 */
async function checkForUpdates(): Promise<UpdateStatus> {
  if (FLAVOR === 'store') return { state: 'up-to-date', current: app.getVersion(), latest: '', message: 'The Microsoft Store keeps Bogen up to date.' };
  if (!SELF_UPDATE) {
    void shell.openExternal(DOWNLOAD_PAGE);
    return { state: 'up-to-date', current: app.getVersion(), latest: '', message: `This build does not update itself. ${DOWNLOAD_PAGE} has the newest version: run its setup program over this one, your designs stay.` };
  }
  return updater.check();
}

function scheduleUpdateChecks(): void {
  if (!SELF_UPDATE || !__BOGEN_UPDATE_FEED__) return;
  const tick = () => {
    if (settings.updateChecks) void updater.check();
  };
  setTimeout(tick, 5 * 60_000).unref();
  setInterval(tick, 24 * 3600_000).unref();
}

// ---------------------------------------------------------------- lifecycle

async function confirmQuit(): Promise<boolean> {
  if (backend.current.phase !== 'ready' || launch.quit) return true;
  try {
    const status = await (await api('/api/status', { signal: AbortSignal.timeout(2000) })).json() as { agents?: { name: string; status: string }[] };
    const working = (status.agents ?? []).filter((a) => a.status !== 'idle');
    if (!working.length) return true;
    const r = await dialog.showMessageBox({ type: 'warning', message: 'An agent is still working', detail: `${working.map((a) => a.name).join(', ')} ${working.length === 1 ? 'is' : 'are'} working in Bogen. Exiting stops the server, and with it ${working.length === 1 ? 'that run' : 'those runs'}. Changes made so far are saved.`, buttons: ['Exit', 'Cancel'], defaultId: 1, cancelId: 1 });
    return r.response === 0;
  } catch {
    return true;
  }
}

let quitAsked = false;
app.on('before-quit', (event) => {
  if (quitting) return;
  event.preventDefault();
  if (quitAsked) return;
  quitAsked = true;
  void (async () => {
    if (!(await confirmQuit())) {
      quitAsked = false;
      return;
    }
    quitting = true;
    await backend.stop();
    backendLog.end();
    app.quit();
  })();
});

app.on('will-quit', () => tray.destroy());

// Windows sends no SIGTERM to a GUI app; a console Ctrl+C in a development run does reach here.
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => app.quit());

// With the tray icon, Bogen keeps running for agents when its windows are closed; without it, closing quits.
app.on('window-all-closed', () => {
  if (!settings.trayIcon || !settings.closeToTray) app.quit();
});

app.on('second-instance', (_e, argv) => {
  const args = parseLaunchArgs(argv);
  if (args.quit) {
    app.quit();
    return;
  }
  if (args.files.length) {
    pendingOpens.push(...args.files);
    void drainOpens();
    return;
  }
  if (args.newDesign && backend.current.phase === 'ready') {
    void newDesign().catch(() => {});
    return;
  }
  if (args.background) return; // `bogen mcp` asked for a running app: it is.
  bringForward(ensureMainWindow());
});

app.whenReady().then(async () => {
  serveShellProtocol();
  installSessionPolicy();
  Menu.setApplicationMenu(Menu.buildFromTemplate(buildMenu(menuTemplate())));
  // A Jump List task on the taskbar button and Start menu tile: a new design from a running or starting Bogen.
  app.setUserTasks([{ program: process.execPath, arguments: '--new-design', iconPath: process.execPath, iconIndex: 0, title: 'New Design', description: 'Start a new Bogen design' }]);
  tray.setVisible(settings.trayIcon);
  if (launch.background && !settings.trayIcon) launch.background = false;
  if (!settings.welcomed) {
    shellView = { view: 'welcome' };
    launch.background = false;
  }
  mainWindow = createMainWindow(!launch.background);
  void mainWindow.loadURL(shellUrl(shellView.view));
  if (!settings.welcomed) {
    settings = { ...settings, welcomed: true };
    saveSettings(paths.settings, settings);
  }
  await startBackend();
  if (launch.newDesign && backend.current.phase === 'ready') void newDesign().catch(() => {});
  if (launch.quit) app.quit();
  scheduleUpdateChecks();
}).catch((e: Error) => {
  appLog(`startup: ${e.stack ?? e.message}`);
  dialog.showErrorBox('Bogen could not start', e.message);
});
