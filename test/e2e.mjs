// Temporary: repeats one group beside another, to catch a failure seen once.
import { spawn } from 'node:child_process';
const run = (only) => new Promise((r) => { const c = spawn(process.execPath, [new URL('once.mjs', import.meta.url).pathname], { env: { ...process.env, PAGESNAP_ONLY: only } }); let o = ''; c.stdout.on('data', (d) => { o += d; }); c.stderr.on('data', (d) => { o += d; }); c.on('close', () => r(o)); });
const end = Date.now() + 8 * 60_000; let failed = 0; let n = 0;
const loop = async (names) => { for (let i = 0; Date.now() < end; i++) { const name = names[i % names.length]; const o = await run(name); n++; for (const l of o.split('\n')) if (/^(WHY|LATER|FAIL|Error)/.test(l)) console.log(name, l); if (/^(FAIL|Error)/m.test(o)) failed++; } };
await Promise.all([loop(['edit']), loop(['layouts', 'edit', 'pages'])]); console.log(`${n} runs, ${failed} failed`);
