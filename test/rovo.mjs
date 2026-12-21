// The Rovo / MCP actions against an in-memory Confluence (test/forge-mock.js): read a scene saved by Spider Paint,
// build on it, nothing saved when nothing changed, undo, the page given by link (as an MCP tool, no page context).
//   node test/rovo.mjs        (after npm run build: it uses src/modeller.js)
import assert from 'node:assert/strict';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const esbuild = await import('esbuild');
const out = join(await mkdtemp(join(tmpdir(), 'forge-')), 'index.mjs');
const mock = join(root, 'test', 'forge-mock.js');
await esbuild.build({ entryPoints: [join(root, 'src', 'index.js')], outfile: out, bundle: true, format: 'esm', platform: 'node', external: ['node:*'], logLevel: 'warning',
  plugins: [{ name: 'forge-mock', setup: (b) => b.onResolve({ filter: /^@forge\// }, (a) => ({ path: a.path === '@forge/resolver' ? join(root, 'test', 'forge-resolver-mock.js') : mock })) }] });
const app = await import(out);
const { site } = await import(mock);
const { createScene } = await import(join(root, 'src', 'modeller.js'));

// a page with one Spider Paint macro, its scene saved by Spider Paint (the modeller's export: a box)
const s0 = createScene();
assert.ok(!s0.call('add_box', { name: 'table', size: [2, 0.8, 1], at: [0, 0.4, 0], mat: 'wood' }).isError);
const saved = JSON.parse(s0.call('export', { compact: true }).text);
const macro = { type: 'extension', attrs: { extensionKey: 'abc/def/static/spider-paint-macro', localId: 'node-1', parameters: { localId: 'mac-1' } } };
site.pages.set('100', { kind: 'pages', title: 'Demo', body: { type: 'doc', content: [{ type: 'paragraph' }, macro] }, attachments: new Map([['spider-mac-1.3draft', { id: 'att1', versions: [Buffer.from(JSON.stringify({ ...saved, view: { yaw: 10 }, background: '#123456' }))] }]]) });
const ctx = { context: { confluence: { contentId: '100', resourceType: 'page' } } };
const call = async (fn, p) => JSON.parse(await app[fn](p));

let r = await call('rovoScene', ctx);
assert.equal(r.error, undefined, r.error);
assert.equal(r.objects, 1);
assert.equal(r.list[0].name, 'table');
assert.equal(r.page_id, '100');

// build: two chairs (a prototype and an instance)
r = await call('rovoBuild', { ...ctx, steps: JSON.stringify([
  { tool: 'add_box', args: { name: 'chair', size: [0.45, 0.9, 0.45], at: [-1.4, 0.45, 0], mat: 'dark-wood' } },
  { tool: 'instance', args: { source: 'chair', name: 'chair', copies: [{ at: [1.4, 0, 0], rotate_y: 180 }] } },
]) });
assert.equal(r.error, undefined, r.error);
assert.equal(r.steps_failed, 0, JSON.stringify(r.failures));
assert.equal(r.saved_version, 2);
const att = site.pages.get('100').attachments.get('spider-mac-1.3draft');
const v2 = JSON.parse(att.versions[1].toString('utf8'));
assert.equal(v2.background, '#123456', 'what the modeller does not own stays');
assert.deepEqual(v2.view, { yaw: 10 });

// nothing changed: no new version
r = await call('rovoBuild', { ...ctx, steps: '[{"tool":"list","args":{}},{"tool":"remove","args":{"name":"nothing-here"}}]' });
assert.equal(r.saved_version, null);
assert.equal(r.steps_failed, 1);
assert.equal(att.versions.length, 2);

// undo: version 1 back as version 3
r = await call('rovoUndo', ctx);
assert.equal(r.error, undefined, r.error);
assert.equal(r.restored_version, 1);
assert.equal(r.saved_version, 3);
assert.equal(r.objects, 1);
assert.deepEqual(att.versions[2], att.versions[0]);

// as an MCP tool: no page in the context, the page by link; without one, a clear error
r = await call('rovoScene', { page: 'https://x.atlassian.net/wiki/spaces/DEMO/pages/100/Demo' });
assert.equal(r.error, undefined, r.error);
assert.equal(r.objects, 1);
r = await call('rovoScene', {});
assert.match(r.error, /which page/);
r = await call('rovoScene', { page: '999' });
assert.match(r.error, /no page 999/);

// a reader: the build is refused, nothing saved
site.canEdit = false;
r = await call('rovoBuild', { ...ctx, steps: '[{"tool":"add_box","args":{"name":"x","size":[1,1,1],"at":[0,0.5,4]}}]' });
assert.match(r.error, /may not edit/);
assert.equal(att.versions.length, 3);
console.log('rovo actions: OK');
