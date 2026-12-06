// What Bogen.exe was started with: by Explorer for a .bogen file ("%1"), by the Start menu, by a Jump List task, by
// `bogen mcp` (--background), by the installer after an update (--updated), or by verification (--quit to a running
// instance). Pure: tests feed it argv as Windows passes it.

import { win32 } from 'node:path';

export interface LaunchArgs {
  /** Start in the notification area without showing the window (bogen mcp started the app for an agent). */
  background: boolean;
  /** Ask the running instance to quit the normal way (stops the server and its tree first). */
  quit: boolean;
  newDesign: boolean;
  /** Absolute paths of .bogen files to open. */
  files: string[];
}

/** argv as Electron gives it: the executable first; Chromium switches may sit anywhere. */
export function parseLaunchArgs(argv: readonly string[]): LaunchArgs {
  const out: LaunchArgs = { background: false, quit: false, newDesign: false, files: [] };
  for (const arg of argv.slice(1)) {
    if (arg === '--background') out.background = true;
    else if (arg === '--quit') out.quit = true;
    else if (arg === '--new-design') out.newDesign = true;
    else if (!arg.startsWith('-') && win32.isAbsolute(arg) && /\.bogen$/i.test(arg) && arg.length <= 32767) out.files.push(win32.normalize(arg));
  }
  return out;
}
