// App-owned pages of Bogen for Windows: welcome, starting, error, Settings, Help, About and Acknowledgements.
// Built with DOM calls and textContent only, so nothing the server or a log says is ever parsed as HTML.

interface ShellApi {
  invoke(channel: string, payload?: Record<string, unknown>): Promise<unknown>;
  onState(fn: (state: ShellState) => void): void;
}
interface Failure { title: string; detail: string; choices: ('retry' | 'other-port' | 'logs' | 'quit')[] }
interface ShellState {
  view: string;
  detail?: unknown;
  backend: { phase: string; port: number; restarts: number };
  updates: { state: string; message: string };
  settings: { port: number; updateChecks: boolean };
  release: boolean;
  flavor: Flavor;
  version: string;
}
type Flavor = 'dev' | 'unsigned' | 'release' | 'store';
/** After the version, in Settings and About: only builds that are not plain releases say what they are. */
const FLAVOR_NOTE: Record<Flavor, string> = { dev: ' (unsigned development build)', unsigned: ' (not Authenticode signed yet)', release: '', store: ' (Microsoft Store)' };
const UPDATE_NOTE: Record<Flavor, string> = {
  dev: 'This is an unsigned development build. It does not update itself; install a newer build by hand.',
  unsigned: 'This build is not Authenticode signed yet, so it cannot install updates itself. Check for Updates opens bogen.dev/windows, where the newest version is.',
  release: 'Asks the update feed for a newer signed release. Nothing installs without your click.',
  store: 'The Microsoft Store installs new versions of Bogen.',
};
interface AboutInfo {
  version: string; electron: string; chromium: string; arch: string; windows: string; release: boolean; flavor: Flavor; licenses: string; jobObject: boolean;
  terms: { summary: string; source: string }; license: string;
  claude: string | null; codex: string | null; ffmpeg: string | null;
}

const api = (window as unknown as { bogenShell: ShellApi }).bogenShell;
const root = document.getElementById('root')!;
const view = new URLSearchParams(location.search).get('view') ?? 'starting';

function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> & { className?: string } = {}, ...children: (Node | string | null)[]): HTMLElementTagNameMap[K] {
  const node = Object.assign(document.createElement(tag), props);
  for (const c of children) if (c !== null) node.append(c);
  return node;
}

function button(label: string, onClick: () => void, primary = false): HTMLButtonElement {
  return el('button', { type: 'button', className: primary ? 'primary' : '', textContent: label, onclick: onClick });
}

function render(...nodes: Node[]): void {
  root.replaceChildren(...nodes);
}

function note(text: string, isError = false): HTMLDivElement {
  return el('div', { className: `note${isError ? ' error' : ''}`, textContent: text, role: isError ? 'alert' : 'status' });
}

const found = (what: string, path: string | null, hint: string) => el('li', {}, el('span', { className: path ? 'found' : 'missing', textContent: path ? `${what}: found` : `${what}: not found` }), path ? el('code', { textContent: ` ${path}` }) : ` ${hint}`);

// ---------------------------------------------------------------- welcome (first launch), starting, error

async function welcome(): Promise<void> {
  root.className = '';
  const about = await api.invoke('about:info') as AboutInfo;
  render(
    el('h1', { textContent: 'Welcome to Bogen' }),
    el('p', { textContent: 'Bogen is a design canvas where every layer is real HTML and CSS, and your own coding agents draw with you. Your designs stay on this PC, in your Windows profile.' }),
    el('h2', { textContent: 'What you need' }),
    el('ul', {},
      el('li', { textContent: 'Nothing else to design by hand: the editor, its server and the export browser come with Bogen and work offline.' }),
      el('li', { textContent: 'For agents: Claude Code or Codex, installed and signed in with your own account and plan. Bogen starts the one you have; it never asks for, stores or sends an API key, and works without either.' }),
    ),
    el('ul', {},
      found('claude', about.claude, 'Install Claude Code from claude.com/claude-code (its Windows installer), open a new terminal and run claude once to sign in.'),
      found('codex', about.codex, 'Install Codex (npm install -g @openai/codex), then run codex once to sign in.'),
      found('ffmpeg (optional)', about.ffmpeg, 'Only for GIF replays, AVIF with transparency and voice notes; PNG, JPG, WebP, PDF, SVG, MP4 and WebM work without it.'),
    ),
    el('p', { textContent: 'Installed one just now? Bogen reads your PATH again each time it starts its server, so Retry in Settings or restarting Bogen picks it up without signing out.' }),
    el('h2', { textContent: 'Closing the window' }),
    el('p', { textContent: 'Closing Bogen’s window keeps it running in the notification area (next to the clock), so agents in a terminal keep their server. File › Exit or Exit Bogen in the tray icon’s menu quits. Settings › General changes this.' }),
    el('div', { className: 'actions' }, button('Open Bogen', () => void api.invoke('shell:open-editor'), true)),
  );
}

