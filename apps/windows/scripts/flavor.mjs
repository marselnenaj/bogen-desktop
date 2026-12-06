// How a build of Bogen for Windows reaches people. One word, given to build.mjs, package.mjs and installer.mjs.
//
//   dev       unsigned development build (CI, local): dev tools on, named -unsigned-dev, never updates itself
//   unsigned  the public download while there is no Authenticode signature: no updater, new versions on bogen.dev
//   release   Authenticode signed: needs BOGEN_WIN_SIGN (scripts/sign-config.mjs); the updater may install updates
//   store     the Microsoft Store package (MSIX): the Store signs and updates it; no updater of its own

export const FLAVORS = /** @type {const} */ (['dev', 'unsigned', 'release', 'store']);

/** @type {Record<typeof FLAVORS[number], string>} */
export const FLAVOR_WORDS = {
  dev: 'unsigned development',
  unsigned: 'unsigned public',
  release: 'signed release',
  store: 'Microsoft Store',
};

/** What resources\BUILD.txt says first. */
/** @type {Record<typeof FLAVORS[number], string>} */
export const BUILD_NOTES = {
  dev: 'UNSIGNED DEVELOPMENT BUILD: not a release, not Authenticode signed, never updates itself.',
  unsigned: 'Public build, not Authenticode signed yet. Check the download against SHA256SUMS.txt from bogen.dev or the GitHub release. It does not update itself; new versions are on https://bogen.dev/windows.',
  release: 'Signed release.',
  store: 'Microsoft Store package: signed and updated by the Microsoft Store.',
};

/**
 * The flavor from parsed arguments: `--flavor <word>`, or `--release` for `release`. Throws on anything else.
 * @param {{ flavor?: string; release?: boolean }} values
 * @returns {typeof FLAVORS[number]}
 */
export function flavorArg(values) {
  if (values.release && values.flavor && values.flavor !== 'release') throw new Error(`--release and --flavor ${values.flavor} disagree.`);
  const flavor = values.release ? 'release' : (values.flavor ?? 'dev');
  if (!FLAVORS.includes(/** @type {never} */ (flavor))) throw new Error(`--flavor must be one of ${FLAVORS.join(', ')}, not ${flavor}.`);
  return /** @type {typeof FLAVORS[number]} */ (flavor);
}

/** File name suffix of the setup program and zip: only a development build is marked in its name. */
export const artifactSuffix = (/** @type {string} */ flavor) => (flavor === 'dev' ? '-unsigned-dev' : '');
