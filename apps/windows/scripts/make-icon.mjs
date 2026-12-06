#!/usr/bin/env node
// Writes out/icon/Bogen.ico (16 to 256 px, PNG images) and out/icon/Bogen-256.png from the mark drawn in code
// (src/main/icon.ts). Any OS: no browser, no image tool, no binary asset.
//
//   node scripts/make-icon.mjs

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { appRoot, outDir } from './lib.mjs';

// Node strips the types of this TypeScript file itself (Node 22.18 and later); it uses only erasable syntax.
const { icoFile, markPng } = await import(pathToFileURL(join(appRoot, 'src', 'main', 'icon.ts')).href);
const dir = join(outDir, 'icon');
mkdirSync(dir, { recursive: true });
writeFileSync(join(dir, 'Bogen.ico'), icoFile());
writeFileSync(join(dir, 'Bogen-256.png'), markPng(256));
process.stdout.write(`Wrote ${join(dir, 'Bogen.ico')} and Bogen-256.png\n`);
