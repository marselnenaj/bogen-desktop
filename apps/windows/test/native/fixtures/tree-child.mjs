// Runs inside the job: reports its argv and one environment variable, then starts a grandchild normally and one
// `detached` (DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP on Windows, the usual way out of a process tree), and waits.
// Node built-ins only.
import { spawn } from 'node:child_process';
import { appendFileSync } from 'node:fs';

const [, , report, mode, ...rest] = process.argv;
const write = (o) => appendFileSync(report, `${JSON.stringify(o)}\n`);
write({ role: 'child', pid: process.pid, argv: rest, credential: process.env.BOGEN_TEST_CREDENTIAL ?? null });
if (mode === 'exit7') process.exit(7);
if (mode === 'stdin') {
  process.stdin.resume();
  process.stdin.on('end', () => {
    write({ role: 'child-stdin-end', pid: process.pid });
    process.exit(0);
  });
} else {
  const keep = "setInterval(() => {}, 1000)";
  const a = spawn(process.execPath, ['-e', keep], { stdio: 'ignore', windowsHide: true });
  const b = spawn(process.execPath, ['-e', keep], { stdio: 'ignore', windowsHide: true, detached: true });
  b.unref();
  write({ role: 'grandchild', pid: a.pid });
  write({ role: 'detached-grandchild', pid: b.pid });
  setInterval(() => {}, 1000);
}
