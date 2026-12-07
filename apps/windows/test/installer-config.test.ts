// The electron-builder configuration (scripts/installer-config.mjs) checked against electron-builder's own schema,
// with the same ajv options electron-builder uses (app-builder-lib out/util/config/schemaValidator.js), so a config
// error shows up here and not first on a Windows runner (the third native CI run failed on a root `zip` block).
//
// The schema is apps/windows/node_modules/app-builder-lib/scheme.json where it is installed (CI), or the file named by
// BOGEN_ELECTRON_BUILDER_SCHEME (an unpacked app-builder-lib 26.18.0 checked against package-lock.json's integrity).
// Without either, the schema cases are skipped by name; the naming contract still runs.

import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { INSTALLER_TARGETS, STORE_TARGETS, installerConfig } from '../scripts/installer-config.mjs';
import { artifactSuffix, BUILD_NOTES, flavorArg } from '../scripts/flavor.mjs';
import runtime from '../runtime.json' with { type: 'json' };

// fileURLToPath, not URL.pathname: the path must be right on Windows (drive letter, encoded spaces).
const installed = fileURLToPath(new URL('../node_modules/app-builder-lib/scheme.json', import.meta.url));
const schemePath = process.env.BOGEN_ELECTRON_BUILDER_SCHEME ?? (existsSync(installed) ? installed : '');
/** On CI the schema validation is required: apps/windows is installed there, so a missing schema is a failure. */
const ON_CI = process.env.CI === 'true' || process.env.GITHUB_ACTIONS === 'true';
const base = { runtime, output: 'C:\\b\\release\\dev\\x64\\installer', buildResources: 'C:\\b\\out\\icon', icon: 'C:\\b\\out\\icon\\Bogen.ico' };

function validator(): (data: unknown) => { ok: boolean; errors: string[] } {
  const schema = JSON.parse(readFileSync(schemePath, 'utf8'));
  // ajv as electron-builder resolves it, next to the schema; else the repository's.
  let Ajv: { default?: unknown } & (new (o: object) => { compile(s: object): ((d: unknown) => boolean) & { errors?: { instancePath: string; message?: string; params?: unknown }[] | null } });
  try {
    Ajv = createRequire(schemePath)('ajv');
  } catch {
    Ajv = createRequire(import.meta.url)('ajv');
  }
  const Ctor = ((Ajv as { default?: typeof Ajv }).default ?? Ajv) as typeof Ajv;
  const validate = new Ctor({ allErrors: true, verbose: true, coerceTypes: true, strict: false }).compile(schema);
  return (data) => {
    // The object as electron-builder gets it (functions included); every call passes a freshly built config.
    const ok = validate(data);
    return { ok, errors: (validate.errors ?? []).map((e) => `${e.instancePath || '(root)'} ${e.message} ${JSON.stringify(e.params)}`) };
  };
}

describe('the installer configuration', () => {
  it('keeps the NSIS per-user setup and the portable zip, with their names', () => {
    expect(INSTALLER_TARGETS).toEqual(['nsis', 'zip']);
    const dev = installerConfig({ ...base, release: false });
    expect(dev).not.toHaveProperty('zip');
    expect(dev.nsis).toMatchObject({ oneClick: true, perMachine: false, allowElevation: false, createStartMenuShortcut: true, deleteAppDataOnUninstall: false, artifactName: 'Bogen-Setup-${version}-${arch}-unsigned-dev.${ext}' });
    expect(dev.win).toMatchObject({ signAndEditExecutable: false, artifactName: 'Bogen-${version}-${arch}-portable-unsigned-dev.${ext}' });
    expect(dev.win).not.toHaveProperty('signtoolOptions');
    const rel = installerConfig({ ...base, release: true, sign: async () => {} });
    expect(rel.nsis.artifactName).toBe('Bogen-Setup-${version}-${arch}.${ext}');
    expect(rel.win.artifactName).toBe('Bogen-${version}-${arch}-portable.${ext}');
    expect(typeof (rel.win.signtoolOptions as { sign: unknown }).sign).toBe('function');
  });

  it('names only a development build as such: the public unsigned build has the plain release names', () => {
    const pub = installerConfig({ ...base, flavor: 'unsigned' });
    expect(pub.nsis.artifactName).toBe('Bogen-Setup-${version}-${arch}.${ext}');
    expect(pub.win.artifactName).toBe('Bogen-${version}-${arch}-portable.${ext}');
    expect(pub.win).not.toHaveProperty('signtoolOptions');
    expect(pub).not.toHaveProperty('appx');
    expect(artifactSuffix('dev')).toBe('-unsigned-dev');
    expect(artifactSuffix('unsigned')).toBe('');
  });

  it('reads the flavor from the arguments and refuses anything else', () => {
    expect(flavorArg({})).toBe('dev');
    expect(flavorArg({ release: true })).toBe('release');
    expect(flavorArg({ flavor: 'unsigned' })).toBe('unsigned');
    expect(() => flavorArg({ flavor: 'beta' })).toThrow(/one of/);
    expect(() => flavorArg({ flavor: 'store', release: true })).toThrow(/disagree/);
    expect(BUILD_NOTES.unsigned).toMatch(/not Authenticode signed/);
    expect(BUILD_NOTES.dev.startsWith('UNSIGNED DEVELOPMENT BUILD')).toBe(true);
  });

  it('makes the Store package only with the identity Partner Center reserved', () => {
    expect(STORE_TARGETS).toEqual(['appx']);
    expect(() => installerConfig({ ...base, flavor: 'store' })).toThrow(/Partner Center identity/);
    expect(() => installerConfig({ ...base, flavor: 'store', store: { identityName: 'X.Bogen', publisher: 'Bogen', publisherDisplayName: 'Bogen' } })).toThrow(/CN=/);
    const cfg = installerConfig({ ...base, flavor: 'store', store: { identityName: '12345Example.Bogen', publisher: 'CN=00000000-0000-0000-0000-000000000000', publisherDisplayName: 'Example' } });
    expect(cfg.appx).toMatchObject({ identityName: '12345Example.Bogen', publisher: 'CN=00000000-0000-0000-0000-000000000000', applicationId: 'Bogen', minVersion: '10.0.19045.0' });
  });

  it.runIf(ON_CI)('on CI, electron-builder\'s schema is there to validate against', () => {
    expect(schemePath, `no scheme.json at ${installed}: install apps/windows (npm ci) or set BOGEN_ELECTRON_BUILDER_SCHEME`).not.toBe('');
    expect(existsSync(schemePath)).toBe(true);
  });

  it.runIf(Boolean(schemePath))('is valid under electron-builder\'s own schema, for every flavor', () => {
    const check = validator();
    const store = { identityName: '12345Example.Bogen', publisher: 'CN=00000000-0000-0000-0000-000000000000', publisherDisplayName: 'Example' };
    for (const config of [installerConfig({ ...base, release: false }), installerConfig({ ...base, flavor: 'unsigned' }), installerConfig({ ...base, release: true, sign: async () => {} }), installerConfig({ ...base, flavor: 'store', store })]) {
      const r = check(config);
      expect(r.errors).toEqual([]);
      expect(r.ok).toBe(true);
    }
  });

  it.runIf(Boolean(schemePath))('the same validator refuses what the third CI run refused: a root zip block', () => {
    const r = validator()({ ...installerConfig({ ...base, release: false }), zip: { artifactName: 'x.${ext}' } });
    expect(r.ok).toBe(false);
    expect(r.errors.join('\n')).toMatch(/zip/);
  });
});
