#!/usr/bin/env node
// Builds apps/windows/native/bogen-job.c into out/native/bogen-job.exe, the Job Object helper the app runs its server
// under (and the server its agent runs).
//
//   node scripts/build-native.mjs              Windows: MSVC (cl.exe from the Visual Studio Build Tools found by vswhere)
//   node scripts/build-native.mjs --mingw      Linux: x86_64-w64-mingw32-gcc, a compile check only; the result is not
//                                              shipped and proves nothing about Windows behaviour
//
// MSVC flags: /W4 /WX (warnings are errors), /O2, /GS (stack cookies), /guard:cf (Control Flow Guard), /DYNAMICBASE and
// /NXCOMPAT (ASLR, DEP), /MT (static CRT: no VC++ redistributable needed), /utf-8. Only kernel32 and shell32 are linked.

import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { appRoot, fail, output, peInfo, run, system32, vcvarsEnvCommand } from './lib.mjs';

const { values } = parseArgs({ options: { mingw: { type: 'boolean' } } });
const source = join(appRoot, 'native', 'bogen-job.c');
const outDir = join(appRoot, 'out', 'native');
const exe = join(outDir, 'bogen-job.exe');
mkdirSync(outDir, { recursive: true });

if (values.mingw) {
  run('x86_64-w64-mingw32-gcc', ['-municode', '-O2', '-Wall', '-Wextra', '-Werror', '-Wl,--dynamicbase,--nxcompat', source, '-o', exe, '-lshell32']);
  process.stdout.write(`Compile check only (MinGW): ${exe} ${JSON.stringify(peInfo(readFileSync(exe)))}. Not shipped; Windows behaviour is tested natively.\n`);
  process.exit(0);
}

if (process.platform !== 'win32') fail('build-native builds the shipped helper on Windows (MSVC). On Linux, --mingw checks that it compiles.');

// Visual Studio or its Build Tools, found the documented way (vswhere is installed with every VS 2017+ installer).
const programFilesX86 = process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)';
const vswhere = join(programFilesX86, 'Microsoft Visual Studio', 'Installer', 'vswhere.exe');
let vs;
try {
  vs = output(vswhere, ['-latest', '-products', '*', '-requires', 'Microsoft.VisualStudio.Component.VC.Tools.x86.x64', '-property', 'installationPath']);
} catch {
  fail(`vswhere.exe was not found at ${vswhere}. Install the Visual Studio Build Tools with the "Desktop development with C++" workload.`);
}
if (!vs) fail('No Visual Studio installation with the C++ x64 tools was found.');
const vcvars = join(vs, 'VC', 'Auxiliary', 'Build', 'vcvars64.bat');

// The compiler environment from vcvars64.bat, read once through cmd.exe with one verbatim command line (lib.mjs
// vcvarsEnvCommand: a batch file needs cmd.exe, which does not read Node's \" escaping), then cl.exe is run directly,
// with no shell, with that environment. Build step only; nothing here takes user text.
const vcvarsCmd = vcvarsEnvCommand(system32('cmd.exe'), vcvars);
let dump;
try {
  dump = output(vcvarsCmd.file, vcvarsCmd.args, vcvarsCmd.options);
} catch (e) {
  fail(`Reading the MSVC environment from ${vcvars} failed: ${e.message}`);
}
const env = {};
for (const line of dump.split(/\r?\n/)) {
  const i = line.indexOf('=');
  if (i > 0) env[line.slice(0, i)] = line.slice(i + 1);
}
const pathKey = Object.keys(env).find((k) => k.toUpperCase() === 'PATH');
const cl = (env[pathKey] ?? '').split(';').map((d) => join(d, 'cl.exe')).find((p) => {
  try {
    return readFileSync(p).length > 0;
  } catch {
    return false;
  }
});
if (!cl) fail('cl.exe is not on the PATH vcvars64.bat sets.');
run(cl, ['/nologo', '/W4', '/WX', '/O2', '/GS', '/guard:cf', '/MT', '/utf-8', '/DUNICODE', '/D_UNICODE', `/Fo${join(outDir, 'bogen-job.obj')}`, `/Fe${exe}`, source,
  '/link', '/guard:cf', '/DYNAMICBASE', '/NXCOMPAT', '/SUBSYSTEM:CONSOLE', 'kernel32.lib', 'shell32.lib'], { env, cwd: outDir });
const info = peInfo(readFileSync(exe));
if (!info || info.machine !== 'x64' || info.subsystem !== 'console' || !info.aslr || !info.nx || !info.cfg) fail(`${exe} is not the expected x64 console PE with ASLR, DEP and CFG: ${JSON.stringify(info)}`);
process.stdout.write(`Built ${exe} ${JSON.stringify(info)}\n`);
