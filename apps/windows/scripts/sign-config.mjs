// How a release of Bogen for Windows is Authenticode signed, and the refusal when it cannot be. Pure: tests call it with
// any environment. Nothing here holds or fetches a credential; none is in this repository or its CI.
//
// Two ways, chosen by BOGEN_WIN_SIGN, both with signtool.exe from the Windows SDK, SHA-256 file digests and an RFC 3161
// timestamp:
//
//   certificate  An OV/EV code-signing certificate the owner already has, as a .pfx file plus its password:
//                  BOGEN_WIN_CERT_FILE      absolute path to the .pfx (on the signing machine, never committed)
//                  BOGEN_WIN_CERT_PASSWORD  its password (a CI secret or the signing machine's environment)
//                Hardware-token (EV) certificates sign with /sha1 <thumbprint> instead:
//                  BOGEN_WIN_CERT_SHA1      the certificate's thumbprint in the machine's store
//   azure        Azure Trusted Signing (Microsoft's managed signing service), through its signtool dlib:
//                  BOGEN_WIN_AZURE_DLIB     absolute path to Azure.CodeSigning.Dlib.dll
//                  BOGEN_WIN_AZURE_METADATA absolute path to the metadata.json naming endpoint, account and profile
//                and an Azure identity the dlib can use (DefaultAzureCredential: AZURE_TENANT_ID, AZURE_CLIENT_ID and a
//                federated or secret credential).
//
// BOGEN_WIN_TIMESTAMP overrides the timestamp server (default http://timestamp.acs.microsoft.com for Azure and
// http://timestamp.digicert.com otherwise; RFC 3161 timestamps are signed by the server, so plain HTTP is normal here).
// Without any of this a build is an unsigned development build: package.mjs refuses --release, and the app, the
// installer and the CI artifact say "unsigned development build".

const ABS = /^[A-Za-z]:\\[^"<>|?*\0]+$/;

export function signConfig(env = process.env) {
  const mode = env.BOGEN_WIN_SIGN;
  if (!mode) return { ok: false, reason: 'No signing is configured (BOGEN_WIN_SIGN is not set). This can only be an unsigned development build.' };
  const missing = (names) => names.filter((n) => !env[n]);
  if (mode === 'certificate') {
    if (env.BOGEN_WIN_CERT_SHA1) {
      if (!/^[0-9A-Fa-f]{40}$/.test(env.BOGEN_WIN_CERT_SHA1)) return { ok: false, reason: 'BOGEN_WIN_CERT_SHA1 must be a 40-digit certificate thumbprint.' };
      return { ok: true, mode, timestamp: env.BOGEN_WIN_TIMESTAMP || 'http://timestamp.digicert.com', signtoolArgs: ['/sha1', env.BOGEN_WIN_CERT_SHA1.toUpperCase()] };
    }
    const gone = missing(['BOGEN_WIN_CERT_FILE', 'BOGEN_WIN_CERT_PASSWORD']);
    if (gone.length) return { ok: false, reason: `Certificate signing needs ${gone.join(' and ')}.` };
    if (!ABS.test(env.BOGEN_WIN_CERT_FILE)) return { ok: false, reason: 'BOGEN_WIN_CERT_FILE must be an absolute path to a .pfx file.' };
    // The password reaches signtool through electron's signing libraries, never a log line; see redactArgs.
    return { ok: true, mode, timestamp: env.BOGEN_WIN_TIMESTAMP || 'http://timestamp.digicert.com', certificateFile: env.BOGEN_WIN_CERT_FILE, certificatePassword: env.BOGEN_WIN_CERT_PASSWORD };
  }
  if (mode === 'azure') {
    const gone = missing(['BOGEN_WIN_AZURE_DLIB', 'BOGEN_WIN_AZURE_METADATA']);
    if (gone.length) return { ok: false, reason: `Azure Trusted Signing needs ${gone.join(' and ')}.` };
    if (!ABS.test(env.BOGEN_WIN_AZURE_DLIB) || !ABS.test(env.BOGEN_WIN_AZURE_METADATA)) return { ok: false, reason: 'BOGEN_WIN_AZURE_DLIB and BOGEN_WIN_AZURE_METADATA must be absolute paths.' };
    return { ok: true, mode, timestamp: env.BOGEN_WIN_TIMESTAMP || 'http://timestamp.acs.microsoft.com', signtoolArgs: ['/dlib', env.BOGEN_WIN_AZURE_DLIB, '/dmdf', env.BOGEN_WIN_AZURE_METADATA] };
  }
  return { ok: false, reason: `BOGEN_WIN_SIGN must be "certificate" or "azure", not "${mode}".` };
}

/** @electron/windows-sign options (what @electron/packager's `windowsSign` takes) for a config. */
export function windowsSignOptions(config) {
  if (!config.ok) throw new Error(config.reason);
  const base = { hashes: ['sha256'], timestampServer: config.timestamp, description: 'Bogen' };
  if (config.certificateFile) return { ...base, certificateFile: config.certificateFile, certificatePassword: config.certificatePassword };
  // An array, so a path with spaces stays one argument.
  return { ...base, signWithParams: [...config.signtoolArgs, '/fd', 'sha256', '/tr', config.timestamp, '/td', 'sha256'] };
}

/** An argv safe to print: a password or secret value never appears. */
export function redactArgs(args) {
  return args.map((a, i) => (/^\/p$/i.test(args[i - 1] ?? '') ? '***' : a));
}
