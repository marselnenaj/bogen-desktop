# Themes on Windows

Bogen for Windows makes **no theme for another system**. On Windows, the server answers `GET /api/platform` with host `windows` ([`platform-kinds.ts`](../../packages/core/src/platform-kinds.ts)):

| | On Windows |
| --- | --- |
| Kinds listed as this computer's | Websites, Apps (iOS, Android, Desktop), Brand systems, Other designs |
| Mac themes, Omarchy themes, Omarchy plugins, Omasidebar widgets | Foreign: listed apart, under the other devices, only while files of that kind exist; never offered to make |
| Home's theme section | None: neither "Design a Mac theme" nor the Omarchy theme library or its installed-theme list |
| The Kind menu of a file | This computer's kinds, plus the file's own kind if it is foreign, so a synced theme keeps its kind until you change it |
| New Mac or Omarchy theme over HTTP or MCP (`mac_theme_create`, `omarchy_theme_create`, Home's New) | Refused with 409: "Bogen for Windows does not make themes for another system… Nothing was made." |
| Continuing an existing Mac or Omarchy theme file (`file_id`) | Allowed: it opens as the document it is |

Mac and Omarchy theme files that sync to a Windows PC from a Mac or an Omarchy device stay real documents. They are listed under All kinds, open, edit and sync like any file, and are never hidden or deleted. Installing or applying an Omarchy theme, and a Mac's own appearance, happen on those systems. Bogen for Windows runs no AppleScript, no Omarchy shell tools and nothing that changes Windows' appearance.

## Why there is no Windows theme kind yet

A Windows theme target was considered and deliberately left out of this build. The only part Windows offers that is honest to promise is small:
- a desktop background per monitor;
- light or dark mode for apps and for the system;
- the accent colour and whether it shows on title bars and Start.

These are exactly what a `.theme` file (or a `.deskthemepack`) carries. Windows does not restyle arbitrary third-party apps from a theme, so a Windows theme in Bogen could only promise the items above. Packing wallpapers into a `.deskthemepack` needs a CAB writer, and how a `.theme` file refers to its own wallpaper path needs testing on real Windows builds. Both should be done natively before Bogen offers the feature. Until then Home offers no Windows theme, rather than one that might not apply. If one is added later, it should be a new project kind `windows-theme`, native on host `windows` and foreign elsewhere, with an export-only scope of background, light/dark and accent.
