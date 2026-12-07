// The window menu of Bogen for Windows, as data. main.ts turns it into an Electron Menu; tests check it without Electron.
//
// Windows conventions: File › Exit, Help › About, Ctrl accelerators, F11 for full screen, Alt opens the menu bar.
// The editor handles Ctrl+Z, Ctrl+Shift+Z, Ctrl+Y, Ctrl+A and the zoom keys itself (Yjs undo per person, canvas
// selection, canvas zoom). A menu item that registered those accelerators would swallow the keystroke before the page
// saw it, so those items show their shortcut but do not register it (`registerAccelerator: false`, an Electron option
// for Windows and Linux), and a click sends the same keystroke to the page. Cut, copy and paste use the system roles:
// the editor listens for the DOM clipboard events they fire.

export type Command =
  | 'about' | 'settings' | 'check-updates' | 'new-design' | 'open' | 'save-copy' | 'home' | 'close-window' | 'exit'
  | 'undo' | 'redo' | 'select-all' | 'zoom-in' | 'zoom-out' | 'zoom-reset' | 'reload-editor'
  | 'show-logs' | 'show-data' | 'help' | 'acknowledgements';

export interface Item {
  label?: string;
  role?: string;
  command?: Command;
  accelerator?: string;
  /** False: show the shortcut, leave the keystroke to the page. */
  registerAccelerator?: boolean;
  /** Keystroke a click sends to the page, for items that do not register their accelerator. */
  sendKey?: { key: string; modifiers: ('control' | 'shift' | 'alt')[] };
  submenu?: Item[];
  separator?: true;
  /** Only in development builds. */
  devOnly?: true;
}

const SEP: Item = { separator: true };

export function menuTemplate(appName = 'Bogen'): Item[] {
  return [
    {
      label: '&File',
      submenu: [
        { label: '&New Design', command: 'new-design', accelerator: 'Ctrl+N' },
        { label: '&Open…', command: 'open', accelerator: 'Ctrl+O' },
        SEP,
        { label: 'Save a &Copy…', command: 'save-copy', accelerator: 'Ctrl+Shift+S' },
        SEP,
        { label: '&All Designs', command: 'home' },
        SEP,
        { label: '&Settings…', command: 'settings', accelerator: 'Ctrl+,' },
        SEP,
        // Closing keeps Bogen in the notification area when Settings say so; Exit always quits.
        { label: 'C&lose Window', command: 'close-window' },
        { label: 'E&xit', command: 'exit' },
      ],
    },
    {
      label: '&Edit',
      submenu: [
        { label: '&Undo', command: 'undo', accelerator: 'Ctrl+Z', registerAccelerator: false, sendKey: { key: 'z', modifiers: ['control'] } },
        { label: '&Redo', command: 'redo', accelerator: 'Ctrl+Shift+Z', registerAccelerator: false, sendKey: { key: 'z', modifiers: ['control', 'shift'] } },
        SEP,
        { role: 'cut', label: 'Cu&t' },
        { role: 'copy', label: '&Copy' },
        { role: 'paste', label: '&Paste' },
        { role: 'pasteAndMatchStyle', label: 'Paste and Match St&yle' },
        { role: 'delete', label: '&Delete' },
        { label: 'Select &All', command: 'select-all', accelerator: 'Ctrl+A', registerAccelerator: false, sendKey: { key: 'a', modifiers: ['control'] } },
      ],
    },
    {
      label: '&View',
      submenu: [
        { label: 'Zoom &In', command: 'zoom-in', accelerator: 'Ctrl+=', registerAccelerator: false, sendKey: { key: '=', modifiers: ['control'] } },
        { label: 'Zoom &Out', command: 'zoom-out', accelerator: 'Ctrl+-', registerAccelerator: false, sendKey: { key: '-', modifiers: ['control'] } },
        { label: '&Actual Size', command: 'zoom-reset', accelerator: 'Ctrl+0', registerAccelerator: false, sendKey: { key: '0', modifiers: ['control'] } },
        SEP,
        { role: 'togglefullscreen', label: '&Full Screen', accelerator: 'F11' },
        SEP,
        // No shortcut: Ctrl+R and F5 belong to the editor.
        { label: '&Reload Editor', command: 'reload-editor' },
        { role: 'toggleDevTools', devOnly: true },
      ],
    },
    {
      label: '&Help',
      submenu: [
        { label: `${appName} &Help`, command: 'help', accelerator: 'F1' },
        { label: 'Check for &Updates…', command: 'check-updates' },
        SEP,
        { label: 'Show &Data Folder in Explorer', command: 'show-data' },
        { label: 'Show &Logs in Explorer', command: 'show-logs' },
        SEP,
        { label: 'A&cknowledgements', command: 'acknowledgements' },
        { label: `&About ${appName}`, command: 'about' },
      ],
    },
  ];
}

/** Every accelerator that is registered with the system, for a check against the editor's own bindings. */
export function registeredAccelerators(items: Item[]): string[] {
  const out: string[] = [];
  const walk = (list: Item[]) => {
    for (const item of list) {
      if (item.accelerator && item.registerAccelerator !== false) out.push(item.accelerator);
      if (item.submenu) walk(item.submenu);
    }
  };
  walk(items);
  return out;
}
