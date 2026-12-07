export type SignConfig =
  | { ok: false; reason: string }
  | { ok: true; mode: 'certificate' | 'azure'; timestamp: string; signtoolArgs?: string[]; certificateFile?: string; certificatePassword?: string };
export function signConfig(env?: NodeJS.ProcessEnv): SignConfig;
export function windowsSignOptions(config: SignConfig): { hashes: string[]; timestampServer: string; description: string; certificateFile?: string; certificatePassword?: string; signWithParams?: string[] };
export function redactArgs(args: string[]): string[];
