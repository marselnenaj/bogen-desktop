// Shared IPC validation primitives for Bogen desktop shells (macOS and Windows).

import { isShellUrl } from './policy.ts';

export class IpcRefused extends Error {}

export function assertShellSender(senderUrl: string, isMainFrame: boolean): void {
  if (!isMainFrame || !isShellUrl(senderUrl)) throw new IpcRefused("Only Bogen's own pages may ask for this.");
}

export function plainObject(v: unknown): Record<string, unknown> {
  if (v === undefined || v === null) return {};
  if (typeof v !== 'object' || Array.isArray(v) || Object.getPrototypeOf(v) !== Object.prototype) throw new IpcRefused('The payload is not a plain object.');
  return v as Record<string, unknown>;
}

export function onlyKeys(o: Record<string, unknown>, keys: readonly string[]): void {
  const extra = Object.keys(o).filter((k) => !keys.includes(k));
  if (extra.length) throw new IpcRefused(`Unexpected field: ${extra.join(', ')}`);
}

export function optionalBool(p: Record<string, unknown>, key: string): boolean | undefined {
  if (p[key] === undefined) return undefined;
  if (typeof p[key] !== 'boolean') throw new IpcRefused(`${key} must be true or false.`);
  return p[key] as boolean;
}
