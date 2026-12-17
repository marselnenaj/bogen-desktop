#!/usr/bin/env node
// Brings the engine into a checkout of the desktop repository (Bogen for macOS and Windows), so every platform
// builds from the same engine without patches:
//
//   node scripts/sync-desktop.mjs ../bogen-desktop           # copy, then review and commit there
//   node scripts/sync-desktop.mjs ../bogen-desktop --check   # exit 1 if the engine there differs from this one
//
// The engine is every file git tracks here, minus what stays private to this repository (ENGINE_ONLY). The desktop
// repository owns its README, changelog, workflows and apps (DESKTOP_OWNED); those are never touched. An engine file
// that was deleted here is deleted there too, one path at a time, and only inside the engine's own folders.
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** Tracked here, never copied: development tooling and notes that are not part of the published engine. */
const ENGINE_ONLY = ['scripts/voice-harness/', 'docs/teams.md'];
/** Owned by the desktop repository: never written or deleted by this script. */
const DESKTOP_OWNED = [
  '.github/', '.editorconfig', '.oxlintrc.json', '.shellcheckrc', 'README.md', 'CHANGELOG.md', 'docs/guide/changelog.md',
  'apps/macos/', 'apps/windows/', 'apps/shared/', 'docs/macos/', 'docs/windows/', 'integrations/macos/', 'integrations/windows/',
];
/** Folders whose every file comes from the engine: a file there that the engine no longer has is removed. */
const ENGINE_DIRS = ['packages/', 'apps/editor/', 'scripts/', 'docs/guide/', 'integrations/omarchy/', 'integrations/arch/'];

const under = (path, list) => list.some((p) => (p.endsWith('/') ? path.startsWith(p) : path === p));
const tracked = (dir) => execFileSync('git', ['-C', dir, 'ls-files', '-z'], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 }).split('\0').filter(Boolean);

function main() {
  const args = process.argv.slice(2);
  const check = args.includes('--check');
  const target = args.find((a) => !a.startsWith('--'));
  if (!target) throw new Error('Usage: node scripts/sync-desktop.mjs <desktop checkout> [--check]');
  const dest = resolve(target);
  if (!existsSync(join(dest, 'apps', 'macos', 'package.json'))) throw new Error(`${dest} is not a checkout of the desktop repository (no apps/macos).`);
  if (dest === ROOT) throw new Error('The target is this repository.');

  const engine = tracked(ROOT).filter((p) => !under(p, ENGINE_ONLY) && !under(p, DESKTOP_OWNED));
  const engineSet = new Set(engine);
  const changed = [];
  for (const path of engine) {
    const from = join(ROOT, path);
    const to = join(dest, path);
    if (!statSync(from).isFile()) continue;
    if (existsSync(to) && readFileSync(to).equals(readFileSync(from))) continue;
    changed.push(path);
    if (!check) {
      mkdirSync(dirname(to), { recursive: true });
      copyFileSync(from, to);
    }
  }
  const removed = tracked(dest).filter((p) => under(p, ENGINE_DIRS) && !under(p, DESKTOP_OWNED) && !engineSet.has(p));
  if (!check) for (const path of removed) rmSync(join(dest, path), { force: true });

  const say = check ? 'differ' : 'copied';
  for (const p of changed) console.log(`${say}: ${p}`);
  for (const p of removed) console.log(`${check ? 'extra' : 'removed'}: ${p}`);
  console.log(`${changed.length} file(s) ${say}, ${removed.length} ${check ? 'extra' : 'removed'}.`);
  if (check && (changed.length || removed.length)) process.exit(1);
}

try {
  main();
} catch (e) {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
}
