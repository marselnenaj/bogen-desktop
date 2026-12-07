// The build-only cmd.exe line that reads the MSVC environment (scripts/lib.mjs vcvarsEnvCommand). The first native CI
// run failed because Node escaped the quoted vcvars64.bat path as \"…\", which cmd.exe does not read. The argv contract
// is checked on every OS; on Windows a stand-in vcvars64.bat in a folder with spaces and parentheses (like
// "C:\Program Files\Microsoft Visual Studio\18\Enterprise" or "Program Files (x86)") is really run through cmd.exe.

import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { vcvarsEnvCommand } from '../scripts/lib.mjs';

const CMD = 'C:\\Windows\\System32\\cmd.exe';
const VS18 = 'C:\\Program Files\\Microsoft Visual Studio\\18\\Enterprise\\VC\\Auxiliary\\Build\\vcvars64.bat';

describe('reading the MSVC environment (build only)', () => {
  it('passes one verbatim cmd.exe line: /s strips the outer quotes and keeps the quoted path whole', () => {
    expect(vcvarsEnvCommand(CMD, VS18)).toEqual({
      file: CMD,
      args: ['/d', '/s', '/c', `""${VS18}" >nul && set"`],
      options: { windowsVerbatimArguments: true, windowsHide: true },
    });
    // Node's own quoting would have produced the \" form the first CI run failed on; verbatim means none of it.
    expect(vcvarsEnvCommand(CMD, VS18).args.join(' ')).not.toContain('\\"');
    expect(vcvarsEnvCommand(CMD, 'C:\\Program Files (x86)\\Microsoft Visual Studio\\2022\\BuildTools\\VC\\Auxiliary\\Build\\vcvars64.bat').args[3]).toBe('""C:\\Program Files (x86)\\Microsoft Visual Studio\\2022\\BuildTools\\VC\\Auxiliary\\Build\\vcvars64.bat" >nul && set"');
  });

  it('refuses anything but an absolute vcvars64.bat without characters cmd.exe would interpret', () => {
    for (const bad of [
      'vcvars64.bat', 'Program Files\\vcvars64.bat', 'C:\\VS\\vcvars32.bat', 'C:\\VS\\vcvars64.bat.cmd',
      'C:\\V"S\\vcvars64.bat', 'C:\\%PATH%\\vcvars64.bat', 'C:\\a & calc\\vcvars64.bat', 'C:\\a|b\\vcvars64.bat',
      'C:\\a^b\\vcvars64.bat', 'C:\\a>b\\vcvars64.bat', 'C:\\a!b\\vcvars64.bat', 'C:\\a\nb\\vcvars64.bat',
    ]) expect(() => vcvarsEnvCommand(CMD, bad), bad).toThrow();
    expect(() => vcvarsEnvCommand('cmd.exe', VS18)).toThrow();
    expect(() => vcvarsEnvCommand('C:\\Windows\\System32\\powershell.exe', VS18)).toThrow();
  });

  it.runIf(process.platform === 'win32')('really runs a vcvars64.bat under a path with spaces and parentheses, and reads its environment', () => {
    const root = mkdtempSync(join(tmpdir(), 'bogen vcvars '));
    try {
      const dir = join(root, 'Program Files (x86)', 'Microsoft Visual Studio', '18', 'Enterprise', 'VC', 'Auxiliary', 'Build');
      mkdirSync(dir, { recursive: true });
      const bat = join(dir, 'vcvars64.bat');
      writeFileSync(bat, '@echo off\r\necho this line must be hidden by >nul\r\nset BOGEN_VCVARS_PROBE=from vcvars64\r\n');
      const cmd = vcvarsEnvCommand(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'cmd.exe'), bat);
      const out = execFileSync(cmd.file, cmd.args, { ...cmd.options, encoding: 'utf8' });
      expect(out).toMatch(/^BOGEN_VCVARS_PROBE=from vcvars64\r?$/m);
      expect(out).not.toContain('this line must be hidden');
    } finally {
      rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    }
  });
});