function starting(state: ShellState): void {
  root.className = 'centered';
  const phase = state.backend.phase;
  render(
    el('div', { className: 'spinner', ariaHidden: 'true' }),
    el('h1', { textContent: phase === 'restarting' ? 'Restarting Bogen…' : 'Starting Bogen…' }),
    el('p', { textContent: phase === 'restarting' ? `The server stopped unexpectedly and is starting again (attempt ${state.backend.restarts}). Your designs are saved on disk.` : `Starting the design server on this PC (127.0.0.1:${state.backend.port}). It answers only with Bogen’s own access key, and stays on this computer unless you turn on device sync.` }),
  );
}

function failure(state: ShellState): void {
  root.className = 'centered';
  const f = (state.detail ?? { title: 'Bogen could not start', detail: '', choices: ['retry', 'quit'] }) as Failure;
  const portInput = el('input', { type: 'number', min: '1024', max: '65535', value: String(state.backend.port === 29990 ? 29991 : state.backend.port + 1) });
  const actions = el('div', { className: 'actions' });
  for (const c of f.choices) {
    if (c === 'retry') actions.append(button('Try Again', () => void api.invoke('shell:retry'), true));
    if (c === 'logs') actions.append(button('Show Log in Explorer', () => void api.invoke('shell:show-logs')));
    if (c === 'quit') actions.append(button('Exit Bogen', () => void api.invoke('shell:quit')));
    if (c === 'other-port') {
      actions.append(el('span', {}, 'Use port ', portInput, ' '), button('Use This Port', () => {
        void api.invoke('shell:use-port', { port: Number(portInput.value) }).catch((e: Error) => actions.after(note(e.message, true)));
      }));
    }
  }
  render(el('h1', { textContent: f.title }), el('pre', { textContent: f.detail }), actions,
    el('p', { textContent: 'Agents in a terminal reach this app through its own launcher, which follows the port you choose here.' }));
}

// ---------------------------------------------------------------- settings

