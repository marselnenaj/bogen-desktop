// Shared authenticated loopback server probe for Bogen desktop apps (macOS and Windows).

export type ProbeAnswer =
  | { kind: 'bogen'; pid?: number; instance?: string; version: string }
  | { kind: 'locked' }
  | { kind: 'other' }
  | { kind: 'none' }
  | { kind: 'busy' };

/**
 * Asks `/api/status` on the loopback port with the app's secret, the way the CLI's own probe does. A 401/403 means a
 * Bogen (or anything) that wants another secret: not ours, `locked`.
 */
export async function probeBogen(port: number, key: string, timeoutMs = 2000, fetchImpl: typeof fetch = fetch): Promise<ProbeAnswer> {
  try {
    const res = await fetchImpl(`http://127.0.0.1:${port}/api/status`, {
      headers: { Authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (res.status === 401 || res.status === 403) {
      await res.body?.cancel().catch(() => {});
      return { kind: 'locked' };
    }
    if (!res.ok) return { kind: 'other' };
    const body = await res.json().catch(() => null) as { version?: unknown; pid?: unknown; instance?: unknown } | null;
    if (!body || typeof body.version !== 'string') return { kind: 'other' };
    return {
      kind: 'bogen',
      version: body.version,
      ...(typeof body.pid === 'number' ? { pid: body.pid } : {}),
      ...(typeof body.instance === 'string' ? { instance: body.instance } : {}),
    };
  } catch (e) {
    const name = (e as Error).name;
    if (name === 'TimeoutError' || name === 'AbortError') return { kind: 'busy' };
    const code = (e as { cause?: { code?: string } }).cause?.code;
    if (code === 'ECONNREFUSED' || code === 'EADDRNOTAVAIL') return { kind: 'none' };
    return { kind: 'other' };
  }
}
