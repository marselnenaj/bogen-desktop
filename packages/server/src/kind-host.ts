import { kindHost, kindPlatform, makesKind, type KindHost, type KindPlatform, type ProjectType } from '@bogen/core';
import type { BogenServer } from './http/server.ts';
import { onOmarchy, themeEnv } from './omarchy-themes.ts';
import { HttpError } from './util.ts';

const hosts = new WeakMap<BogenServer, KindHost>();

/** Tests only: what the server takes itself for. Not reachable over HTTP. */
export function setKindHostForTests(app: BogenServer, host: KindHost): void {
  hosts.set(app, host);
}

/** The computer this server runs on, for the kinds of project it makes: a Mac, Windows, Omarchy, or anything else. */
export function serverKindHost(app: BogenServer, platform: NodeJS.Platform = process.platform): KindHost {
  return hosts.get(app) ?? kindHost(platform, platform === 'linux' && onOmarchy({ ...themeEnv(app), platform }));
}

/** `GET /api/platform`: the editor's one answer for which kinds and theme sections belong to this computer. */
export function platformInfo(app: BogenServer): KindPlatform {
  return kindPlatform(serverKindHost(app));
}

export const NOT_ON_WINDOWS = 'Bogen for Windows does not make themes for another system: Omarchy themes are made on Omarchy, Mac themes on a Mac. Existing theme files stay openable here as ordinary designs. Nothing was made.';

/**
 * Called right before a new theme file of `kind` would be made (never when an existing file is reopened or continued).
 * On Windows a Mac or Omarchy theme is foreign, so a new one is refused. Every other host keeps its behaviour exactly.
 */
export function refuseForeignThemeCreation(app: BogenServer, kind: ProjectType): void {
  const p = platformInfo(app);
  if (p.host === 'windows' && !makesKind(p, kind)) throw new HttpError(409, NOT_ON_WINDOWS);
}
