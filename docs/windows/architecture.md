# Bogen for Windows: architecture and security

Bogen for Windows follows the Mac app's architecture ([ADR 0001](../macos/adr-0001-app-runtime.md)): Electron for the window, the unchanged Bogen server on a bundled Node, and chrome-headless-shell for renders and exports. This page records what is different on Windows, and why.

## Processes

```
Bogen.exe (Electron main, per-monitor DPI aware, single instance per profile)
├─ Chromium renderers and GPU process (Electron's own; sandboxed)
└─ bogen-job.exe --parent <Bogen.exe pid>              Job Object A: KILL_ON_JOB_CLOSE, no breakaway
   └─ node.exe server\dist\cli.js serve                 the Bogen server, token mode
      ├─ chrome-headless-shell.exe …                    renders and exports (Chromium sandbox on)
      └─ bogen-job.exe --parent <server pid>            Job Object B (nested in A), one per agent run
         └─ claude.exe … | node.exe …\codex.js …        the person's own CLI, no shell
```

- **[bogen-job.exe](../../apps/windows/native/bogen-job.c)** is about 250 lines of Win32 C. It creates an unnamed job with `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`, and never sets `BREAKAWAY_OK` or `SILENT_BREAKAWAY_OK`. It starts the program suspended, passes on only the standard handles (`PROC_THREAD_ATTRIBUTE_HANDLE_LIST`), assigns the program to the job and resumes it. Then it waits for either the program or its parent. It accepts the parent only if that process is older than itself, so a reused pid is never mistaken for the parent. The job handle is not inheritable. If the parent ends, if the program ends, or if the helper itself is killed, the job's last handle closes and Windows ends every process in it. This follows Microsoft's [Job Objects](https://learn.microsoft.com/en-us/windows/win32/procthread/job-objects) documentation. Nested jobs need Windows 8 or later; Bogen requires Windows 10.
- **Polite stop:** the app closes the server's stdin (`BOGEN_EXIT_WITH_STDIN`). The server ends its agent runs and its browser, then exits. If it has not exited after 8 s, the app terminates the helper, which ends the job.
- **Fallback:** without the helper (only a development run before `build-native`), the server tree is ended with `%SystemRoot%\System32\taskkill.exe /PID <pid> /T /F`. `children.json` is then reaped by pid and creation time, read with CIM and never matched by name. A plain `bogen serve` from npm on Windows uses this weaker mode for its agent runs.
- Nothing is ever ended by name or by port. Another program on the port gets an error screen and a port choice.

## Starting agent CLIs

[`win-exec.ts`](../../packages/server/src/win-exec.ts) resolves `claude` and `codex` the way cmd.exe would, through PATH and PATHEXT, but it never runs them through cmd.exe.
- A `.exe` (Claude Code's native installer) runs directly.
- An npm, pnpm or yarn launcher (`.cmd` cmd-shim) runs as `node <script> args`.
- Any other `.cmd` or `.bat` is refused.

Without this, a prompt or file name such as `a" & calc & "` would reach `cmd.exe` (CVE-2024-27980).

Command lines are measured with the MSVC quoting rules and refused above 32,766 UTF-16 units, before anything starts.

The app reads PATH again from the registry (with `reg.exe` at its absolute path) each time it starts the server, so a CLI installed after sign-in is found. The environment is otherwise passed through whole, credentials included. Only `NODE_OPTIONS` and `ELECTRON_RUN_AS_NODE` are removed, and `BOGEN_NO_SANDBOX=0` is forced.

## Access to the local server

On Windows, 127.0.0.1 is reachable by every account on the PC, and the server's socket-owner check (`local-user.ts`) only works on Linux. So the app runs the server in its existing **token mode**:

- **The key:** 32 random bytes in `%LOCALAPPDATA%\Bogen\session.key`. That folder is in the person's profile, whose ACL lets in only the account, SYSTEM and Administrators. The key survives restarts; Settings › Server › Reset Access rotates it.
- **The server** gets the key in its environment (`BOGEN_TOKEN`), never on its command line.
- **The editor window** gets the key as an `HttpOnly; SameSite=Strict` session cookie for exactly `http://127.0.0.1:<port>/`, set through Electron's cookie API. The key is never in a URL, history, log or Referer, and page script (including design HTML) cannot read it.
- **The app's own requests** (tray status, open, save, quit check) send `Authorization: Bearer`.
- **The launcher** `resources\bin\bogen.cjs` reads the key and passes it to `bogen mcp` in the environment. **Settings › Connect** writes only `node.exe` + launcher paths and `mcp` into Claude Code's or Codex's own config, never a key.
- **Agent runs** started by the server get the key in their per-run MCP config (a temporary file, mode 600, removed after the run) or in an environment variable, as on every platform.
- **Phone and peer listeners** keep their own pairing authentication. They are separate listeners, unaffected by this.

Native CI checks that anonymous and wrong-key requests to `/api/status`, `/`, `/api/files` and `/mcp` get 401, that the logs do not contain the key, and that the editor, a render and the app's own MCP work.

## Window policy

[`policy.ts`](../../apps/windows/src/main/policy.ts) is a copy of the Mac app's: contextIsolation, sandbox and webSecurity on, nodeIntegration off, no webview, navigation only within the server's origin, web links to the default browser, and a minimal permission set. App-owned pages come from `bogen-shell://app` with a strict CSP, and are the only senders IPC accepts. [`ipc.ts`](../../apps/windows/src/main/ipc.ts) validates exact payloads and has no channel that takes a path, URL or command. Fuses disable `RunAsNode`, `NODE_OPTIONS` and inspect flags, and enforce asar integrity and loading only from asar.

## Paths

Everything the app writes goes under `%LOCALAPPDATA%\Bogen`: the profile, `settings.json`, `data\` (BOGEN_HOME), `Cache\`, `Logs\`, `cli.env` (the port only) and `session.key`.

LocalAppData, rather than roaming AppData, because designs can be large and window positions belong to one machine. The installer writes only `%LOCALAPPDATA%\Programs\Bogen`, the Start menu and HKCU. All paths are joined with `path.win32`, and spaces or non-ASCII letters in user names are tested.

## Window, menu, tray

- **Menu:** File, Edit, View and Help, with Ctrl accelerators. Keys the editor owns (Ctrl+Z, Ctrl+Shift+Z, Ctrl+A, zoom) are shown in the menu but not registered.
- **Tray icon:** Bogen's mark drawn in colour in code (16 to 32 px for 100 to 200 % scaling). A left click opens the window; a right click opens a menu built from live state.
- **Closing:** the close-to-tray setting is explicit, with a one-time notice. Exit always quits.
- **Launch arguments:** a Jump List task "New Design"; `.bogen` files from Explorer; `--background` (used by `bogen mcp`) and `--quit` (used by verification) go to the running instance.
- **Window bounds** are saved in DIPs and restored only onto a display that still exists, fitted to it.

## What is not shared with other editions

The Mac-only parts are not shipped on Windows: the LaunchAgent and shell launcher, the AppleScript and login-shell PATH, and the menu-bar template image. Nothing of Omarchy's is shipped either: the portrait-background plugin, Hyprland, systemd and theme apply. `package.mjs` refuses a build that contains them, and `verify-app.mjs` checks the result.
