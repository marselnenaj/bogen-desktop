// Which kinds of project belong to the computer the server runs on, and that Windows makes no theme for another
// system while existing theme files stay ordinary, openable documents. The renderer is a stand-in: nothing launches a
// browser here.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { kindHost, kindPlatform, listedKinds, menuKinds, PENDING_KIND_PLATFORM, usableScope, type ProjectType } from '@bogen/core';
import { setKindHostForTests } from '../src/kind-host.ts';
import { setMacHostForTests } from '../src/http/mac-routes.ts';
import { callRaw, connectAgent, startServer, type Harness } from './helpers.ts';

const json = (method: string, body: unknown) => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const ONE_PIXEL = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64'));

describe('platform kinds (core)', () => {
  it('names Windows as its own host, with no theme kind of another system', () => {
    expect(kindHost('win32', false)).toBe('windows');
    expect(kindHost('darwin', false)).toBe('macos');
    expect(kindHost('linux', true)).toBe('omarchy');
    expect(kindHost('linux', false)).toBe('other');
    const w = kindPlatform('windows');
    expect(w.themes).toBeNull();
    expect(w.foreign).toEqual(['mac-theme', 'omarchy-theme', 'omarchy-plugin', 'omasidebar-widget']);
    expect(w.native).toEqual(['website', 'app', 'brand', 'design']);
  });

  it('keeps the other hosts as they were', () => {
    expect(kindPlatform('macos')).toMatchObject({ themes: 'mac-theme', foreign: ['omarchy-theme', 'omarchy-plugin', 'omasidebar-widget'] });
    expect(kindPlatform('omarchy')).toMatchObject({ themes: 'omarchy-theme', foreign: ['mac-theme'] });
    expect(kindPlatform('other').foreign).toEqual([]);
    expect(PENDING_KIND_PLATFORM.themes).toBeNull();
  });

  it('lists foreign kinds on Windows only while files of them exist, and keeps a file\'s own kind in its menu', () => {
    const w = kindPlatform('windows');
    const counts: Partial<Record<ProjectType, number>> = { 'omarchy-theme': 2 };
    const listed = listedKinds(w, (t) => counts[t] ?? 0);
    expect(listed.own).toEqual(w.native);
    expect(listed.elsewhere).toEqual(['omarchy-theme']);
    expect(menuKinds(w, 'omarchy-theme')).toContain('omarchy-theme');
    expect(menuKinds(w, 'website')).not.toContain('mac-theme');
    expect(usableScope(w, { kind: 'mac-theme', platform: 'desktop' }, () => 0)).toEqual({ kind: null, platform: null });
    expect(usableScope(w, { kind: 'omarchy-theme', platform: null }, (t) => counts[t] ?? 0)).toEqual({ kind: 'omarchy-theme', platform: null });
  });
});

describe('GET /api/platform and theme creation on Windows', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await startServer();
    (h.server.renderer as unknown as { screenshot: () => Promise<{ bytes: Uint8Array }> }).screenshot = async () => ({ bytes: ONE_PIXEL });
  });
  afterAll(async () => {
    await h.cleanup();
  });

  it('answers with an explicit Windows capability', async () => {
    setKindHostForTests(h.server, 'windows');
    const answer = await (await fetch(`${h.base}/api/platform`)).json();
    expect(answer).toEqual(kindPlatform('windows'));
  });

  it('refuses a new Mac or Omarchy theme over HTTP and MCP on Windows, and makes nothing', async () => {
    setKindHostForTests(h.server, 'windows');
    setMacHostForTests(h.server, 'other');
    const before = (await (await fetch(`${h.base}/api/files`)).json()).length;
    const mac = await fetch(`${h.base}/api/mac/themes`, json('POST', { name: 'Dusk', new_project: true }));
    expect(mac.status).toBe(409);
    expect((await mac.json()).error).toMatch(/Bogen for Windows does not make themes for another system/);
    const omarchy = await fetch(`${h.base}/api/omarchy/themes`, json('POST', { name: 'Dusk', target: 'desktop', new_project: true }));
    expect(omarchy.status).toBe(409);
    const agent = await connectAgent(h.base, 'Claude');
    const viaMcp = await callRaw(agent, 'mac_theme_create', { name: 'Dusk', new_project: true });
    expect(viaMcp.isError).toBe(true);
    expect(viaMcp.content[0]?.text).toMatch(/Bogen for Windows does not make themes/);
    const viaMcpOmarchy = await callRaw(agent, 'omarchy_theme_create', { name: 'Dusk', new_project: true });
    expect(viaMcpOmarchy.isError).toBe(true);
    await agent.close();
    expect((await (await fetch(`${h.base}/api/files`)).json()).length).toBe(before);
  });

  it('still opens a synced Mac theme file that exists, as the document it is', async () => {
    // Made on a Mac and synced here: on Windows it reopens and continues, nothing new is made.
    setKindHostForTests(h.server, 'macos');
    setMacHostForTests(h.server, 'macos');
    const made = await (await fetch(`${h.base}/api/mac/themes`, json('POST', { name: 'Synced Glass', new_project: true }))).json();
    expect(made.file_id).toBeTruthy();
    setKindHostForTests(h.server, 'windows');
    setMacHostForTests(h.server, 'other');
    const again = await fetch(`${h.base}/api/mac/themes`, json('POST', { file_id: made.file_id }));
    expect(again.status).toBe(200);
    expect((await again.json()).reused).toBe(true);
    const files = (await (await fetch(`${h.base}/api/files`)).json()) as { id: string }[];
    expect(files.some((f) => f.id === made.file_id)).toBe(true);
  });

  it('changes nothing for a Mac', async () => {
    setKindHostForTests(h.server, 'macos');
    setMacHostForTests(h.server, 'macos');
    expect((await (await fetch(`${h.base}/api/platform`)).json()).themes).toBe('mac-theme');
    const res = await fetch(`${h.base}/api/mac/themes`, json('POST', { name: 'Mac Only', new_project: true }));
    expect(res.status).toBe(201);
  });
});
