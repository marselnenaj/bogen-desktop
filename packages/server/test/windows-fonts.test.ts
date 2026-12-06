// On Windows the font list comes from .NET through Windows PowerShell 5.1 (fonts.ts), not from fontconfig. This runs on
// the Windows runner, where Arial and Segoe UI are always installed; elsewhere it is skipped.
import { describe, expect, it } from 'vitest';
import { localFonts } from '../src/fonts.ts';

describe.runIf(process.platform === 'win32')('the font list on Windows', () => {
  it('names the installed families, Arial and Segoe UI among them', async () => {
    const fonts = await localFonts();
    expect(fonts.length).toBeGreaterThan(20);
    expect(fonts).toContain('Arial');
    expect(fonts).toContain('Segoe UI');
    expect(fonts.every((f) => f === f.trim() && f.length > 0)).toBe(true);
  }, 60_000);
});
