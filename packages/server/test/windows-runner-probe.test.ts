// The actual Windows probe/catalog path, through an npm-style .cmd shim. No provider or user config is used.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { expect, it } from 'vitest';
import { execOutput, RunnerProbes } from '../src/runner-probe.ts';
import { RunSettingsStore } from '../src/run-settings.ts';

it.runIf(process.platform === 'win32')('probes and lists OpenCode models through a real npm shim, without interpreting arguments as shell text', async () => {
  const home = mkdtempSync(join(tmpdir(), 'bogen probe Zoë '));
  try {
    const bin = join(home, 'CLI with spaces');
    mkdirSync(bin);
    const log = join(home, 'calls.jsonl');
    const root = resolve(import.meta.dirname, '../../..');
    const template = readFileSync(join(root, 'apps/windows/test/fixtures/offline-bin/claude.cmd'), 'utf8');
    writeFileSync(join(bin, 'opencode.cmd'), template.replaceAll('offline-cli.js', 'probe.cjs'));
    writeFileSync(join(bin, 'probe.cjs'), `const fs = require('node:fs');
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + '\\n');
if (args[0] === '--version') console.log('1.4.0');
else if (args[0] === '--help') console.log('Options: --pure');
else if (args[0] === 'run' && args[1] === '--help') console.log('Options: --format --agent');
else if (args[0] === 'models') console.log('anthropic/claude-sonnet-4-5');
else if (args[0] === '--echo') console.log(JSON.stringify(args.slice(1)));
else process.exitCode = 2;
`);
    // The planner must find Node itself, rather than asking cmd.exe to execute the shim.
    const env: NodeJS.ProcessEnv = { ...process.env, PATHEXT: '.EXE;.CMD;.BAT;.COM' };
    for (const key of Object.keys(env)) if (key.toUpperCase() === 'PATH') delete env[key];
    env.Path = `${bin};${dirname(process.execPath)}`;
    const probes = new RunnerProbes(() => env);
    const store = new RunSettingsStore(home, () => env, probes);
    const catalog = await store.catalog('opencode');
    expect(catalog.problem).toBeUndefined();
    expect(catalog.models.map((m) => m.id)).toEqual(['anthropic/claude-sonnet-4-5']);
    const hostile = 'design "x" & echo side-effect %PATH% ^&';
    const answer = await execOutput('opencode', ['--echo', hostile], { timeout: 8000, env });
    expect(JSON.parse(answer.stdout)).toEqual([hostile]);
    expect(readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line))).toEqual([
      ['--version'], ['--help'], ['run', '--help'], ['models'], ['--echo', hostile],
    ]);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
