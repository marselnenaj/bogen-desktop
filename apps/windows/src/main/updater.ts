// Updates for Bogen for Windows, the installing half. See update-core.ts for the checks before this point.
//
// After the installer passed the signed-manifest checks (size, SHA-256) and Windows' own Authenticode check against the
// running app's certificate, it waits in the cache until the person chooses Restart to Install. Then the app starts
// it (no shell, absolute path: `Bogen-Setup-….exe /S --updated --force-run`) and quits. The per-user NSIS installer
// closes what is left of Bogen in its own install folder, replaces the app files, keeps %LOCALAPPDATA%\Bogen (designs
// and settings) and starts Bogen again. A development or unsigned build never gets this far: checkAppUpdate stops it.

import { execFile, spawn } from 'node:child_process';
import { join } from 'node:path';
import { trustedKeys } from '../../../../packages/server/src/release-key.ts';
import { authenticodeArgs, checkAppUpdate, downloadVerified, feedUrl, INSTALLER_ARGS, parseAuthenticode, sameSigner, windowsPowerShellEnv, type Arch, type Authenticode, type UpdateCheck } from './update-core.ts';
import { powershellPath } from './reaper.ts';

export interface UpdaterConfig {
  feed: string | undefined;
  releaseBuild: boolean;
  version: string;
  cacheDir: string;
  /** The running Bogen.exe, whose signer an update must match. */
  exePath: string;
  osVersion: string;
  log: (line: string) => void;
  /** Quits the app once the installer runs. */
  quit: () => void;
}

export type UpdateStatus =
  | UpdateCheck
  | { state: 'downloading'; version: string; done: number; total: number; message: string }
  | { state: 'ready'; version: string; installer: string; message: string }
  | { state: 'installing'; version: string; message: string };

export function authenticode(file: string): Promise<Authenticode> {
  return new Promise((resolve) => {
    // A non-zero exit (the script stops on any error) is 'Unknown', which sameSigner refuses.
    execFile(powershellPath(), authenticodeArgs(), { timeout: 60_000, windowsHide: true, env: windowsPowerShellEnv(process.env, { BOGEN_VERIFY_PATH: file }) }, (err, stdout) => {
      resolve(err ? { status: 'Unknown', thumbprint: null, subject: null } : parseAuthenticode(String(stdout)));
    });
  });
}

export class AppUpdater {
  private status: UpdateStatus = { state: 'up-to-date', current: '', latest: '', message: 'Not checked yet.' };
  private busy = false;
  private listeners = new Set<(s: UpdateStatus) => void>();

  constructor(private readonly config: UpdaterConfig) {}

  get current(): UpdateStatus {
    return this.status;
  }

  onChange(fn: (s: UpdateStatus) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private set(s: UpdateStatus): void {
    this.status = s;
    for (const fn of this.listeners) fn(s);
  }

  /** Looks for an update. Never downloads by itself. */
  async check(): Promise<UpdateStatus> {
    if (this.busy) return this.status;
    this.busy = true;
    try {
      const result = await checkAppUpdate({
        feed: feedUrl(this.config.feed), releaseBuild: this.config.releaseBuild, keys: trustedKeys(), current: this.config.version, arch: process.arch as Arch, osVersion: this.config.osVersion,
      });
      this.config.log(`update: ${result.state}: ${result.message}`);
      this.set(result);
      return result;
    } finally {
      this.busy = false;
    }
  }

  /** Downloads and verifies the available update. Asked for by the person. */
  async download(): Promise<UpdateStatus> {
    const s = this.status;
    if (s.state !== 'available' || this.busy) return this.status;
    const feed = feedUrl(this.config.feed);
    if (!feed) return this.status;
    this.busy = true;
    const version = s.manifest.version;
    const installer = join(this.config.cacheDir, 'updates', s.build.file);
    try {
      this.set({ state: 'downloading', version, done: 0, total: s.build.size, message: `Downloading Bogen ${version}…` });
      await downloadVerified(s.build, feed, installer, fetch, (done, total) => {
        this.status = { state: 'downloading', version, done, total, message: `Downloading Bogen ${version}… ${Math.round((done / total) * 100)}%` };
      });
      this.config.log(`update: ${s.build.file} matches the signed manifest (sha256 ${s.build.sha256})`);
      const [theirs, ours] = await Promise.all([authenticode(installer), authenticode(this.config.exePath)]);
      const signer = sameSigner(theirs, ours);
      if (!signer.ok) throw new Error(`Refused ${s.build.file}: ${signer.reason}. Nothing was installed; Bogen stays as it is.`);
      this.config.log(`update: ${s.build.file} is signed by ${theirs.subject} (${theirs.thumbprint}), the same certificate as this app`);
      this.set({ state: 'ready', version, installer, message: `Bogen ${version} is ready. It is installed when you restart Bogen.` });
      return this.status;
    } catch (e) {
      this.set({ state: 'error', message: (e as Error).message });
      return this.status;
    } finally {
      this.busy = false;
    }
  }

  /** Starts the verified installer and quits, after the person asked for it. */
  restartToInstall(): void {
    const s = this.status;
    if (s.state !== 'ready') return;
    this.set({ state: 'installing', version: s.version, message: `Installing Bogen ${s.version}…` });
    try {
      const child = spawn(s.installer, [...INSTALLER_ARGS], { detached: true, stdio: 'ignore', windowsHide: false });
      child.on('error', (e) => this.set({ state: 'error', message: `The installer did not start: ${e.message}. Bogen stays as it is.` }));
      child.unref();
      this.config.log(`update: started ${s.installer} ${INSTALLER_ARGS.join(' ')}`);
      this.config.quit();
    } catch (e) {
      this.set({ state: 'error', message: `The installer did not start: ${(e as Error).message}. Bogen stays as it is.` });
    }
  }
}
