// The electron-builder configuration of Bogen for Windows, as a pure function, so a test can validate exactly this
// object against electron-builder's own scheme.json (test/installer-config.test.ts) before a Windows runner builds it.
//
// Targets: the NSIS setup program and the portable zip. electron-builder 26 has no root `zip` options block (the third
// native CI run refused one: "unknown property 'zip'"); archive targets take the platform's `win.artifactName`, and
// `nsis.artifactName` overrides it for the setup program. So the two names stay:
//   Bogen-Setup-<version>-<arch>[-unsigned-dev].exe      (nsis.artifactName)
//   Bogen-<version>-<arch>-portable[-unsigned-dev].zip   (win.artifactName, used by the zip target)
// Only a development build is marked in the names (scripts/flavor.mjs): the public unsigned build and a signed
// release are both plain Bogen-Setup-<version>-<arch>.exe.
//
// The Store flavor builds the appx target instead (STORE_TARGETS): an MSIX-family package the Microsoft Store signs.
// Its identity (package name, publisher and publisher display name) comes from Partner Center and is passed in; the
// Store refuses a package whose identity differs from the one it reserved.

import { artifactSuffix } from './flavor.mjs';

/**
 * @param {{ runtime: { appId: string; productName: string; executableName: string; electron: { version: string } },
 *   output: string, buildResources: string, icon: string, release: boolean, sign?: (task: { path: string }) => Promise<void> }} o
 */
export function installerConfig(o) {
  const flavor = o.flavor ?? (o.release ? 'release' : 'dev');
  const suffix = artifactSuffix(flavor);
  return {
    appId: o.runtime.appId,
    productName: o.runtime.productName,
    executableName: o.runtime.executableName,
    copyright: 'Free and open source under GPL-3.0-or-later. See Help > Acknowledgements for all bundled components.',
    electronVersion: o.runtime.electron.version,
    npmRebuild: false,
    directories: { output: o.output, buildResources: o.buildResources },
    win: {
      icon: o.icon,
      // package.mjs already wrote the version resources, the icon and the fuses into Bogen.exe (and signed a release).
      signAndEditExecutable: false,
      // The portable zip's name; the setup program's comes from nsis.artifactName below.
      artifactName: `Bogen-\${version}-\${arch}-portable${suffix}.\${ext}`,
      ...(o.sign ? { signtoolOptions: { sign: o.sign } } : {}),
    },
    nsis: {
      oneClick: true,
      perMachine: false,
      allowElevation: false,
      createStartMenuShortcut: true,
      createDesktopShortcut: false,
      shortcutName: o.runtime.productName,
      uninstallDisplayName: o.runtime.productName,
      installerIcon: o.icon,
      uninstallerIcon: o.icon,
      deleteAppDataOnUninstall: false,
      runAfterFinish: true,
      differentialPackage: false,
      warningsAsErrors: true,
      artifactName: `Bogen-Setup-\${version}-\${arch}${suffix}.\${ext}`,
    },
    fileAssociations: [{ ext: 'bogen', name: 'Bogen design', description: 'Bogen design', role: 'Editor', icon: 'Bogen.ico' }],
    ...(flavor === 'store' ? { appx: appxConfig(o) } : {}),
  };
}

/**
 * The Store package. Full trust (the app starts its own server and your agent CLIs), per user, Windows 10 22H2 or later.
 * @param {{ runtime: { productName: string }, store?: { identityName: string; publisher: string; publisherDisplayName: string } }} o
 */
function appxConfig(o) {
  const store = o.store;
  if (!store?.identityName || !store.publisher || !store.publisherDisplayName) {
    throw new Error('The Store package needs its Partner Center identity: identityName, publisher (CN=…) and publisherDisplayName.');
  }
  if (!/^CN=/.test(store.publisher)) throw new Error('The Store publisher is a distinguished name such as CN=…, as Partner Center shows it.');
  return {
    identityName: store.identityName,
    publisher: store.publisher,
    publisherDisplayName: store.publisherDisplayName,
    applicationId: o.runtime.productName,
    displayName: o.runtime.productName,
    backgroundColor: 'transparent',
    languages: ['en-US'],
    minVersion: '10.0.19045.0',
    artifactName: 'Bogen-${version}-${arch}-store.${ext}',
  };
}

/** The targets: the setup program and the portable zip. */
export const INSTALLER_TARGETS = ['nsis', 'zip'];
/** The Store flavor's only target: the package uploaded to Partner Center. */
export const STORE_TARGETS = ['appx'];