async function settings(): Promise<void> {
  const s = await api.invoke('settings:get') as { port: number; updateChecks: boolean; trayIcon: boolean; closeToTray: boolean; data: string; logs: string; release: boolean; flavor: Flavor };
  const about = await api.invoke('about:info') as AboutInfo;
  const status = el('div');
  const say = (text: string, isError = false) => status.replaceChildren(note(text, isError));
  const port = el('input', { type: 'number', min: '1024', max: '65535', value: String(s.port), ariaLabel: 'Port' });
  const checks = el('input', { type: 'checkbox', checked: s.updateChecks, disabled: s.flavor !== 'release', ariaLabel: 'Check for updates once a day' });
  checks.onchange = () => void api.invoke('settings:set', { updateChecks: checks.checked });
  const trayIcon = el('input', { type: 'checkbox', checked: s.trayIcon, ariaLabel: 'Show Bogen in the notification area' });
  const closeToTray = el('input', { type: 'checkbox', checked: s.closeToTray, disabled: !s.trayIcon, ariaLabel: 'Closing the window keeps Bogen running' });
  trayIcon.onchange = () => {
    closeToTray.disabled = !trayIcon.checked;
    void api.invoke('settings:set', { trayIcon: trayIcon.checked });
  };
  closeToTray.onchange = () => void api.invoke('settings:set', { closeToTray: closeToTray.checked });
  const row = (title: string, hint: string, ...control: Node[]) => el('div', { className: 'row' }, el('div', { className: 'what' }, el('div', { textContent: title }), el('div', { textContent: hint })), ...control);
  const agent = (client: 'claude-code' | 'codex', name: string, path: string | null) => button(`Connect ${name}`, () => {
    if (!path) return say(`${name} was not found on this PC. Install it, open a new terminal to check that it runs, then try again.`, true);
    say(`Adding Bogen to ${name}…`);
    void api.invoke('settings:connect-agent', { client }).then((r) => {
      const out = r as { ok: boolean; message: string };
      say(out.message, !out.ok);
    });
  });
  render(
    el('h1', { textContent: 'Settings' }),
    el('h2', { textContent: 'General' }),
    el('section', { className: 'box' },
      row('Show Bogen in the notification area', 'Opens Bogen, starts a new design and shows whether the server is running and which agents are working.', trayIcon),
      row('Closing the window keeps Bogen running', 'On: the window hides and Bogen stays in the notification area for agents. Off: closing the window exits Bogen. File › Exit always exits.', closeToTray),
    ),
    el('h2', { textContent: 'Agents' }),
    el('section', { className: 'box' },
      row('Claude Code', about.claude ? `Found: ${about.claude}. Bogen runs it with your own login and plan.` : 'Not found. Install Claude Code with its Windows installer and sign in once in a terminal.', agent('claude-code', 'Claude Code', about.claude)),
      row('Codex', about.codex ? `Found: ${about.codex}. Bogen runs it with your own login and plan.` : 'Not found. Install Codex and sign in once in a terminal.', agent('codex', 'Codex', about.codex)),
      row('What Connect does', 'Adds Bogen’s MCP server to that tool’s own settings, naming this app’s launcher. No key is written there: the launcher reads Bogen’s access key from your profile when it starts.'),
      row('FFmpeg (optional)', about.ffmpeg ? `Found at ${about.ffmpeg}. Used for GIF replays, AVIF with transparency and voice notes.` : 'Not found. MP4 and WebM exports work without it. GIF replays, AVIF with transparency and transcribing voice notes need your own ffmpeg.exe on PATH.'),
    ),
    el('h2', { textContent: 'Server' }),
    el('section', { className: 'box' },
      row('Port', 'The design server listens on 127.0.0.1 only and answers only with Bogen’s access key. Device sync over Tailscale is turned on per device in the editor, under Devices.', port, button('Apply', () => {
        void api.invoke('settings:set', { port: Number(port.value) }).then(() => say(`Restarting on port ${port.value}…`)).catch((e: Error) => say(e.message, true));
      })),
      row('Access key', 'Agents and windows of this app use a key kept in your Windows profile. Make a new one if you think another program has read it; connected agents reconnect when they next start.', button('Reset Access', () => void api.invoke('settings:reset-access').then((r) => say((r as { message: string }).message)))),
      row('Data folder', s.data, button('Open in Explorer', () => void api.invoke('settings:reveal-data'))),
      row('Logs', s.logs, button('Open in Explorer', () => void api.invoke('shell:show-logs'))),
      row('Process ownership', about.jobObject ? 'The server, its export browser and agent runs live in a Windows job owned by Bogen: when Bogen exits or crashes, all of them end.' : 'Development build without bogen-job.exe: the server tree is ended by process id only.'),
    ),
    el('h2', { textContent: 'Updates' }),
    el('section', { className: 'box' },
      row('Check once a day', UPDATE_NOTE[s.flavor], checks),
      row('Check now', '', button('Check for Updates', () => void api.invoke('updates:check').then((r) => say((r as { message: string }).message)))),
    ),
    el('h2', { textContent: 'Bogen for Windows' }),
    el('section', { className: 'box' },
      row(about.terms.summary, about.terms.source),
      row(`Version ${about.version}${FLAVOR_NOTE[about.flavor]}`, `Electron ${about.electron}, Chromium ${about.chromium}, Windows ${about.windows}, ${about.arch}. ${about.license}`),
    ),
    status,
  );
}

// ---------------------------------------------------------------- help, about, acknowledgements

