// The process that starts bogen-job.exe, the way the app starts the backend: it passes its own pid as --parent.
// It writes the helper's pid to the report, waits until the tree is up, then leaves first: by exiting, or, with
// `crash`, by the test terminating it from outside.
import { spawn } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const [, , helper, report, mode] = process.argv;
const child = fileURLToPath(new URL('./tree-child.mjs', import.meta.url));
const h = spawn(helper, ['--parent', String(process.pid), '--', process.execPath, child, report, 'tree'], { stdio: 'ignore', windowsHide: true });
appendFileSync(report, `${JSON.stringify({ role: 'helper', pid: h.pid })}\n`);
const ready = () => readFileSync(report, 'utf8').includes('detached-grandchild');
const timer = setInterval(() => {
  if (!ready()) return;
  clearInterval(timer);
  appendFileSync(report, `${JSON.stringify({ role: 'parent-ready', pid: process.pid })}\n`);
  if (mode === 'exit') process.exit(0);
  // `crash`: wait to be terminated by the test.
}, 50);
