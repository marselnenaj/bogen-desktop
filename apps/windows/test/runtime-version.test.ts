// How fetch-runtime.mjs and verify-app.mjs read the headless shell's version (scripts/lib.mjs). The second native CI
// run found chrome-headless-shell.exe without a ProductVersion resource (""), so the binary's own --version answer is
// read first. These are the parser's contracts; that the real binary answers is proven by the native CI step itself.

import { describe, expect, it } from 'vitest';
import { parseChromeVersion } from '../scripts/lib.mjs';
import runtime from '../runtime.json' with { type: 'json' };

describe('reading the headless shell version', () => {
  it('finds the four-part version in what Chromium binaries print', () => {
    expect(parseChromeVersion('Google Chrome for Testing 156.0.8078.80 \r\n')).toBe('156.0.8078.80');
    expect(parseChromeVersion('HeadlessChrome 156.0.8078.80')).toBe('156.0.8078.80');
    expect(parseChromeVersion('\n[1106/120000.123:INFO:x.cc(1)] noise\nChromium 156.0.8078.80 ')).toBe('156.0.8078.80');
    expect(parseChromeVersion(`${runtime.headlessShell.version} ${runtime.headlessShell.version}`)).toBe(runtime.headlessShell.version);
  });

  it('never accepts an empty, partial or longer number as the version', () => {
    for (const bad of ['', '   ', null, undefined, 'Google Chrome for Testing', '156.0.8078', '1156.0.8078.80x', '156.0.8078.80.1', 'v156', '156.0.8078.']) {
      expect(parseChromeVersion(bad), String(bad)).toBeNull();
    }
    // A different, longer number is read whole, so it can never pass as the pinned version.
    expect(parseChromeVersion('build 1156.0.8078.80')).toBe('1156.0.8078.80');
    expect(parseChromeVersion('build 1156.0.8078.80')).not.toBe(runtime.headlessShell.version);
  });
});
