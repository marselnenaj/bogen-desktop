import { chmodSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { assertShellSender, IpcRefused, onlyKeys, optionalBool, plainObject } from '../src/ipc-utils.ts';
import { decideNavigation, decidePermission, decideWindowOpen, SHELL_CSP } from '../src/policy.ts';
import { probeBogen } from '../src/probe.ts';
import { authHeader, editorCookie, loadOrCreateKey, rotateKey, validKey } from '../src/session-key.ts';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('shared desktop session key', () => {
  it('writes a 0600 64-hex key atomically in a 0700 directory and rotates it on request', () => {
    const root = mkdtempSync(join(tmpdir(), 'bogen-shared-key-'));
    dirs.push(root);
    const keyPath = join(root, 'support', 'session.key');
    const first = loadOrCreateKey(keyPath);
    expect(validKey(first)).toBe(true);
    expect(loadOrCreateKey(keyPath)).toBe(first);
    if (process.platform !== 'win32') {
      expect(statSync(join(root, 'support')).mode & 0o777).toBe(0o700);
      expect(statSync(keyPath).mode & 0o777).toBe(0o600);
    }
    const next = rotateKey(keyPath);
    expect(validKey(next)).toBe(true);
    expect(next).not.toBe(first);
    expect(loadOrCreateKey(keyPath)).toBe(next);
    if (process.platform !== 'win32') {
      chmodSync(keyPath, 0o600);
      expect(statSync(keyPath).mode & 0o777).toBe(0o600);
    }
  });

  it('builds HttpOnly SameSite=Strict editor cookies and Bearer headers without leaking the key in URLs', () => {
    const key = 'a1'.repeat(32);
    const cookie = editorCookie(29990, key);
    expect(cookie).toEqual({
      url: 'http://127.0.0.1:29990/',
      name: 'bogen_token',
      value: key,
      httpOnly: true,
      secure: false,
      sameSite: 'strict',
      path: '/',
    });
    expect(cookie.url).not.toContain(key);
    expect(authHeader(key)).toEqual({ Authorization: `Bearer ${key}` });
    expect(() => editorCookie(29990, 'not-hex')).toThrow();
  });
});

describe('shared desktop loopback probe', () => {
  it('sends Bearer auth, reports locked on 401/403, and parses valid status responses', async () => {
    const key = 'b2'.repeat(32);
    const seen: Record<string, string>[] = [];
    const locked = await probeBogen(29990, key, 1000, async (_url, init) => {
      seen.push((init?.headers ?? {}) as Record<string, string>);
      return new Response('unauthorized', { status: 401 });
    });
    expect(locked).toEqual({ kind: 'locked' });
    expect(seen[0]).toEqual({ Authorization: `Bearer ${key}` });

    const ok = await probeBogen(29990, key, 1000, async () =>
      new Response(JSON.stringify({ version: '0.5.0', pid: 1234, instance: 'c'.repeat(32) }), { status: 200 }),
    );
    expect(ok).toEqual({ kind: 'bogen', version: '0.5.0', pid: 1234, instance: 'c'.repeat(32) });
  });
});

describe('shared desktop policy and IPC primitives', () => {
  it('keeps navigation, permissions, CSP and IPC sender checks fail-closed', () => {
    expect(decideNavigation('http://127.0.0.1:29990/', 29990)).toEqual({ action: 'allow' });
    expect(decideWindowOpen('file:///etc/passwd', 29990)).toEqual({ action: 'deny' });
    expect(decidePermission('media', 'http://127.0.0.1:29990/', 29990)).toBe(false);
    expect(decidePermission('media', 'http://127.0.0.1:29990/', 29990, ['audio'])).toBe(true);
    expect(decidePermission('media', 'http://127.0.0.1:29990/', 29990, ['video'])).toBe(false);
    expect(SHELL_CSP).not.toContain('unsafe');

    expect(() => assertShellSender('http://127.0.0.1:29990/', true)).toThrow(IpcRefused);
    expect(() => assertShellSender('bogen-shell://app/index.html', false)).toThrow(IpcRefused);
    expect(() => assertShellSender('bogen-shell://app/index.html', true)).not.toThrow();
    expect(plainObject(undefined)).toEqual({});
    expect(() => onlyKeys({ a: 1, b: 2 }, ['a'])).toThrow(IpcRefused);
    expect(optionalBool({ ok: true }, 'ok')).toBe(true);
    expect(() => optionalBool({ ok: 'yes' }, 'ok')).toThrow(IpcRefused);
  });
});
