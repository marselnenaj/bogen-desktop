# Building and verifying Bogen for Windows

`apps/windows` is its own npm project with its own lockfile, outside the root workspaces (like `apps/macos`), so the Omarchy and Mac builds and the root lockfile stay as they are.

## On Windows (a developer PC or the CI runner)

Needs: Node 24 (22.18 or later), Git, and Visual Studio 2022 or its Build Tools with the "Desktop development with C++" workload, for `cl.exe`. Run the commands in PowerShell, from the repository root unless a folder is given.

```powershell
npm ci --no-audit --no-fund                                  # repository: server, editor, core
cd apps\windows
npm ci --no-audit --no-fund --ignore-scripts                 # Electron, packager, electron-builder (no install scripts)
node scripts\build-native.mjs                                # out\native\bogen-job.exe (MSVC, /W4 /WX, CFG, ASLR, DEP)
node scripts\fetch-runtime.mjs --arch x64 --frozen           # vendor\x64\runtime\{node,headless-shell}, pinned hashes
cd ..\..
npm run build                                                # server bundle and editor
cd apps\windows
node scripts\package.mjs --arch x64                          # release\dev\x64\Bogen-win32-x64 (unsigned development)
node scripts\installer.mjs --arch x64                        # release\dev\x64\installer\Bogen-Setup-…-unsigned-dev.exe, portable zip, SHA256SUMS.txt
node scripts\verify-app.mjs --app release\dev\x64\Bogen-win32-x64
```

`verify-app.mjs --installer <setup.exe> --disposable-ci` also installs, updates and uninstalls. It refuses to run anywhere except a GitHub-hosted runner (`GITHUB_ACTIONS=true`, `RUNNER_ENVIRONMENT=github-hosted`). It also refuses when any Bogen install, uninstall entry, `.bogen` association or `%LOCALAPPDATA%\Bogen` folder already exists. Do not use it on your own PC.

`npm start` in `apps\windows` runs a development app from `out\app` against the checkout's server build. Set `BOGEN_APP_LOCALAPPDATA` to an empty absolute folder to keep that run away from your real data; release builds ignore this variable.

## On Linux (what this repository's sandboxed work could do)

```sh
node apps/windows/scripts/build.mjs                          # esbuild bundle of main, preload and app pages
node apps/windows/scripts/make-icon.mjs                      # out/icon/Bogen.ico and Bogen-256.png
node apps/windows/scripts/build-native.mjs --mingw           # compile check of bogen-job.c (not shipped: no CFG)
npx tsc -p apps/windows/tsconfig.json
npx vitest run --configLoader runner apps/windows packages/server/test/windows-platform.test.ts \
  packages/server/test/windows-platform-kinds.test.ts packages/server/test/platform-kinds.test.ts apps/editor/test/kind-platform.test.ts
```

These are structural checks, not Windows runtime validation. On Linux the Job Object test skips, and the backend lifecycle runs its job cases against a POSIX stand-in helper.

## The native CI

[`.github/workflows/windows.yml`](../../.github/workflows/windows.yml), **Windows validation**:
- **Trigger and limits:** `workflow_dispatch` only, `windows-2025`, 75-minute timeout, `contents: read`.
- **Pins and secrets:** actions pinned to commit SHAs; no secrets.
- **Agents:** offline npm-style `.cmd` stand-ins for `claude` and `codex` first on PATH.
- **Output:** uploads the unsigned development setup program, the portable zip and `SHA256SUMS.txt` for 5 days, and publishes nothing. [windows-release.yml](../../.github/workflows/windows-release.yml) builds the public `unsigned` flavor the same way and keeps it in an unpublished draft release.

| Step | What it proves |
| --- | --- |
| build-native | `bogen-job.exe` compiles warning-free with MSVC and is an x64 console program with ASLR, DEP and CFG. |
| fetch-runtime `--frozen` | Node and chrome-headless-shell match the pinned version, size and SHA-256 (Node also nodejs.org's SHASUMS256.txt); versions as pinned. |
| Native tests | Job Object: the parent exits first or is terminated, the helper is killed, a `detached` grandchild escapes nothing; argv with quotes, `&`, `%`, `^`, trailing backslashes and non-ASCII characters arrives intact; credentials pass through; exit code and stdin EOF. Backend lifecycle against the compiled helper. Launcher, Windows exec resolution (npm shims, no shell, command-line bound), platform kinds. |
| package, installer | A real packaged app with fuses, and an NSIS per-user setup program and a zip. |
| verify-app | Structure, fuses, unsigned marker, runtimes. The packaged app, in an isolated profile under a path with a space and `Zoë Müller`: anonymous and wrong-key requests to status, editor, files and MCP get 401; the editor answers with the key; logs do not contain the key; a design is rendered to PNG by the app's own server and headless shell; the app's own MCP through its launcher; killing `Bogen.exe` from outside ends the server and its recorded children; `Bogen.exe --quit` ends everything. The installer, on the runner's fresh profile: per-user install, Start menu, Apps entry, `.bogen` association, the installed app in the real `%LOCALAPPDATA%\Bogen`, an install over the running app, an uninstall that exits 0, and a random marker in the real data folder that is byte-identical afterwards. |

The runner's own limits: it is a Windows Server image with no interactive desktop session the person sees, at 100 % scaling, with no real taskbar interaction, no SmartScreen reputation prompt and no second user signed in. The [hardware checklist](README.md#what-needs-a-real-windows-pc) covers what it cannot.

## Runtime pins

[`apps/windows/runtime.json`](../../apps/windows/runtime.json) pins Electron 45.6.1 (Chromium 156.0.8078.129, above the browser floor 156.0.8078.79), Node 26.14.0 `win-x64` (41,097,160 bytes, `3a86e25c…920c`, matching nodejs.org's SHASUMS256.txt), and chrome-headless-shell 158.0.8127.107 `win64` (129,064,493 bytes, `8d16d67c…7de8`). Both archive pins were recorded over normal verified HTTPS on 2026-12-06, without running anything. Chrome for Testing publishes no checksum file, so the headless shell hash is an observed pin, not a Google-published checksum. Electron's zip is checked against `checksums.json` from the locked `electron` package. The Mac app pins the same Electron, Node and headless shell versions.

To bump: change the versions, run `fetch-runtime.mjs` without `--frozen` on Windows, review the printed hashes and sizes, and pin them with their provenance.

## Dependencies and the lockfile

`apps/windows/package.json` pins exact versions: electron 45.2.3, @electron/packager 20.3.0, @electron/fuses 2.1.3, electron-builder 26.18.0, esbuild 0.28.2 and typescript 5.9.3. `package-lock.json` was resolved metadata-only (`npm install --package-lock-only --ignore-scripts`): 333 entries, every one with a resolved URL and an integrity hash.

`npm audit --package-lock-only` reports 0 vulnerabilities, after scoped overrides like the Mac app's:
- glob 14.0.4 and minimatch 11.0.5 for `@electron/asar`;
- minimatch 11.0.5 for `app-builder-lib` and its `@electron/universal` (which only builds macOS universal apps).

These address GHSA-3g3m-2fjr-6pw4 and GHSA-g3hv-75wg-m249. The packages that still have install scripts are esbuild and electron-winstaller (pulled in by electron-builder's unused Squirrel target), so CI installs with `--ignore-scripts`.

electron-builder downloads its NSIS toolset from its own GitHub release on first use, and checks it against hashes built into electron-builder.
