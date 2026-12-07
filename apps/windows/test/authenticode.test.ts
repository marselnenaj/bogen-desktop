// Reading Authenticode verdicts through Windows PowerShell 5.1, the parts that hold on any OS. The fourth native CI
// run read an empty status (Bogen.exe "is not signed ()"); these contracts make an empty, unknown or failed reading
// an error in the build scripts and a refusal in the app, never a pass. test/native/authenticode.test.ts runs the
// real cmdlet on Windows.

import { describe, expect, it } from 'vitest';
import { AUTHENTICODE_SCRIPT as SCRIPT_LIB, authenticodeArgs as argsLib, parseAuthenticodeStrict, SIGNATURE_STATUSES, windowsPowerShellEnv as envLib } from '../scripts/lib.mjs';
import { AUTHENTICODE_SCRIPT, authenticodeArgs, parseAuthenticode, sameSigner, SIGNATURE_STATUSES as STATUSES_APP, windowsPowerShellEnv } from '../src/main/update-core.ts';

const THUMB = 'AB'.repeat(20);

describe('the Authenticode reader', () => {
  it('is the same script in the build scripts and in the app, and stops on errors', () => {
    expect(SCRIPT_LIB).toBe(AUTHENTICODE_SCRIPT);
    expect(argsLib()).toEqual(authenticodeArgs());
    expect([...STATUSES_APP]).toEqual(SIGNATURE_STATUSES);
    expect(AUTHENTICODE_SCRIPT.startsWith("$ErrorActionPreference = 'Stop'")).toBe(true);
    expect(AUTHENTICODE_SCRIPT).toContain('Import-Module Microsoft.PowerShell.Security');
    expect(AUTHENTICODE_SCRIPT).toContain("Test-Path -LiteralPath $p -PathType Leaf");
    expect(AUTHENTICODE_SCRIPT).toContain('[System.Management.Automation.WildcardPattern]::Escape($p)');
    // The path is only ever read from the environment, never written into the script.
    expect(AUTHENTICODE_SCRIPT.match(/BOGEN_VERIFY_PATH/g)).toHaveLength(1);
  });

  it('starts Windows PowerShell without PowerShell 7\'s module path, and with everything else', () => {
    const env = { Path: 'C:\\Windows', PSModulePath: 'C:\\Program Files\\PowerShell\\7\\Modules', psmodulepath: 'x', ANTHROPIC_API_KEY: 'kept' };
    for (const f of [envLib, windowsPowerShellEnv]) {
      const out = f(env, { BOGEN_VERIFY_PATH: 'C:\\a b\\x.exe' });
      expect(out).toEqual({ Path: 'C:\\Windows', ANTHROPIC_API_KEY: 'kept', BOGEN_VERIFY_PATH: 'C:\\a b\\x.exe' });
    }
  });

  it('accepts only known statuses in the build scripts: empty or failed readings are errors', () => {
    expect(parseAuthenticodeStrict('{"status":"NotSigned","thumbprint":"","subject":"","message":"The file is not digitally signed."}\r\n')).toEqual({ status: 'NotSigned', thumbprint: null, subject: null, message: 'The file is not digitally signed.' });
    expect(parseAuthenticodeStrict(`{"status":"Valid","thumbprint":"${THUMB.toLowerCase()}","subject":"CN=OpenJS Foundation"}`)).toMatchObject({ status: 'Valid', thumbprint: THUMB });
    for (const bad of ['', '   ', 'null', '{}', '{"status":""}', '{"status":null}', '{"status":"Bogus"}', 'WARNING: something', '{"status":"Valid","thumbprint":""}']) {
      expect(() => parseAuthenticodeStrict(bad), bad).toThrow();
    }
  });

  it('turns anything unreadable into Unknown in the app, which never passes the signer check', () => {
    const running = parseAuthenticode(`{"status":"Valid","thumbprint":"${THUMB}","subject":"CN=Bogen"}`);
    for (const bad of ['', '{"status":""}', '{"status":"Bogus"}', 'garbage']) {
      const reading = parseAuthenticode(bad);
      expect(reading.status).toBe('Unknown');
      expect(sameSigner(reading, running).ok).toBe(false);
    }
  });
});
