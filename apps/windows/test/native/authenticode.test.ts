// Windows-native contracts of the Authenticode reader (scripts/lib.mjs authenticodeOf; the app's update-core uses the
// same script). Runs only on Windows; elsewhere it is skipped and says so. Run from a PowerShell 7 step, like the CI
// job, so the inherited PSModulePath that broke the fourth CI run is really present.
//
//   unsigned:  the bogen-job.exe this run compiled (BOGEN_JOB_HELPER_UNDER_TEST)  -> NotSigned
//   signed:    the official node.exe running this test (signed by its publisher) -> Valid, with a thumbprint
//   missing:   a path that does not exist                                          -> an error, not a status
//   literal:   a copy of the helper under a folder with spaces and [brackets]      -> NotSigned (no wildcard)

import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { authenticodeOf } from '../../scripts/lib.mjs';
import { authenticodeArgs, parseAuthenticode, windowsPowerShellEnv } from '../../src/main/update-core.ts';
import { powershellPath } from '../../src/main/reaper.ts';

const WINDOWS = process.platform === 'win32';
const helper = process.env.BOGEN_JOB_HELPER_UNDER_TEST ?? '';
const scratch = WINDOWS ? mkdtempSync(join(tmpdir(), 'bogen sig ')) : '';
afterAll(() => {
  if (scratch) rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

describe.runIf(WINDOWS)('Authenticode through Windows PowerShell 5.1 (native)', () => {
  it('reports the run\'s PowerShell context, for the log', () => {
    // Not an assertion about the runner, only what it was: a pwsh step passes PS7's module path on.
    process.stdout.write(`PSModulePath inherited: ${process.env.PSModulePath ?? '(none)'}\n`);
    expect(true).toBe(true);
  });

  it.runIf(Boolean(helper))('says NotSigned for the unsigned helper this run built', () => {
    expect(authenticodeOf(helper).status).toBe('NotSigned');
  });

  it('says Valid, with the signer\'s thumbprint, for the official node.exe', () => {
    const v = authenticodeOf(process.execPath);
    expect(v.status).toBe('Valid');
    expect(v.thumbprint).toMatch(/^[0-9A-F]{40}$/);
  });

  it('fails, rather than reporting a status, for a missing file', () => {
    expect(() => authenticodeOf(join(scratch, 'no such file.exe'))).toThrow(/no such file/);
  });

  it.runIf(Boolean(helper))('reads a path with spaces and brackets literally', () => {
    const dir = join(scratch, '[x] Program Files (x86) a b');
    mkdirSync(dir, { recursive: true });
    const copy = join(dir, 'bogen-job [copy].exe');
    copyFileSync(helper, copy);
    expect(authenticodeOf(copy).status).toBe('NotSigned');
  });

  it('works with a PowerShell 7 module path in the environment, as the app does', () => {
    const env = { ...process.env, PSModulePath: 'C:\\Program Files\\PowerShell\\7\\Modules;C:\\Users\\x\\Documents\\PowerShell\\Modules' };
    expect(authenticodeOf(process.execPath, env).status).toBe('Valid');
    // The app's own call (update-core + updater's environment), parsed the app's way.
    const out = execFileSync(powershellPath(), authenticodeArgs(), { encoding: 'utf8', windowsHide: true, env: windowsPowerShellEnv(env, { BOGEN_VERIFY_PATH: process.execPath }) });
    expect(parseAuthenticode(out).status).toBe('Valid');
  });
});

describe.skipIf(WINDOWS)('Authenticode (not on Windows here)', () => {
  it.skip('runs only on Windows; see .github/workflows/windows-diagnose.yml and windows.yml', () => {});
});
