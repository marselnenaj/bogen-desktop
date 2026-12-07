// Runs the Bogen server (`node.exe cli.js serve`) as the app's own, and owns its whole life:
//
//   idle → starting → ready ⇄ (crash → restarting) → failed | stopping → stopped
//
// Windows ownership (docs/windows/architecture.md):
// - The server runs under bogen-job.exe (apps/windows/native/bogen-job.c): a Job Object with KILL_ON_JOB_CLOSE and no
//   breakaway, which also watches this app's pid. The server, the render browser it starts and every agent CLI (which
//   the server runs under a nested job of its own) are in it. If the app crashes, is killed in Task Manager or the
//   helper itself is ended, Windows ends the whole tree; nothing outlives the app, and nothing is found by name or port.
// - A polite stop closes the server's stdin (BOGEN_EXIT_WITH_STDIN): the server ends its agent runs and browser and
//   exits. If it has not within the stop timeout, the helper is terminated, which ends the job.
// - Without the helper (a development run before `npm run build-native`), the server's tree is ended with
//   taskkill /PID <pid> /T /F, and children.json is reaped by pid and start time: the weaker fallback, logged as such.
//
// Authentication: the server runs in its token mode (BOGEN_TOKEN in its environment, never on a command line), so
// other accounts on the PC cannot use it over loopback. Every probe sends the token. Ready means: the server answers
// /api/status with that token AND reports the random instance id this app gave this launch. Anything else on the port
// is not ready, however healthy it looks, and is never stopped by this app.
//
// Pure apart from the injected dependencies; tests run it against real child processes.

import type { ChildProcess, SpawnOptions } from 'node:child_process';

export type ProbeAnswer = { kind: 'bogen'; pid?: number; instance?: string; version: string } | { kind: 'locked' } | { kind: 'other' } | { kind: 'none' } | { kind: 'busy' };

export type Phase = 'idle' | 'starting' | 'ready' | 'restarting' | 'failed' | 'stopping' | 'stopped';

export type FailReason =
  | { code: 'port-other'; port: number }
  | { code: 'port-bogen'; port: number; version: string; pid?: number }
  | { code: 'exited'; exitCode: number | null; signal: string | null; tail: string }
  | { code: 'timeout'; seconds: number; tail: string }
  | { code: 'spawn'; message: string }
  | { code: 'crash-loop'; restarts: number; tail: string };

export interface BackendState { phase: Phase; port: number; pid?: number; version?: string; reason?: FailReason; restarts: number; owned?: 'job' | 'tree' }

export interface BackendDeps {
  spawn(command: string, args: string[], options: SpawnOptions): ChildProcess;
  probe(port: number): Promise<ProbeAnswer>;
  /** TerminateProcess of one pid (Node's process.kill on Windows). */
  kill(pid: number): void;
  /** taskkill /PID <pid> /T /F: the fallback for a tree without a job. */
  killTree(pid: number): Promise<void>;
  alive(pid: number): boolean;
  /** What this app's server wrote into the app's own data folder last time (server.json): its pid and instance id. */
  previousServer(): { pid: number; instance: string } | null;
  /** A fresh random instance id (32 hex digits) for the next launch. */
  newInstance(): string;
  /** Ends what a dead server left recorded in children.json (reaper.ts). Never runs while a server is up. */
  reap(): Promise<void>;
  sleep(ms: number): Promise<void>;
  now(): number;
  log(chunk: string): void;
}

export interface BackendConfig {
  node: string;
  cli: string;
  /** Absolute bogen-job.exe, or null when there is none (development only). */
  jobHelper: string | null;
  /** This app's pid, which the helper watches. */
  appPid: number;
  port: number;
  env: NodeJS.ProcessEnv;
  cwd: string;
  readyTimeoutMs?: number;
  stopTimeoutMs?: number;
  maxRestarts?: number;
  restartWindowMs?: number;
  backoffMs?: number[];
}

const TAIL_LINES = 30;

/** The argv of one launch: under the job helper when there is one. Exported for tests. */
export function launchCommand(c: Pick<BackendConfig, 'node' | 'cli' | 'jobHelper' | 'appPid'>, port: number): { file: string; args: string[]; owned: 'job' | 'tree' } {
  const serve = [c.cli, 'serve', '--port', String(port)];
  if (c.jobHelper) return { file: c.jobHelper, args: ['--parent', String(c.appPid), '--', c.node, ...serve], owned: 'job' };
  return { file: c.node, args: serve, owned: 'tree' };
}