function help(): void {
  const section = (title: string, ...lines: string[]) => [el('h2', { textContent: title }), ...lines.map((l) => el('p', { textContent: l }))];
  render(
    el('h1', { textContent: 'Bogen Help' }),
    ...section('Getting started', 'File › New Design (Ctrl+N) makes a design. Every layer is real HTML and CSS. Your own coding agents draw on the canvas with you: ask from the prompt bar (Ctrl+K), mention an agent in a comment, or connect Claude Code or Codex in Settings and work from a terminal.'),
    ...section('Agents', 'Bogen starts the claude and codex you installed, with your own login and plan, found on your PATH as Windows has it now. It never runs them through cmd.exe: a native claude.exe runs directly, an npm-installed one through its Node script. If one is not found, open a new terminal, check that `claude --version` or `codex --version` works, then Retry or restart Bogen. Bogen never asks for or stores API keys.'),
    ...section('Files', 'File › Open (Ctrl+O) opens .bogen files, and so does double-clicking one in Explorer. File › Save a Copy (Ctrl+Shift+S) writes the open design as a .bogen file. Exports from the editor ask where to save.'),
    ...section('Your designs', 'Designs live in %LOCALAPPDATA%\\Bogen\\data, in the same format as Bogen on Omarchy and macOS. Help › Show Data Folder opens it. Uninstalling Bogen keeps this folder.'),
    ...section('Devices and sync', 'Bogen listens on this PC only, and only answers with its own access key. To sync with your other devices over Tailscale, turn on device sync in the editor under Devices and pair them; edits merge, also after working offline.'),
    ...section('Theme files from other computers', 'Mac themes and Omarchy themes made on those systems open here as ordinary designs when they sync to this PC. Bogen for Windows does not make new ones and changes nothing about how Windows looks.'),
    ...section('The notification area', 'Bogen’s icon next to the clock opens Bogen, starts a new design and shows whether the server runs and which agents are working. Closing the window keeps Bogen there unless you turn that off in Settings › General; File › Exit quits.'),
    ...section('Video and images', 'PNG, JPG, WebP, PDF, SVG, MP4 and WebM work as they are. GIF replays, AVIF with transparency and voice transcription need your own ffmpeg.exe; Settings shows whether one was found.'),
    ...section('When something goes wrong', 'Help › Show Logs in Explorer opens backend.log and app.log. File › Exit stops the server, its export browser and any agent run; if Bogen crashes, Windows ends them too. To start over without losing designs, uninstall and install again: %LOCALAPPDATA%\\Bogen stays.'),
  );
}

async function aboutPage(): Promise<void> {
  const about = await api.invoke('about:info') as AboutInfo;
  render(
    el('h1', { textContent: 'Bogen' }),
    el('p', { textContent: `Version ${about.version}${FLAVOR_NOTE[about.flavor]}` }),
    el('p', { textContent: `Electron ${about.electron}, Chromium ${about.chromium}, Windows ${about.windows}, ${about.arch}.` }),
    el('p', { textContent: about.terms.summary }),
    el('p', { textContent: about.license }),
  );
}

async function licenses(): Promise<void> {
  const about = await api.invoke('about:info') as AboutInfo;
  render(
    el('h1', { textContent: 'Acknowledgements' }),
    el('p', { textContent: about.license }),
    el('p', { textContent: 'The license texts ship inside the app, in the folder below: Bogen’s GPL-3.0-or-later license with its exception for exports, and third-party notices, Electron and Chromium (LICENSES.chromium.html), Node.js, and the headless Chromium used for exports.' }),
    el('pre', { textContent: about.licenses }),
  );
}

// ---------------------------------------------------------------- boot

function show(state: ShellState): void {
  if (view === 'starting') starting(state);
  else if (view === 'error') failure(state);
}

const fail = (e: Error) => render(note(e.message, true));
if (view === 'settings') void settings().catch(fail);
else if (view === 'help') help();
else if (view === 'about') void aboutPage().catch(fail);
else if (view === 'licenses') void licenses().catch(fail);
else if (view === 'welcome') void welcome().catch(fail);
else {
  api.onState(show);
  void api.invoke('shell:state').then((s) => show(s as ShellState));
}
