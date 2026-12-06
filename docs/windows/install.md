# Install, update, uninstall and troubleshoot Bogen for Windows

Download Bogen for Windows from [bogen.dev/windows](https://bogen.dev/windows) or the [GitHub release](https://github.com/marselnenaj/bogen/releases/latest). The setup program is not Authenticode signed yet: check it against `SHA256SUMS.txt` before you run it.

## Before you install

- Windows 10 22H2 or Windows 11, on an x64 PC.
- For agents (optional): [Claude Code](https://claude.com/claude-code) from its Windows installer, and/or Codex (`npm install -g @openai/codex`). Run each once in a terminal to sign in with your own account. Bogen never asks for an API key.
- Optional: `ffmpeg.exe` on your PATH, for GIF replays, AVIF with transparency and voice notes.

## Install

1. Check the download first. In PowerShell, run `Get-FileHash .\Bogen-Setup-<version>-x64.exe` and compare the hash with `SHA256SUMS.txt` from the same build. Do not run the file if the hashes differ.
2. Run the setup program. It installs for your account only, into `%LOCALAPPDATA%\Programs\Bogen`, and does not ask for administrator rights.
3. The build is not signed yet, so Windows SmartScreen says it "protected your PC". Choose **More info › Run anyway** only for a file you checked in step 1. Signed builds will not need this.
4. Bogen starts when setup finishes. Afterwards it is in the Start menu as **Bogen**, and `.bogen` files open in it.

The **portable zip** contains the same app. Unzip it anywhere and run `Bogen.exe`. It registers no shortcut, uninstall entry or file association, and keeps its data in the same `%LOCALAPPDATA%\Bogen` folder.

## First start

The welcome page checks whether `claude`, `codex` and `ffmpeg` can be found, and says how to install whichever is missing. It also explains what closing the window does. Choose **Open Bogen** to reach Home.

To let an agent in a terminal draw in Bogen, open **File › Settings › Agents › Connect Claude Code** (or **Codex**). This adds Bogen's MCP server to that tool's own settings. The entry names Bogen's own launcher and contains no key.

## Closing and exiting

- Closing the window (× or Alt+F4) keeps Bogen running in the notification area, next to the clock. Agents in a terminal keep their server. The first time this happens, a notice says so.
- **File › Exit**, or **Exit Bogen** in the tray icon's menu, quits Bogen. Quitting stops the server, the export browser and any agent run.
- **Settings › General** turns off "Closing the window keeps Bogen running", or hides the tray icon. Without the tray icon, closing the window quits Bogen.

## Where your files are

| Folder | What |
| --- | --- |
| `%LOCALAPPDATA%\Programs\Bogen` | The app. Replaced by updates, removed by uninstalling. |
| `%LOCALAPPDATA%\Bogen\data` | Your designs, assets, history and pairings. Kept on uninstall. |
| `%LOCALAPPDATA%\Bogen\Logs` | `backend.log` and `app.log`. **Help › Show Logs in Explorer** opens them. |
| `%LOCALAPPDATA%\Bogen\session.key` | The app's access key. Readable only by your account, SYSTEM and Administrators. |

## Updates

The current build does not update itself: **Help › Check for Updates** opens bogen.dev/windows. Run the newer setup program over the installed app; your designs and settings stay. Signed builds will check a public update feed once a day and show what is available. They install only after you click, and only an installer that carries a valid signature from the same certificate as the running app. See [distribution.md](distribution.md#updates).

Installing a new version while Bogen runs closes Bogen first, then replaces it. If an update fails, reinstall the previous version's setup program; `%LOCALAPPDATA%\Bogen` is not touched either way.

## Uninstall

Open **Settings › Apps › Installed apps › Bogen › Uninstall**, or run the uninstaller from the Start menu entry's file location. This removes the app, its shortcut and its file association. Your designs and settings in `%LOCALAPPDATA%\Bogen` stay. Delete that folder yourself if you want them gone, but export or back up your designs first.

## Troubleshooting

| What you see | What to do |
| --- | --- |
| "Port 29990 is used by another program" | Another program, or a `bogen serve` started with its own token, owns the port. Bogen does not stop programs it did not start. Pick another port on that screen. |
| "Another Bogen already runs on port …" | A `bogen serve` from a terminal is running. Stop it there, or choose another port. |
| An agent is "not found" | Open a new terminal and run `claude --version` or `codex --version`. If that works, choose Try Again or restart Bogen: it reads PATH from the registry each time it starts its server. |
| "a batch launcher Bogen does not run" | That `claude.cmd` or `codex.cmd` is not an npm launcher. Bogen never runs commands through `cmd.exe`, because your prompt would be read as commands. Install the CLI with its official installer or npm. |
| "The command line … would be … characters" | Windows limits a command line to 32,767 characters. The request, with its brand and instructions, was longer. Shorten it. Nothing was cut off silently. |
| Agents in a terminal say "A valid token is required" | Settings › Server › Reset Access made a new key. Restart the agent so the launcher reads the new key. |
| The server keeps stopping | Help › Show Logs in Explorer: `backend.log` says why. Security software that blocks `bogen-job.exe` or `node.exe` inside `%LOCALAPPDATA%\Programs\Bogen` can cause this. |
| SmartScreen blocks the setup | Expected while builds are not signed. Check the hash, then choose More info › Run anyway. |
