// The app's server secret: the existing token mode of `bogen serve` (BOGEN_TOKEN), so that nothing reaches designs,
// agents or the MCP endpoint over loopback without it. Loopback on Windows is open to every account on the PC, and
// the server's socket-owner check (local-user.ts) only works through /proc on Linux, so a token is what keeps other
// local accounts out.
//
// - 32 random bytes, hex, in %LOCALAPPDATA%\Bogen\session.key, created once and kept across launches, so a terminal
//   agent's long-running `bogen mcp` keeps working after the app restarts. Settings › Reset access makes a new one.
// - Read by: the app (handed to the server in its environment, never on a command line; set as an HttpOnly,
//   SameSite=Strict session cookie for the editor window, never in a URL) and the app's launcher bin\bogen.cjs, which
//   passes it to `bogen mcp` in the environment. MCP client configs name only the launcher: no secret in them.
// - Protected by where it is: the person's profile, readable by that account, SYSTEM and Administrators only.

import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

const KEY = /^[0-9a-f]{64}$/;

export function validKey(v: unknown): v is string {
  return typeof v === 'string' && KEY.test(v);
}

export interface KeyFs {
  read(path: string): string;
  write(path: string, text: string): void;
}

const realFs: KeyFs = {
  read: (p) => readFileSync(p, 'utf8'),
  write: (p, text) => {
    mkdirSync(dirname(p), { recursive: true, mode: 0o700 });
    const tmp = `${p}.${randomBytes(4).toString('hex')}.tmp`;
    // wx: never follows or overwrites something that appeared at the temp name.
    writeFileSync(tmp, text, { mode: 0o600, flag: 'wx' });
    renameSync(tmp, p);
  },
};

/** The key on disk, or a new one written there. A damaged file is replaced. */
export function loadOrCreateKey(path: string, fs: KeyFs = realFs, make: () => string = () => randomBytes(32).toString('hex')): string {
  try {
    const text = fs.read(path).trim();
    if (validKey(text)) return text;
  } catch {
    // First launch.
  }
  return rotateKey(path, fs, make);
}

/** A new key, replacing the old one: every client that had the old one must read it again. */
export function rotateKey(path: string, fs: KeyFs = realFs, make: () => string = () => randomBytes(32).toString('hex')): string {
  const key = make();
  if (!validKey(key)) throw new Error('A session key must be 64 hex digits.');
  fs.write(path, `${key}\n`);
  return key;
}

/** What the editor window gets: an HttpOnly, SameSite=Strict session cookie for exactly the server's origin. */
export function editorCookie(port: number, key: string): { url: string; name: string; value: string; httpOnly: true; secure: false; sameSite: 'strict'; path: '/' } {
  if (!validKey(key)) throw new Error('Not a session key.');
  // The server's own name for it (packages/server/src/http/security.ts COOKIE).
  return { url: `http://127.0.0.1:${port}/`, name: 'bogen_token', value: key, httpOnly: true, secure: false, sameSite: 'strict', path: '/' };
}

/** Authorization header for the app's own requests to its server. */
export function authHeader(key: string): Record<string, string> {
  return { Authorization: `Bearer ${key}` };
}
