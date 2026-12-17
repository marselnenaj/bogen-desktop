// Shared per-user server secret for desktop apps (macOS and Windows): uses `bogen serve`'s token mode (BOGEN_TOKEN),
// so nothing reaches designs, agents, or the MCP endpoint over loopback without it. Loopback on macOS and Windows is
// open to every local user account because /proc/net/tcp UID isolation exists only on Linux.
//
// - 32 random bytes, hex (64 hex chars), stored with 0600 permissions inside the user's own app-support directory and
//   kept across launches so long-running terminal `bogen mcp` clients stay connected. Settings › Reset access rotates it.
// - Passed to the server via BOGEN_TOKEN in its environment (never argv), set as an HttpOnly; SameSite=Strict cookie for
//   the editor window (never in a URL), and read by the app's bundled CLI launcher when connecting via `bogen mcp`.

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
