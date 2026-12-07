<p align="center">
  <img src="assets/readme/hero.png" alt="Bogen — Give your agent a canvas." width="100%">
</p>

# Bogen for macOS and Windows

<a href="https://github.com/marselnenaj/bogen/releases/latest"><img src="https://img.shields.io/badge/version-0.5.0-2b3df2" alt="Version 0.5.0"></a>

Design websites, app interfaces, brands and themes with your own coding agent. Bogen gives Claude Code, Codex and OpenCode an editable canvas made of real HTML and CSS: the layout you see, the agent's screenshots and the exported design use the same rendering engine.

This repository holds the desktop apps, Bogen for macOS (`apps/macos`) and Bogen for Windows (`apps/windows`), with their build, packaging and verification tooling. Both build on the same design engine and `.bogen` format as [Bogen for Omarchy](https://github.com/marselnenaj/bogen); the engine (`packages/`, `apps/editor/`) is copied in unchanged from there.

**Free and open source, like Bogen for Omarchy.** No account, no activation, nothing locked. Agent usage stays on your own provider plan; Bogen includes no model credits.

[Quickstart](#quickstart) · [Current status](#current-status) · [Updates](#updates) · [User guide](docs/guide/README.md) · [Mac](docs/macos/building.md) · [Windows](docs/windows/README.md)

## Quickstart

- **Mac:** download the DMG for Apple Silicon or Intel from [bogen.dev/mac](https://bogen.dev/mac) and drag Bogen to Applications. macOS 13 or later.
- **Windows:** download the setup program from [bogen.dev/windows](https://bogen.dev/windows) and run it. Windows 10 22H2 or Windows 11, x64. It installs for your user only and asks for no administrator rights. The build is not Authenticode signed yet, so SmartScreen asks once: choose **More info**, then **Run anyway**. Signing and a Microsoft Store version are planned.
- **Omarchy:** see [Bogen for Omarchy](https://github.com/marselnenaj/bogen#quickstart).

Then install and sign in to Claude Code, Codex or OpenCode, and connect it in **Settings › Agents**.

## The desktop apps

Bogen opens like any app: its own window, menus and settings, an icon in the menu bar (Mac) or the notification area (Windows), `.bogen` documents from Finder or Explorer, and a local server it starts and stops itself. The apps include Node.js and a headless Chromium for screenshots and exports; neither needs a separate install.

Your designs live in `~/Library/Application Support/Bogen` on a Mac and in `%LOCALAPPDATA%\Bogen\data` on Windows, in the same format everywhere. There is no Bogen account or hosted design cloud. Sync to your own devices over Tailscale is optional.

| Design workflow | What Bogen provides |
| --- | --- |
| Websites and app interfaces | Editable frames, flex and grid, responsive sizes, text, vectors, tokens, components and interactive previews. Bogen designs interfaces; [Tomacco](docs/guide/tomacco.md) handles building and testing mobile apps. |
| Your own agents | Connect Claude Code, Codex or OpenCode in Settings, ask in the chat beside the canvas or in a comment thread, inspect progress, stop a run and review proposals. Replies keep their agent context; only the user resolves a thread. Install and sign in to the agent CLI separately. |
| Speak instead of typing | The microphone in the chat and comment boxes; a local speech model (whisper.cpp from Homebrew) writes it out on this Mac and nothing goes online. macOS asks once for the microphone; Bogen never asks for the camera. |
| Fonts, kits and code | Agents draw fonts of their own and build OTF and WOFF2 files. Kits for shadcn, Mantine, Carbon, USWDS, daisyUI, Web Awesome and Pico CSS; icons from Lucide, Phosphor, Tabler, Heroicons and Material Symbols; code as React, Tailwind, Vue, Svelte and SwiftUI. |
| Accessibility and legal check | A page checked against EN 301 549, WCAG 2.2 AA, the European Accessibility Act with Austria's BaFG, or the WZG, criterion by criterion with axe-core, plus an accessibility statement draft. A technical aid, not legal advice. |
| Brands | Keep logos, colours, typography and rules together. Extract suggestions from an existing website, CSS or design; review them before they become binding brand rules. |
| Mac themes (Mac) | Two separate scopes: a **desktop appearance** (wallpapers for your Mac's displays in light and/or dark, a palette, illustrative previews) and an **appearance kit for your own apps** (semantic colours for light and dark, type, spacing). Export a data-only zip with PNG wallpapers, a versioned manifest, CSS and JSON tokens and an Xcode colour catalog. Bogen does not change your Mac: you set the wallpaper, appearance and accent in System Settings, and the menu bar, Dock and windows in the previews are illustrations. One Mac theme is one file: asking an agent for the same theme again reopens it, ambiguous requests ask you which one, and only **New** on Home (or an explicit request for a separate theme) makes another. See [Mac themes](docs/guide/mac-themes.md). |
| Menu bar (Mac) | Bogen's mark as a native template icon: open Bogen, start a design, see whether the server runs and which agents are working, Settings and Quit. It can be hidden in Settings; Bogen stays in the Dock. |
| Omarchy theme files | Theme files made for Omarchy Linux open with their format intact and are labelled as Omarchy themes. Existing synced files are listed under **Other devices** while present. Home and new-file kind menus offer Mac themes on this computer; install and apply Omarchy themes on an Omarchy device. |
| A canvas that fits | Responsive panels and dialogs, plus **Fit screen** (`Shift+3`), **Fit width** (`Shift+4`) and **All screens** (`Shift+1`), so fitting the design does not require repeated mouse zooming. |
| Export | Images, SVG, PDF, video, HTML, React and Tailwind output from the same design. |
| Versions | History, checkpoints, revisions and proposals let you improve existing work without accumulating new pages and copies. **Branches** keep alternatives of a whole design inside the same file (the branch menu next to the file name); agents can start one, and only you merge or discard it. |
| Languages | The editor, Home and phone app are available in Omarchy's 50 languages (English plus 49 translations, chosen in Settings or automatically). Translations are machine-made and have not been reviewed by native speakers. The Mac app's own window chrome, menus, Settings, Help, dialogs and menu bar icon menu are still English. |
| Your devices | Opt-in Tailscale sync between your own computers, with phone access through a paired host. Folder organisation is currently per device. |

| Windows | A per-user setup program with a Start menu entry, an entry in Apps and the `.bogen` association; a portable zip as well. The server, its export browser and agent runs live in a Windows Job Object owned by the app, so nothing is left running after Bogen exits or crashes. The local server answers only with an access key kept in your Windows profile. Agent CLIs are found on your PATH and never started through `cmd.exe`. |

<img src="assets/readme/editor.png" alt="Bogen's shared editor with a brand system open, layers on the left and the inspector on the right." width="100%">

*The shared editor, captured on Omarchy. It shows the design canvas, not the Mac or Windows window chrome.*

OpenCode supports canvas requests without image attachments, live projects or an effort setting. Grok, Hermes and Oh My Pi connect as external MCP clients; Bogen does not start them internally. See the [agent support matrix](docs/guide/agents.md#which-agents-bogen-runs).

## Current status

**Mac.** Developer ID signed, notarized and stapled for Apple Silicon and Intel, with a signed in-app updater from `https://bogen.dev/updates/macos/`. Each signed build runs the app and update tests, signature and entitlement checks, Apple's notarization and Gatekeeper's assessment; the arm64 bundle also runs its server and makes a real render. Intel gets structural checks on the arm64 runner. The manual [smoke checks](docs/macos/smoke-checklist.md) remain open.

**Windows.** Each build runs on a GitHub-hosted Windows runner: the Windows tests, the Job Object helper built with MSVC (Control Flow Guard, ASLR, DEP), the pinned runtimes checked by hash, then the packaged app itself (its server answers only with its key, it renders a design, its own MCP works, and quitting or killing it leaves nothing running) and the installer (install without elevation, update over the running app, uninstall keeping your designs). The public build is not Authenticode signed yet and has no updater of its own; signing through the SignPath Foundation and a Microsoft Store package are planned. Real-hardware checks (display scaling, several monitors, a second account) are listed in the [Windows checklist](docs/windows/README.md#what-needs-a-real-windows-pc).

## Build from source

Both apps need Git and Node.js 22.18 or newer, and build the shared engine first:

```sh
git clone https://github.com/marselnenaj/bogen-desktop.git
cd bogen-desktop
npm ci
npm run build
```

**Mac** (on macOS, with Apple's command-line developer tools):

```sh
cd apps/macos
npm ci
node scripts/fetch-runtime.mjs --arch arm64 --frozen
node scripts/package.mjs --arch arm64
node scripts/verify-app.mjs --app release/dev/arm64/Bogen.app --gui
node scripts/make-dmg.mjs --arch arm64
```

**Windows** (in PowerShell, with Visual Studio 2022 or its Build Tools and "Desktop development with C++"):

```powershell
cd apps\windows
npm ci --no-audit --no-fund --ignore-scripts
node scripts\build-native.mjs
node scripts\fetch-runtime.mjs --arch x64 --frozen
node scripts\package.mjs --arch x64
node scripts\installer.mjs --arch x64
```

Linux can typecheck both apps, build the editor and server and run the portable tests. The **macOS validation** and **Windows validation** workflows in this repository's [Actions](https://github.com/marselnenaj/bogen-desktop/actions) build on GitHub's Macs and Windows machines with pinned runtimes and offline agent stand-ins; they publish nothing.

[Mac building](docs/macos/building.md) · [Mac distribution](docs/macos/distribution.md) · [Windows building](docs/windows/building.md) · [Windows distribution](docs/windows/distribution.md)

## Updates

**Mac:** the signed app checks `https://bogen.dev/updates/macos/` once a day, verifies an Ed25519-signed manifest and the download's size, hash, architecture and minimum macOS version, and installs only after your click and a restart. Squirrel.Mac also checks the app's signing identity.

**Windows:** the current public build does not update itself. **Check for Updates** opens [bogen.dev/windows](https://bogen.dev/windows); install the new setup program over the old one, your designs stay. Once builds are Authenticode signed, the same signed-manifest flow as on the Mac applies, and the downloaded setup program must carry the same certificate as the running app. The Store version is updated by the Store.

Neither app carries a GitHub token, and neither sends usage telemetry or crash reports.

## Privacy and architecture

The Electron renderer is sandboxed and context-isolated, with Node integration off; Electron fuses switch off running as Node, `NODE_OPTIONS` and inspector arguments. The backend binds to loopback; external links open in the system browser. Agent CLIs run only when requested, through your own installation. Runtime versions and hashes are pinned in [apps/macos/runtime.json](apps/macos/runtime.json) and [apps/windows/runtime.json](apps/windows/runtime.json).

[Mac security model](docs/macos/security.md) · [Windows architecture and security](docs/windows/architecture.md) · [Privacy](docs/guide/privacy.md) · [Mac architecture decision](docs/macos/adr-0001-app-runtime.md)

## Documentation

- [Canvas, layout and responsive design](docs/guide/canvas.md)
- [Agents, threads and proposals](docs/guide/agents.md)
- [Brands and source extraction](docs/guide/brand.md)
- [Capture and Figma import](docs/guide/capture-and-import.md)
- [Mac themes](docs/guide/mac-themes.md) and [Omarchy themes](docs/guide/omarchy.md)
- [Device sync and phone access](docs/guide/devices.md)
- [Export and code](docs/guide/export-and-code.md)
- [History and revisions](docs/guide/history.md)
- [Troubleshooting](docs/guide/troubleshooting.md)

## License and acknowledgements

Bogen for macOS and Windows, the apps and the design engine, is free software licensed under GPL-3.0-or-later; see [LICENSE](LICENSE). The code Bogen writes into your exports is yours under any terms you choose; see [LICENSE-EXCEPTION.md](LICENSE-EXCEPTION.md). Earlier MIT notices remain applicable to their respective code. The bundled theme artwork is CC0-1.0; see [ASSET_PROVENANCE.md](ASSET_PROVENANCE.md). Third-party packages retain their licenses and notices in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

Bogen is independent of Omarchy, Figma, Paper, Apple and Microsoft. The implementation uses web standards, public documentation and permissively licensed dependencies; Paper Desktop and OpenPaper code are not used. See [SECURITY.md](SECURITY.md) for private vulnerability reports and [CONTRIBUTING.md](CONTRIBUTING.md) for development conventions.

Copyright 2026 Marsel Nenaj and Bogen contributors.
