# Signing, updates and distribution of Bogen for Windows

## Today

Bogen for Windows comes in four flavors ([`flavor.mjs`](../../apps/windows/scripts/flavor.mjs)), each built by the same scripts:

| Flavor | Who gets it | Signed | Updates |
| --- | --- | --- | --- |
| `unsigned` | Everyone, from bogen.dev and the GitHub release, built by [windows-release.yml](../../.github/workflows/windows-release.yml) | No | None of its own: Check for Updates opens bogen.dev/windows |
| `release` | Everyone, once a signing source is set up | Authenticode | Signed manifest, same-certificate check, installs after a click |
| `store` | The Microsoft Store | By the Store | By the Store |
| `dev` | CI and development, named `…-unsigned-dev` | No | None |

The unsigned public build says so in Settings, About and `resources\BUILD.txt`, and asks people to check the download against `SHA256SUMS.txt`. On the GitHub release each Windows file also has a `.sha256` and an Ed25519 `.sig` made with Bogen's release key, like every other release file; `bogen verify <file>` checks both. No GitHub token or other credential is built into any flavor.

## The installer

[electron-builder's NSIS target](https://www.electron.build/nsis) is used on the already packaged and fused app (`prepackaged`). It was chosen because it is the maintained, standard Windows setup path for Electron apps:
- a branded, one-click, **per-user** install (no administrator rights, no UAC prompt), into `%LOCALAPPDATA%\Programs\Bogen`;
- a Start menu shortcut, an Apps entry with an uninstaller, and a per-user `.bogen` association;
- it closes a running Bogen from its install folder before replacing files;
- it keeps app data on uninstall (`deleteAppDataOnUninstall: false`).

**Alternatives considered:**
- Squirrel.Windows through electron-winstaller: in maintenance mode, and its package was not reachable in this sandbox.
- MSIX: needs a trusted signature even to install, and a package identity.
- A WiX MSI: a per-machine habit, with more ceremony.
- A bespoke Rust bootstrapper: it would solve no concrete problem here. The one concrete Windows problem, owning the process tree, is solved by the small C Job Object helper.

The portable zip is the same app folder without registration.

## Authenticode signing

Signing needs a credential this repository must not contain. Two routes are being set up, both free for an open source project:

- **SignPath Foundation** signs open source releases built in public CI. The certificate is issued to the SignPath Foundation, which then appears as the publisher. Its rules: the source in a public repository under an OSI-approved licence, the build fully automated from that source, MFA for everyone with access, and the note "Free code signing provided by SignPath.io, certificate by SignPath Foundation" with every signed release. See the [code signing policy](code-signing.md).
- **Microsoft Store:** the Store signs the MSIX package it distributes and updates it. The package identity (name and publisher) comes from Partner Center; `installer.mjs --flavor store` takes it from `BOGEN_STORE_IDENTITY_NAME`, `BOGEN_STORE_PUBLISHER` and `BOGEN_STORE_PUBLISHER_NAME`.

[`scripts/sign-config.mjs`](../../apps/windows/scripts/sign-config.mjs) also takes a certificate of your own:

| `BOGEN_WIN_SIGN` | Needs |
| --- | --- |
| `certificate` | An OV or EV code-signing certificate: `BOGEN_WIN_CERT_FILE` (an absolute path to a `.pfx` on the signing machine) and `BOGEN_WIN_CERT_PASSWORD`, or `BOGEN_WIN_CERT_SHA1` for a certificate in a hardware token or the machine's store. |
| `azure` | [Azure Artifact Signing](https://learn.microsoft.com/en-us/azure/trusted-signing/): an account and a certificate profile, the signtool dlib (`BOGEN_WIN_AZURE_DLIB`), its `metadata.json` (`BOGEN_WIN_AZURE_METADATA`) and an Azure identity for it. In CI this should be OIDC federation, not a stored secret. |

All signatures use SHA-256 with an RFC 3161 timestamp.

`package.mjs --release` and `installer.mjs --release` refuse to run without one of these sources. A release build signs `Bogen.exe` again after the fuses are flipped, along with its DLLs, `node.exe`, `bogen-job.exe`, the headless shell, the setup program and its uninstaller. `verify-app.mjs --release` requires every one of them to be `Valid`.

SmartScreen reputation builds up over time for a certificate. That cannot be tested before the first signed release.

## Updates

The flow mirrors the Mac app's, with a Windows installer at the end ([`update-core.ts`](../../apps/windows/src/main/update-core.ts), [`updater.ts`](../../apps/windows/src/main/updater.ts)):

1. Only a **release build** with an update feed (a public HTTPS folder, no credentials) checks for updates. It checks once a day, and only if the person has not turned that off.
2. It downloads `bogen-windows-release.json` and its `.sig`, and verifies the Ed25519 signature against a key built into the app. This is the same key list as `bogen verify` uses (`packages/server/src/release-key.ts`).
3. It checks that the manifest's version is newer, that there is a build for x64, and that this PC meets `minimumWindows`.
4. When the person chooses Download, the setup program is streamed to `%LOCALAPPDATA%\Bogen\Cache\updates`. It is capped at, and must match, the signed size and SHA-256. A corrupted or wrong file is refused and deleted.
5. Windows must report a **valid Authenticode signature** on it (`Get-AuthenticodeSignature`, with the path passed through the environment and never into the PowerShell command), from the **same certificate thumbprint** as the running `Bogen.exe`.
6. Only when the person chooses Restart to Install does the app start `Bogen-Setup-<v>-x64.exe /S --updated --force-run` and quit. The installer closes what is left of Bogen, replaces the app, keeps `%LOCALAPPDATA%\Bogen` and starts Bogen again.

Any failure leaves the installed app as it was and says why. There is no "install anyway".

**Rollback:** install the previous version's signed setup program. The data folder is never part of an update.

[`make-update.mjs`](../../apps/windows/scripts/make-update.mjs) writes the manifest and signature from a signed setup program. It refuses an unsigned setup program, a key inside the repository, and a key file whose ACL lets Everyone, Users or Authenticated Users read it. It uploads nothing.

## Product

Bogen for Windows is free and open source software under GPL-3.0-or-later, like Bogen for Omarchy and Bogen for macOS. There is no price, trial, activation or account, and the app collects nothing ([`product.ts`](../../apps/windows/src/main/product.ts)).

## Licenses

The app ships `resources\licenses\`:
- Bogen's GPL-3.0-or-later license, its exception for exported code (`LICENSE-EXCEPTION.md`) and `THIRD_PARTY_NOTICES.md`;
- Electron's `LICENSE` and `LICENSES.chromium.html`;
- Node.js's license;
- the headless shell's license files;
- a README that also names `bogen-job.exe` (Bogen's own, GPL-3.0-or-later) and the icon (Bogen's mark, drawn in code).

The app is built only from this repository and its pinned dependencies. No third-party product's code, assets or logos are included.
