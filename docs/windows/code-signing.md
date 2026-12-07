# Code signing policy

Bogen for Windows is to be signed through the free code signing [SignPath.io](https://about.signpath.io/) offers open source projects, with a certificate by the [SignPath Foundation](https://signpath.org/). Until that is in place, the Windows builds are not Authenticode signed; see [distribution](distribution.md). This page is the policy those signatures will follow.

## What gets signed

Only files built from this repository's source by the [Windows release workflow](../../.github/workflows/windows-release.yml) on GitHub-hosted runners: `Bogen.exe` and the files it ships (`node.exe` from nodejs.org, `bogen-job.exe` built here, the Chrome for Testing headless shell, each checked against a pinned SHA-256 in [runtime.json](../../apps/windows/runtime.json)), the setup program and its uninstaller. Nothing built on a person's own machine is signed, and no file from outside this repository and its pinned, hash-checked runtimes.

## Roles

| Role | Who |
| --- | --- |
| Committers and reviewers | [Marsel Nenaj](https://github.com/marselnenaj). Changes from other contributors are reviewed before they are merged ([CONTRIBUTING.md](../../CONTRIBUTING.md)). |
| Approvers | [Marsel Nenaj](https://github.com/marselnenaj). Every signing request is approved by hand. |

Everyone with write access to this repository or to the signing project uses multi-factor authentication.

## Privacy

Bogen for Windows sends no usage telemetry and no crash reports. It contacts no Bogen server, except a signed release asking `https://bogen.dev/updates/windows/` once a day whether there is a newer version, which you can turn off in Settings. Your agents (Claude Code, Codex, OpenCode) talk to their own providers under your own accounts; device sync is opt-in, over your own Tailscale network. See [Privacy](../guide/privacy.md).

## Reporting

Report a vulnerability or a signed file you believe was not built from this repository as described in [SECURITY.md](../../SECURITY.md).
