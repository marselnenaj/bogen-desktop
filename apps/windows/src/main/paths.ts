// Where Bogen for Windows keeps things. Pure: tests call it with any folders, including ones with spaces and non-ASCII
// letters in the user name (C:\Users\Zoë Müller\…).
//
// %LOCALAPPDATA%\Bogen              Electron's profile (the editor's localStorage, IndexedDB, cookies), settings.json
// %LOCALAPPDATA%\Bogen\data         BOGEN_HOME: designs, assets, history, pairings. Same format as on Omarchy and macOS
// %LOCALAPPDATA%\Bogen\Cache        what may be thrown away: crash dumps, update downloads
// %LOCALAPPDATA%\Bogen\Logs         backend.log (rotated), app.log
// %LOCALAPPDATA%\Bogen\session.key  the app's server secret (session-key.ts); cli.env next to it holds only the port
//
// LocalAppData, not the roaming AppData: designs and their assets can be large, a roaming profile copies Roaming at
// every sign-in and caps its size on managed machines, and window positions belong to one machine. The installed app
// lives elsewhere (%LOCALAPPDATA%\Programs\Bogen, written by the installer), so uninstalling never touches this folder.
// Every folder here sits in the person's own profile, whose ACL gives access to that account, SYSTEM and
// Administrators only; other standard accounts on the PC cannot read it.

import { win32 } from 'node:path';
import runtimeJson from '../../runtime.json' with { type: 'json' };

export interface AppPaths {
  /** Electron's userData. */
  support: string;
  /** BOGEN_HOME of the backend. */
  data: string;
  caches: string;
  logs: string;
  settings: string;
  /** Read by the launcher (resources\bin\bogen.cjs): the port the app's server listens on. */
  cliEnv: string;
  /** The app's server secret, read by the launcher. Never in a URL, a log or a client's config. */
  sessionKey: string;
  backendLog: string;
}

export const PRODUCT = 'Bogen';

export function windowsPaths(localAppData: string, product = PRODUCT): AppPaths {
  if (!win32.isAbsolute(localAppData)) throw new Error(`LocalAppData must be an absolute folder, not ${localAppData}`);
  const support = win32.join(localAppData, product);
  const logs = win32.join(support, 'Logs');
  return {
    support,
    data: win32.join(support, 'data'),
    caches: win32.join(support, 'Cache'),
    logs,
    settings: win32.join(support, 'settings.json'),
    cliEnv: win32.join(support, 'cli.env'),
    sessionKey: win32.join(support, 'session.key'),
    backendLog: win32.join(logs, 'backend.log'),
  };
}

/** %LOCALAPPDATA% from the environment, else <home>\AppData\Local. */
export function localAppData(env: NodeJS.ProcessEnv, home: string): string {
  const v = env.LOCALAPPDATA;
  return v && win32.isAbsolute(v) ? v : win32.join(home, 'AppData', 'Local');
}

/**
 * The backend's environment is the app's own, passed on whole (credentials, proxy settings and the person's variables
 * included), with exactly these runtime settings forced:
 * - BOGEN_NO_SANDBOX=0: the render and export browser always keeps Chromium's sandbox.
 * - NODE_OPTIONS and ELECTRON_RUN_AS_NODE removed: the bundled Node runs the bundled server only, with no `--require`
 *   injected from the environment. Neither carries a credential.
 * Provider keys and logins are not stripped: the person's own claude and codex need them.
 */
export function withAppRuntimePolicy(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = { ...env, BOGEN_NO_SANDBOX: '0' };
  for (const key of Object.keys(out)) if (/^(NODE_OPTIONS|ELECTRON_RUN_AS_NODE)$/i.test(key)) delete out[key];
  return out;
}

/** runtime.json's `layout`: one source for the scripts that place the runtimes and the app that runs them. */
export const RUNTIME_LAYOUT: { node: string; headlessShell: string; jobHelper: string; launcher: string } = {
  node: runtimeJson.layout.node, headlessShell: runtimeJson.layout.headlessShell, jobHelper: runtimeJson.layout.jobHelper, launcher: runtimeJson.layout.launcher,
};

const under = (root: string, rel: string) => win32.join(root, ...rel.split('/'));

/** Where the installed app keeps what it ships, from `process.resourcesPath` (…\Programs\Bogen\resources). */
export interface BundleLayout {
  node: string;
  cli: string;
  headlessShell: string;
  jobHelper: string;
  launcher: string;
  licenses: string;
}

export function bundleLayout(resources: string): BundleLayout {
  return {
    node: under(resources, RUNTIME_LAYOUT.node),
    cli: win32.join(resources, 'server', 'dist', 'cli.js'),
    headlessShell: under(resources, RUNTIME_LAYOUT.headlessShell),
    jobHelper: under(resources, RUNTIME_LAYOUT.jobHelper),
    launcher: under(resources, RUNTIME_LAYOUT.launcher),
    licenses: win32.join(resources, 'licenses'),
  };
}

/**
 * `npm start` in apps\windows: the app runs from apps\windows\out\app, the server from the checkout's build, on the
 * Node that runs npm (process.execPath of the build tools is not known here, so `node` from PATH, resolved by
 * win-exec rules in main). Nothing of this reaches a packaged app.
 */
export function devLayout(appPath: string, arch: string): BundleLayout {
  const repo = win32.join(appPath, '..', '..', '..', '..');
  const vendor = win32.join(appPath, '..', '..', 'vendor', arch);
  return {
    node: 'node',
    cli: win32.join(repo, 'packages', 'server', 'dist', 'cli.js'),
    headlessShell: under(vendor, RUNTIME_LAYOUT.headlessShell),
    jobHelper: win32.join(appPath, '..', 'native', 'bogen-job.exe'),
    launcher: win32.join(appPath, '..', '..', 'resources', 'bin', 'bogen.cjs'),
    licenses: repo,
  };
}