export class Backend {
  private child: ChildProcess | null = null;
  private state: BackendState;
  private tail: string[] = [];
  private restartTimes: number[] = [];
  private listeners = new Set<(s: BackendState) => void>();
  private stopping: Promise<void> | null = null;
  private generation = 0;
  private reaping: Promise<void> = Promise.resolve();

  constructor(private config: BackendConfig, private readonly deps: BackendDeps) {
    this.state = { phase: 'idle', port: config.port, restarts: 0 };
  }

  get current(): BackendState {
    return { ...this.state };
  }

  get url(): string {
    return `http://127.0.0.1:${this.state.port}`;
  }

  onChange(fn: (s: BackendState) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private set(next: Partial<BackendState>): void {
    this.state = { ...this.state, ...next };
    if (next.phase && next.phase !== 'failed') delete this.state.reason;
    for (const fn of this.listeners) fn(this.current);
  }

  tailText(): string {
    return this.tail.join('');
  }

  private remember(chunk: string): void {
    this.deps.log(chunk);
    for (const line of chunk.split(/(?<=\n)/)) this.tail.push(line);
    if (this.tail.length > TAIL_LINES) this.tail.splice(0, this.tail.length - TAIL_LINES);
  }

  setEnv(env: NodeJS.ProcessEnv): void {
    this.config = { ...this.config, env };
  }

  setPort(port: number): void {
    this.config = { ...this.config, port };
    this.set({ port });
  }

  async start(): Promise<BackendState> {
    if (this.state.phase === 'starting' || this.state.phase === 'ready') return this.current;
    if (this.stopping) await this.stopping;
    this.restartTimes = [];
    return this.launch(0);
  }

  retry(): Promise<BackendState> {
    if (this.state.phase === 'ready' || this.state.phase === 'starting') return Promise.resolve(this.current);
    this.set({ phase: 'idle', restarts: 0 });
    return this.start();
  }

  private async launch(restarts: number): Promise<BackendState> {
    const gen = ++this.generation;
    const port = this.config.port;
    this.tail = [];
    this.set({ phase: restarts ? 'restarting' : 'starting', port, restarts, pid: undefined, version: undefined });

    let answer = await this.deps.probe(port);
    const previous = this.deps.previousServer();
    if (answer.kind === 'bogen' && previous && answer.pid === previous.pid && answer.instance === previous.instance) {
      // This app's own server from an earlier launch: it answered with this app's secret, and with the pid and the
      // random instance id only this app gave it. With the job helper this cannot outlive the app; without it (a
      // development run) it can, and it is ended here as a tree.
      this.remember(`bogen-app: stopping this app's previous server, pid ${answer.pid}, instance ${previous.instance}\n`);
      await this.endPid(answer.pid, 'tree');
      answer = await this.deps.probe(port);
    }
    if (answer.kind === 'busy') {
      await this.deps.sleep(3000);
      answer = await this.deps.probe(port);
    }
    if (answer.kind === 'bogen') return this.fail({ code: 'port-bogen', port, version: answer.version, ...(answer.pid ? { pid: answer.pid } : {}) });
    if (answer.kind === 'other' || answer.kind === 'busy' || answer.kind === 'locked') return this.fail({ code: 'port-other', port });

    await this.reapNow();
    const instance = this.deps.newInstance();
    const cmd = launchCommand(this.config, port);
    let child: ChildProcess;
    try {
      child = this.deps.spawn(cmd.file, cmd.args, {
        cwd: this.config.cwd,
        env: { ...this.config.env, BOGEN_PORT: String(port), BOGEN_EXIT_WITH_STDIN: '1', BOGEN_INSTANCE_ID: instance, ...(this.config.jobHelper ? { BOGEN_JOB_HELPER: this.config.jobHelper } : {}) },
        // Attached and hidden: no console window, and no DETACHED_PROCESS (which is not a way out of the job anyway).
        detached: false,
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch (e) {
      return this.fail({ code: 'spawn', message: (e as Error).message });
    }
    this.child = child;
    if (cmd.owned === 'tree') this.remember('bogen-app: no bogen-job.exe in this build; the server\'s tree is ended by pid only (development)\n');
    const exited = new Promise<{ code: number | null; signal: string | null }>((resolve) => {
      child.once('exit', (code, signal) => resolve({ code, signal }));
      child.once('error', (e) => {
        this.remember(`bogen-app: ${e.message}\n`);
        resolve({ code: null, signal: null });
      });
    });
    child.stdout?.setEncoding('utf8').on('data', (d: string) => this.remember(d));
    child.stderr?.setEncoding('utf8').on('data', (d: string) => this.remember(d));
    child.stdin?.on('error', () => {});
    void exited.then((exit) => this.onExit(gen, child, cmd.owned, exit));

    const deadline = this.deps.now() + (this.config.readyTimeoutMs ?? 45_000);
    let done = false;
    void exited.then(() => {
      done = true;
    });
    while (!done && this.deps.now() < deadline && gen === this.generation) {
      const a = await this.deps.probe(port);
      // The instance id is the identity: under the helper the server is the helper's child, so its pid is not ours.
      if (a.kind === 'bogen' && a.instance === instance) {
        this.set({ phase: 'ready', pid: a.pid ?? child.pid, version: a.version, owned: cmd.owned });
        return this.current;
      }
      await this.deps.sleep(150);
    }
    if (gen !== this.generation) return this.current;
    if (done) return this.current;
    await this.endChild(child, cmd.owned, 0);
    return this.fail({ code: 'timeout', seconds: Math.round((this.config.readyTimeoutMs ?? 45_000) / 1000), tail: this.tailText() });
  }

  private onExit(gen: number, child: ChildProcess, owned: 'job' | 'tree', exit: { code: number | null; signal: string | null }): void {
    if (this.child === child) this.child = null;
    if (gen !== this.generation || this.state.phase === 'stopping' || this.state.phase === 'stopped') return;
    // With the job helper its exit closed the job, which ended the tree. Without it, what the server recorded.
    if (owned === 'tree') void this.reapNow();
    const wasReady = this.state.phase === 'ready' || this.state.phase === 'restarting';
    this.remember(`bogen-app: the server exited (${exit.signal ?? `code ${exit.code}`})\n`);
    if (!wasReady) {
      this.fail({ code: 'exited', exitCode: exit.code, signal: exit.signal, tail: this.tailText() });
      return;
    }
    const now = this.deps.now();
    const window = this.config.restartWindowMs ?? 120_000;
    this.restartTimes = this.restartTimes.filter((t) => now - t < window);
    const max = this.config.maxRestarts ?? 3;
    if (this.restartTimes.length >= max) {
      this.fail({ code: 'crash-loop', restarts: this.restartTimes.length, tail: this.tailText() });
      return;
    }
    this.restartTimes.push(now);
    const backoff = this.config.backoffMs ?? [1000, 3000, 10_000];
    const delay = backoff[Math.min(this.restartTimes.length - 1, backoff.length - 1)] ?? 1000;
    this.set({ phase: 'restarting', restarts: this.restartTimes.length });
    void this.deps.sleep(delay).then(() => {
      if (gen === this.generation && this.state.phase === 'restarting') void this.launch(this.restartTimes.length);
    });
  }

  private reapNow(): Promise<void> {
    this.reaping = this.reaping.then(() => this.deps.reap()).catch((e: Error) => this.remember(`bogen-app: reaper: ${e.message}\n`));
    return this.reaping;
  }

  private fail(reason: FailReason): BackendState {
    this.state = { ...this.state, phase: 'failed', reason };
    for (const fn of this.listeners) fn(this.current);
    return this.current;
  }

  /** Ends a pid: the helper (its job goes with it) or, for a tree without a job, taskkill /T /F. */
  private async endPid(pid: number, owned: 'job' | 'tree'): Promise<void> {
    if (owned === 'job') {
      try {
        this.deps.kill(pid);
      } catch {
        // Gone.
      }
    } else {
      await this.deps.killTree(pid);
    }
    const deadline = this.deps.now() + 5000;
    while (this.deps.now() < deadline && this.deps.alive(pid)) await this.deps.sleep(100);
  }

  /**
   * The polite stop first: stdin closes, and the server ends its runs and its browser and exits. Then, if it is still
   * there after `graceMs`, the hard one.
   */
  private async endChild(child: ChildProcess, owned: 'job' | 'tree', graceMs: number): Promise<void> {
    const pid = child.pid;
    if (!pid) return;
    child.stdin?.end();
    const deadline = this.deps.now() + graceMs;
    while (this.deps.now() < deadline && this.deps.alive(pid)) await this.deps.sleep(100);
    if (this.deps.alive(pid)) {
      if (graceMs) this.remember(`bogen-app: pid ${pid} did not stop in time, ending its ${owned === 'job' ? 'job' : 'process tree'}\n`);
      await this.endPid(pid, owned);
    } else if (owned === 'tree') {
      // The server is gone; whatever it may have left is in children.json, reaped below by the caller.
    }
  }

  /** Stops the server and everything it started. Safe to call more than once. */
  stop(): Promise<void> {
    if (this.stopping) return this.stopping;
    this.generation++;
    const child = this.child;
    const owned = this.state.owned ?? (this.config.jobHelper ? 'job' : 'tree');
    this.set({ phase: 'stopping' });
    this.stopping = (async () => {
      if (child?.pid) await this.endChild(child, owned, this.config.stopTimeoutMs ?? 8000);
      this.child = null;
      await this.reapNow();
      this.set({ phase: 'stopped', pid: undefined });
    })().finally(() => {
      this.stopping = null;
    });
    return this.stopping;
  }
}

/**
 * Asks `/api/status` on the loopback port with the app's secret, the way the CLI's own probe does. A 401 means a Bogen
 * (or anything) that wants another secret: not ours, `locked`.
 */
export async function probeBogen(port: number, key: string, timeoutMs = 2000, fetchImpl: typeof fetch = fetch): Promise<ProbeAnswer> {
  try {
    const res = await fetchImpl(`http://127.0.0.1:${port}/api/status`, { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(timeoutMs) });
    if (res.status === 401 || res.status === 403) {
      await res.body?.cancel().catch(() => {});
      return { kind: 'locked' };
    }
    if (!res.ok) return { kind: 'other' };
    const body = await res.json().catch(() => null) as { version?: unknown; pid?: unknown; instance?: unknown } | null;
    if (!body || typeof body.version !== 'string') return { kind: 'other' };
    return { kind: 'bogen', version: body.version, ...(typeof body.pid === 'number' ? { pid: body.pid } : {}), ...(typeof body.instance === 'string' ? { instance: body.instance } : {}) };
  } catch (e) {
    const name = (e as Error).name;
    if (name === 'TimeoutError' || name === 'AbortError') return { kind: 'busy' };
    const code = (e as { cause?: { code?: string } }).cause?.code;
    if (code === 'ECONNREFUSED' || code === 'EADDRNOTAVAIL') return { kind: 'none' };
    return { kind: 'other' };
  }
}

/** Human words for a failure, for the error screen. */
export function describeFailure(r: FailReason): { title: string; detail: string; choices: ('retry' | 'other-port' | 'logs' | 'quit')[] } {
  switch (r.code) {
    case 'port-other':
      return { title: `Port ${r.port} is used by another program`, detail: `Bogen listens on 127.0.0.1:${r.port}, and another program answers there (it may be a Bogen started with its own token, from a terminal or another Windows account). Bogen does not stop programs it did not start. Pick another port, or quit that program and try again.`, choices: ['other-port', 'retry', 'quit'] };
    case 'port-bogen':
      return { title: `Another Bogen already runs on port ${r.port}`, detail: `A Bogen server (version ${r.version}${r.pid ? `, pid ${r.pid}` : ''}) that this app did not start answers on 127.0.0.1:${r.port}, for example a \`bogen serve\` in a terminal. It keeps its designs in another folder. Stop it there, or let this app use another port.`, choices: ['other-port', 'retry', 'quit'] };
    case 'exited':
      return { title: 'The Bogen server stopped while starting', detail: r.tail.trim() || `It exited with ${r.signal ?? `code ${r.exitCode}`}.`, choices: ['retry', 'logs', 'quit'] };
    case 'timeout':
      return { title: `The Bogen server did not answer within ${r.seconds} s`, detail: r.tail.trim() || 'It wrote nothing. A very slow disk, or a virus scanner checking the app for the first time, can do this.', choices: ['retry', 'logs', 'quit'] };
    case 'spawn':
      return { title: 'The Bogen server could not be started', detail: `${r.message}. The app may be damaged, or blocked by security software; install it again.`, choices: ['retry', 'logs', 'quit'] };
    case 'crash-loop':
      return { title: 'The Bogen server keeps stopping', detail: `It stopped ${r.restarts} times in two minutes, so Bogen stopped restarting it.\n\n${r.tail.trim()}`, choices: ['retry', 'logs', 'quit'] };
  }
}
