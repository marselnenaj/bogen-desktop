# Bogen for Windows

Bogen for Windows is the design canvas as a Windows desktop app. It uses the same editor, server and `.bogen` documents as Bogen on Omarchy and macOS, and your own coding agents draw with you.

**Status: public, not Authenticode signed yet.** Download the setup program from [bogen.dev/windows](https://bogen.dev/windows) or the [GitHub release](https://github.com/marselnenaj/bogen/releases/latest). Every build runs the [Windows validation](../../.github/workflows/windows.yml) on a GitHub-hosted runner: the Windows tests, the packaged app (authenticated render and MCP, process cleanup) and the per-user install, update and uninstall with your designs kept. Signing through the SignPath Foundation and a Microsoft Store package are in progress ([distribution](distribution.md)). The [hardware checks](#what-needs-a-real-windows-pc) below have not been done on a real PC.

| | |
| --- | --- |
| Windows | Windows 10 22H2 (build 19045) or Windows 11, x64. Windows on Arm is not offered: Chrome for Testing has no Arm headless shell yet. |
| Install | Per-user setup program; no administrator rights. A portable zip is also built. |
| Agents | Your own Claude Code, Codex or OpenCode, installed and signed in. Optional. Grok, Hermes and Oh My Pi connect as external MCP clients. |
| Optional | `ffmpeg.exe` on PATH, for GIF replays, AVIF with transparency and voice notes. |
| Network | None needed for local design. Agents use their own providers; device sync is opt-in over Tailscale. |
| Price | Free and open source under GPL-3.0-or-later. No account, no activation. |

## Documents

- [Install, update, uninstall and troubleshooting](install.md): for people using the app.
- [Building and verifying](building.md): exact commands, the native CI, runtime pins, the lockfile audit.
- [Architecture and security](architecture.md): processes and the Job Object, the access key, the window policy, paths.
- [Signing, updates and distribution](distribution.md): what Authenticode signing needs, how updates are verified.
- [Themes on Windows](themes.md): what Bogen for Windows makes and what it does not.

## What needs a real Windows PC

The CI runner checks the following natively, without a person: structure, fuses, runtime versions, the access key, render, MCP, Job Object containment, install, update over a running app, and uninstall with data kept. A person must still check on real hardware (record the date, Windows build and results in an issue):

1. **SmartScreen and Defender** with the unsigned public setup: the warning wording, "More info › Run anyway", and no quarantine of `bogen-job.exe`, `node.exe` or the headless shell.
2. **Display scaling:** 100 %, 125 %, 150 % and 200 %, and two monitors with different scales. Drag the window between them, restart, and check that it comes back where it was. The tray icon must be sharp at each scale.
3. **Narrow window:** the window at its minimum size (640 × 420) on a 1366 × 768 laptop at 150 %. The editor should reflow, with no clipped dialogs.
4. **Light, dark and high contrast:** the window, the app pages and the tray icon on a light and on a dark taskbar.
5. **Keyboard:** Alt opens the menu; Ctrl+N, Ctrl+O, Ctrl+Shift+S, Ctrl+, , F1, F11; Ctrl+Z, Ctrl+Shift+Z and Ctrl+A reach the editor, not the menu. Narrator reads the app pages and menus.
6. **Close vs exit:** closing the window hides Bogen to the tray, once with a notice; Exit quits; turning off "Closing the window keeps Bogen running" makes closing quit.
7. **Real agents:** Claude Code from its Windows installer (`claude.exe`) and Codex from npm (`codex.cmd`), each signed in. Connect each from Settings, run one prompt and one comment thread, stop a run, and exit Bogen during a run: no `claude`, `codex`, `node` or `chrome-headless-shell` process may remain in Task Manager.
8. **A user name with a space and non-ASCII letters** (for example `Zoë Müller`): install, design, export, agents.
9. **Sleep and resume**, and signing out with Bogen running.
10. **A large design** (thousands of layers): memory in Task Manager stays bounded and the server is not restarted in a loop.
11. **Second account on the same PC:** while the first account's Bogen runs, the second account's browser gets 401 at `http://127.0.0.1:29990/`.
12. **Device sync** with a Mac or Omarchy device over Tailscale, including a synced Mac or Omarchy theme file opening as a design.
