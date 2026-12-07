// Types for the parts of lib.mjs that tests import.
export function vcvarsEnvCommand(cmdExe: string, vcvars: string): { file: string; args: string[]; options: { windowsVerbatimArguments: true; windowsHide: true } };
export function parseChromeVersion(text: unknown): string | null;
export function headlessShellVersion(exe: string): { version: string; source: '--version' | 'version resource' };
export const SIGNATURE_STATUSES: string[];
export const AUTHENTICODE_SCRIPT: string;
export function authenticodeArgs(): string[];
export function windowsPowerShellEnv(env: NodeJS.ProcessEnv, extra?: Record<string, string>): NodeJS.ProcessEnv;
export function parseAuthenticodeStrict(stdout: unknown): { status: string; thumbprint: string | null; subject: string | null; message: string };
export function authenticodeOf(file: string, env?: NodeJS.ProcessEnv): { status: string; thumbprint: string | null; subject: string | null; message: string };
export function peInfo(bytes: Buffer): { machine: string; pe32plus: boolean; subsystem: string; aslr: boolean; nx: boolean; cfg: boolean } | null;
export function shipsOnWindows(name: string, arch: string): boolean;
