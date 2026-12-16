#!/usr/bin/env node
// Builds static/spider: the spider-paint package as a Forge Custom UI resource.
//
//   node scripts/build.mjs [--from <spider-paint checkout>]
//
// The app comes from node_modules/spider-paint (or --from / SPIDER_PAINT_DIR for a local checkout) unchanged, except
// for what the Forge iframe needs:
//   - no inline <script>: the CSP only runs files, so each inline script becomes one (boot-*.js, app.js);
//   - .mjs files are renamed to .js (a host that does not know the .mjs type would refuse them as modules);
//   - /api/version is a file (api/version.json): there is no server behind a Custom UI resource;
//   - no web manifest and no service worker.
import { cp, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const fromArg = args.includes('--from') ? args[args.indexOf('--from') + 1] : process.env.SPIDER_PAINT_DIR;
const from = fromArg ?? join(root, 'node_modules', 'spider-paint');
const out = join(root, 'static', 'spider');

if (!existsSync(join(from, 'package.json'))) throw new Error(`no spider-paint at ${from}: run npm install, or pass --from <checkout>`);
const pkg = JSON.parse(await readFile(join(from, 'package.json'), 'utf8'));
if (pkg.name !== 'spider-paint') throw new Error(`${from} is ${pkg.name}, not spider-paint`);

await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
for (const item of ['index.html', 'favicon.svg', 'engine', 'src', 'models', 'help', 'icons', 'media']) {
  await cp(join(from, item), join(out, item), { recursive: true });
}

// A change this build relies on must be there exactly once; if spider-paint moved it, fail here and not in Confluence.
const once = (text, find, put, what) => {
  const n = text.split(find).length - 1;
  if (n !== 1) throw new Error(`${what}: expected one "${find}", found ${n} (spider-paint changed: update scripts/build.mjs)`);
  return text.replace(find, put);
};

// index.html: the inline scripts become files, in place and in order
let html = await readFile(join(out, 'index.html'), 'utf8');
const scripts = new Map();
html = html.replace(/<script(\s[^>]*)?>([\s\S]*?)<\/script>/g, (all, attrs = '', body) => {
  if (/\bsrc\s*=/.test(attrs)) return all;
  const name = /type\s*=\s*["']module["']/.test(attrs) ? 'app.js' : `boot-${[...scripts.keys()].filter((k) => k.startsWith('boot')).length + 1}.js`;
  if (scripts.has(name)) throw new Error(`index.html has a second inline module script: scripts/build.mjs names only one`);
  scripts.set(name, body);
  return `<script${attrs} src="./${name}"></script>`;
});
if (!scripts.has('app.js')) throw new Error('index.html has no inline module script (spider-paint changed: update scripts/build.mjs)');
html = once(html, '<link rel="manifest" href="manifest.webmanifest">', '', 'web manifest link');
scripts.set('app.js', once(scripts.get('app.js'), "fetch('/api/version'", "fetch('./api/version.json'", 'version request'));
scripts.set('app.js', once(scripts.get('app.js'), "navigator.serviceWorker.register('sw.js')", 'Promise.resolve()', 'service worker'));

// The program's API for host/host.js (saving to and loading from the page). The names are the program's own top-level
// ones: if one is gone, spider-paint changed and the build stops here.
const app = scripts.get('app.js');
for (const name of ['sceneFile', 'loadScene', 'setViewOnly', 'sceneNote', 'allObjects', 'history', 'loading']) {
  if (!new RegExp(`^    (const|let) ${name}\\b`, 'm').test(app)) throw new Error(`app.js has no top-level ${name} (spider-paint changed: update scripts/build.mjs)`);
}
scripts.set('app.js', `${app}
    // ---- added by spider-forge (scripts/build.mjs): the API of host.js
    globalThis.__spiderApp = {
      sceneFile: (name) => sceneFile(name),
      loadScene: (data) => loadScene(data, true),
      setViewOnly: (on) => setViewOnly(on),
      note: (text) => sceneNote(text),
      busy: () => loading > 0,
      edits: () => history.length,
      objects: () => allObjects().filter((o) => !o.temp).length,
    };
    globalThis.__spiderHost?.ready(globalThis.__spiderApp);
`);
html = once(html, '<script type="module" src="./app.js"></script>', '<script src="./host.js"></script>\n  <script type="module" src="./app.js"></script>', 'module script tag');
await writeFile(join(out, 'index.html'), html);
const esbuild = await import('esbuild');
await esbuild.build({ entryPoints: [join(root, 'host', 'host.js')], outfile: join(out, 'host.js'), bundle: true, format: 'iife', target: 'es2020', minify: true, legalComments: 'none', logLevel: 'warning', define: { __BUILD__: JSON.stringify(`${JSON.parse(await readFile(join(root, 'package.json'), 'utf8')).version} · ${new Date().toISOString().slice(0, 16)}`) } });
for (const [name, body] of scripts) await writeFile(join(out, name), body);

// /api/version as a file: the package version, and the commit when the source is a git checkout
let gitHash = null;
try { gitHash = execFileSync('git', ['-C', from, 'rev-parse', 'HEAD'], { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim(); } catch {}
if (!fromArg) gitHash = null; // node_modules is inside this repo: that commit would be spider-forge's, not spider-paint's
await mkdir(join(out, 'api'), { recursive: true });
await writeFile(join(out, 'api', 'version.json'), JSON.stringify({ name: pkg.name, version: pkg.version, gitHash }));

// .mjs -> .js, files and every quoted reference to them
const walk = async (dir) => (await Promise.all((await readdir(dir, { withFileTypes: true })).map((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)])))).flat();
let renamed = 0;
for (const file of await walk(out)) {
  if (!file.endsWith('.mjs')) continue;
  const to = file.replace(/\.mjs$/, '.js');
  if (existsSync(to)) throw new Error(`${relative(out, file)}: ${relative(out, to)} is already there`);
  await rename(file, to);
  renamed++;
}
for (const file of await walk(out)) {
  if (!/\.(js|html)$/.test(file)) continue;
  const text = await readFile(file, 'utf8');
  const next = text.replace(/\.mjs(?=['"`])/g, '.js');
  if (next !== text) await writeFile(file, next);
}

// ---- the Rovo side
// src/modeller.js: Spider Paint's headless modeller (its MCP server's scene), one file, so the Forge function needs no
// file access at run time
await esbuild.build({ entryPoints: [join(root, 'modeller', 'entry.js')], outfile: join(root, 'src', 'modeller.js'), bundle: true, format: 'esm', platform: 'node', target: 'node20', external: ['node:*'], legalComments: 'none', logLevel: 'warning', banner: { js: '// Generated by scripts/build.mjs from modeller/entry.js and the spider-paint package. Do not edit.' } });
// the skill's references: every step with its arguments (from the modeller itself), and Spider Paint's modelling guides
const refs = join(root, 'skills', 'spider-paint-modeller', 'references');
await rm(refs, { recursive: true, force: true });
await mkdir(refs, { recursive: true });
const { createScene, MODEL_TOOLS } = await import(`${join(root, 'src', 'modeller.js')}?${Date.now()}`);
const argLine = ([k, v]) => `- \`${k}\`${v.type ? ` (${Array.isArray(v.type) ? v.type.join(' | ') : v.type})` : v.oneOf ? ` (${v.oneOf.map((o) => o.type).join(' | ')})` : ''}${v.description ? `: ${v.description}` : ''}${v.enum ? ` One of: ${v.enum.join(', ')}.` : ''}`;
const steps = createScene().list().filter((t) => MODEL_TOOLS.includes(t.name));
await writeFile(join(refs, 'steps.md'), [
  '# Spider Paint modelling steps',
  '',
  `Each step is \`{ "tool": "<name>", "args": { ... } }\`. Generated from spider-paint ${pkg.version}.`,
  '',
  ...steps.flatMap((t) => [`## ${t.name}`, '', t.description, '', ...(Object.keys(t.inputSchema?.properties ?? {}).length ? [`Required: ${(t.inputSchema.required ?? []).join(', ') || 'nothing'}.`, '', ...Object.entries(t.inputSchema.properties).map(argLine), ''] : [])]),
].join('\n'));
const guides = join(from, 'plugins', 'spider-paint', 'skills');
let guideCount = 0;
for (const name of await readdir(guides)) {
  if (name === 'spider-paint') continue; // (the chat workshop's own skill: other tools)
  const text = await readFile(join(guides, name, 'SKILL.md'), 'utf8').catch(() => null);
  if (!text) continue;
  await writeFile(join(refs, `${name}.md`), text.replace(/^---[\s\S]*?---\s*/, ''));
  guideCount++;
}
console.log(`src/modeller.js and the skill's references: ${steps.length} steps, ${guideCount} modelling guides`);

const files = await walk(out);
console.log(`static/spider: spider-paint ${pkg.version}, ${files.length} files, ${scripts.size} scripts taken out of index.html, ${renamed} .mjs renamed`);
