// The macro's host (host/host.js) keeps unsaved edits in the browser: after a reload a "restore unsaved edits" button
// brings them back; saving drops the kept copy. Runs on static/spider (npm run build first) with a mocked @forge/bridge.
//   node test/host-browser.mjs
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join, dirname, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const esbuild = await import('esbuild');
const host = (await esbuild.build({ entryPoints: [join(root, 'host', 'host.js')], bundle: true, write: false, format: 'iife', logLevel: 'warning',
  plugins: [{ name: 'bridge', setup: (b) => b.onResolve({ filter: /^@forge\/bridge$/ }, () => ({ path: join(root, 'test', 'bridge-mock.js') })) }] })).outputFiles[0].text;
const dir = join(root, 'static', 'spider');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.svg': 'image/svg+xml', '.md': 'text/markdown' };
const server = createServer(async (req, res) => {
  const p = decodeURIComponent(new URL(req.url, 'http://x').pathname).replace(/^\/+/, '') || 'index.html';
  if (p === 'host.js') return res.writeHead(200, { 'content-type': 'text/javascript' }).end(host);
  try {
    res.writeHead(200, { 'content-type': TYPES[extname(p)] ?? 'application/octet-stream' }).end(await readFile(join(dir, p)));
  } catch {
    res.writeHead(404).end();
  }
}).listen(0);
let chromium;
try {
  ({ chromium } = createRequire(import.meta.url)(process.env.NODE_PATH ? join(process.env.NODE_PATH, 'playwright') : 'playwright'));
} catch {
  console.log('host-browser: playwright is missing, skipped');
  process.exit(0);
}
const browser = await chromium.launch({ args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1000, height: 640 } });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
const url = `http://127.0.0.1:${server.address().port}/index.html?empty`;
const open = async () => {
  await page.goto(url);
  await page.waitForFunction(() => globalThis.__spiderApp && !globalThis.__spiderApp.busy() && document.querySelector('#spiderHost .st')?.textContent, null, { timeout: 40000 });
  await page.waitForTimeout(800);
};
const text = () => page.evaluate(() => [...document.querySelectorAll('#spiderHost button:not([hidden]), #spiderHost .st')].map((e) => e.textContent));
await open();
const before = await page.evaluate(() => globalThis.__spiderApp.objects());
await page.mouse.move(500, 320);
await page.keyboard.press('m'); // a prism
await page.waitForTimeout(600);
await page.keyboard.press('Escape');
const made = await page.evaluate(() => globalThis.__spiderApp.objects());
assert.ok(made > before, `M made an object (${before} -> ${made})`);
await page.waitForTimeout(5500); // the draft is kept every 4 s
await open(); // a reload: the edit is gone from the program, the draft is offered
assert.equal(await page.evaluate(() => globalThis.__spiderApp.objects()), before, 'a reload starts over');
assert.ok((await text()).some((t) => /^restore unsaved edits/.test(t)), `the restore button (${await text()})`);
if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}-1.png`, clip: { x: 0, y: 60, width: 520, height: 200 } });
await page.click('#spiderHost button:has-text("restore unsaved edits")');
await page.waitForFunction((n) => globalThis.__spiderApp.objects() === n, made, { timeout: 15000 });
await page.waitForFunction(() => /save to page to keep it/.test(document.querySelector('#spiderHost .st').textContent), null, { timeout: 15000 });
assert.equal(await page.evaluate(() => document.querySelector('#spiderHost button').classList.contains('dirty')), true, 'restored = unsaved');
if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}-2.png`, clip: { x: 0, y: 60, width: 520, height: 200 } });
await page.click('#spiderHost button:has-text("save to page")');
await page.waitForFunction(() => /saved/.test(document.querySelector('#spiderHost .st').textContent), null, { timeout: 15000 });
await page.waitForTimeout(500);
assert.equal(await page.evaluate(() => localStorage.getItem('spider-draft:100:mac-1')), null, 'saving drops the kept draft');
// someone else (Rovo) saves a newer version, nothing edited here: it is loaded by itself, no "load the page version" offer
await page.evaluate(async () => {
  const app = globalThis.__spiderApp;
  const f = app.sceneFile('spider-paint');
  f.objects = f.objects.slice(0, 1); // a different scene: one object
  const gz = btoa(String.fromCharCode(...new Uint8Array(await new Response(new Blob([JSON.stringify(f)]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer())));
  globalThis.__saves.push({ data: gz });
});
await page.waitForFunction(() => /updated from the page/.test(document.querySelector('#spiderHost .st').textContent), null, { timeout: 15000 });
assert.equal(await page.evaluate(() => globalThis.__spiderApp.objects()), 1, 'the newer version is on screen');
await page.waitForTimeout(6000); // the next version checks: nothing to offer
assert.ok(!(await text()).some((t) => /load the page version/.test(t)), `no offer (${await text()})`);
assert.equal(await page.evaluate(() => document.querySelector('#spiderHost button').classList.contains('dirty')), false, 'not dirty after loading');
assert.deepEqual(errors, []);
await browser.close();
server.close();
console.log('host drafts: OK');
