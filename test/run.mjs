// Runs test/e2e.mjs at both pixel ratios with its groups side by side, each in a
// browser and profile of its own:
//
//   node test/run.mjs [group...]
//
// PAGESNAP_DPR=2 runs that ratio alone; PAGESNAP_JOBS sets how many at once.
import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { availableParallelism } from 'node:os';

const test = new URL('./e2e.mjs', import.meta.url).pathname;
// Read from the test itself, so a new group cannot be left out here.
const groups = [...new Set([...(await readFile(test, 'utf8')).matchAll(/want\('(\w+)'\)/g)].map(([, name]) => name))];
const asked = process.argv.slice(2);
const unknown = asked.filter((name) => !groups.includes(name));
if (unknown.length) {
  console.error(`No group ${unknown.join(', ')}. There are: ${groups.join(', ')}`);
  process.exit(1);
}

const ratios = process.env.PAGESNAP_DPR ? [process.env.PAGESNAP_DPR] : ['2', '1.5'];
const queue = ratios.flatMap((dpr) => (asked.length ? asked : groups).map((group) => ({ dpr, group })));
// Each browser keeps about two cores busy; more at once slows every one of them.
const jobs = Number(process.env.PAGESNAP_JOBS) || Math.max(1, Math.floor(availableParallelism() / 2));
const started = Date.now();
const failed = [];

async function worker() {
  for (let next = queue.shift(); next; next = queue.shift()) {
    const { dpr, group } = next;
    const child = spawn(process.execPath, [test], { env: { ...process.env, PAGESNAP_DPR: dpr, PAGESNAP_ONLY: group }, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    child.stdout.on('data', (data) => { output += data; });
    child.stderr.on('data', (data) => { output += data; });
    const code = await new Promise((done) => child.on('close', done));
    // Whole, once done, so that two groups' lines never mix.
    console.log(`\n${group} at ${dpr}x\n${output.trimEnd()}`);
    if (code !== 0) failed.push(`${group} at ${dpr}x`);
  }
}
await Promise.all(Array.from({ length: jobs }, worker));

console.log(`\n${failed.length ? `failed: ${failed.join(', ')}` : 'every group passed'} in ${Math.round((Date.now() - started) / 1000)} s`);
process.exit(failed.length ? 1 : 0);
