// The backend of Spider Paint on Confluence.
//
// The macro: each Spider Paint macro keeps its scene as an attachment of its page, spider-<localId>.3draft.
// Every request runs as the user (asUser), so Confluence's own permissions decide: whoever can see the page can read
// the scene, whoever can edit the page can save it. The frontend and this function exchange the scene gzipped and in
// base64 (a resolver answer may be 5 MB, a request about 500 KB); a large scene goes up in parts, kept for a moment in
// the app's key-value store.
//
// Rovo: two actions for the Spider Paint modeller agent. spider-scene reads what a macro of the page shows,
// spider-build runs modelling steps (Spider Paint's headless modeller, src/modeller.js) on it and saves the result
// into the same attachment, which the macro then picks up.
import ResolverModule from '@forge/resolver';
import apiModule, { route } from '@forge/api';
import { kvs } from '@forge/kvs';
import { gunzipSync, gzipSync } from 'node:zlib';
import { createScene, MODEL_TOOLS } from './modeller.js';

// The Forge packages are CommonJS: as an ES module (package.json "type": "module") the default import may be the whole
// module.exports, with the real default under .default. Take whichever is there.
const Resolver = typeof ResolverModule === 'function' ? ResolverModule : ResolverModule.default;
const api = typeof apiModule.asUser === 'function' ? apiModule : apiModule.default;
const resolver = new Resolver();
const MAX_ANSWER = 4_800_000; // base64 characters (under the 5 MB answer limit)

const fileOf = (localId) => `spider-${String(localId).replace(/[^a-zA-Z0-9-]/g, '')}.3draft`;
const seenKey = (contentId, localId) => `macro:${String(contentId).replace(/[^a-zA-Z0-9-]/g, '')}:${String(localId).replace(/[^a-zA-Z0-9-]/g, '')}`;

// The macro a resolver call came from, from the server-side context (not from the payload: the frontend cannot point it elsewhere).
const where = (context) => {
  const contentId = context?.extension?.content?.id;
  const localId = context?.localId;
  if (!contentId || !localId) throw new Error('Spider Paint saves only from a macro on a page');
  return {
    contentId: String(contentId),
    localId: String(localId),
    file: fileOf(localId),
    editing: Boolean(context.extension.isEditing),
    kind: context.extension.content.type === 'blogpost' ? 'blogposts' : 'pages', // (the v2 API's path for it)
  };
};

const confluence = (path, init) => api.asUser().requestConfluence(path, init);

const fail = async (what, r) => {
  const text = await r.text().catch(() => '');
  throw new Error(`${what}: Confluence answered HTTP ${r.status}${text ? ` ${text.slice(0, 200)}` : ''}`);
};

// ---- the page's attachments (REST v2 to read: the v1 content and attachment-list reads answer 410 Gone on Confluence Cloud)

// Can this user change the page? (Then the scene too.) A page open in the editor: yes.
const canEdit = async (w) => {
  if (w.editing) return true;
  const r = await confluence(route`/wiki/api/v2/${w.kind}/${w.contentId}/operations`);
  if (!r.ok) return false;
  const { operations = [] } = await r.json();
  return operations.some((o) => o.operation === 'update');
};

// The macro's attachment, or null
const attachment = async (w) => {
  const r = await confluence(route`/wiki/api/v2/${w.kind}/${w.contentId}/attachments?filename=${w.file}`);
  if (r.status === 404) return null;
  if (!r.ok) await fail('reading the attachment list', r);
  const a = (await r.json()).results?.find((x) => x.title === w.file);
  return a ? { id: a.id, version: a.version?.number ?? null, size: a.fileSize ?? null, when: a.version?.createdAt ?? null } : null;
};

// The attachment's bytes
const download = async (w, att) => {
  const r = await confluence(route`/wiki/rest/api/content/${w.contentId}/child/attachment/${att.id}/download`);
  if (!r.ok) await fail('downloading the scene', r);
  return Buffer.from(await r.arrayBuffer());
};

// Write the scene (bytes of a .3draft) as the macro's attachment: a new one, or a new version of it. Answers { id, version }.
const upload = async (w, scene, comment = 'Spider Paint scene') => {
  JSON.parse(scene.toString('utf8')); // only a readable scene goes onto the page
  const boundary = `spider${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`;
  const field = (name, value) => `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`;
  const body = Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${w.file}"\r\nContent-Type: application/json\r\n\r\n`),
    scene,
    Buffer.from(`\r\n${field('minorEdit', 'true')}${field('comment', comment)}--${boundary}--\r\n`),
  ]);
  const r = await confluence(route`/wiki/rest/api/content/${w.contentId}/child/attachment`, {
    method: 'PUT',
    headers: { 'X-Atlassian-Token': 'no-check', 'Content-Type': `multipart/form-data; boundary=${boundary}`, Accept: 'application/json' },
    body: body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength),
  });
  if (r.status === 403) throw new Error('you may not edit this page, so the scene cannot be saved');
  if (!r.ok) await fail('saving the scene', r);
  const j = await r.json();
  const a = j.results?.[0] ?? j;
  return { id: a.id, version: a.version?.number ?? null };
};

// ---- the macro (Custom UI resolver)

// What the macro needs to start: may this user edit, and is there a saved scene. It also notes that this macro exists
// on this page, so the Rovo actions can tell which of the ids in the page's body is the macro's own.
resolver.define('open', async ({ context }) => {
  const w = where(context);
  const [edit, att] = await Promise.all([canEdit(w), attachment(w)]);
  await kvs.set(seenKey(w.contentId, w.localId), { at: Date.now() }).catch(() => {});
  return { canEdit: edit, file: w.file, attachment: att };
});

// The saved scene's version (the macro asks now and then, to pick up what Rovo or another user saved)
resolver.define('version', async ({ context }) => {
  const att = await attachment(where(context));
  return att ? { version: att.version, when: att.when } : null;
});

// The saved scene: { gz: base64 of the gzipped .3draft, version } or null
resolver.define('load', async ({ context }) => {
  const w = where(context);
  const att = await attachment(w);
  if (!att) return null;
  const gz = gzipSync(await download(w, att)).toString('base64');
  if (gz.length > MAX_ANSWER) throw new Error(`the saved scene is too large to open here (${Math.round(gz.length / 1e6)} MB packed)`);
  return { gz, version: att.version };
});

// A part of a large scene on its way up
const partKey = (w, up, n) => `up:${w.localId}:${String(up).replace(/[^a-zA-Z0-9-]/g, '')}:${Number(n)}`;
resolver.define('put', async ({ context, payload }) => {
  const w = where(context);
  if (typeof payload?.data !== 'string') throw new Error('no data');
  await kvs.set(partKey(w, payload.upload, payload.n), payload.data);
  return true;
});

// Save: { data } (a small scene in one go) or { upload, parts } (the parts sent with put). Answers { id, version }.
resolver.define('save', async ({ context, payload }) => {
  const w = where(context);
  let b64 = typeof payload?.data === 'string' ? payload.data : '';
  if (!b64) {
    const parts = Number(payload?.parts);
    if (!Number.isInteger(parts) || parts < 1 || parts > 200) throw new Error('bad upload');
    const keys = Array.from({ length: parts }, (_, n) => partKey(w, payload.upload, n));
    const got = [];
    for (const key of keys) got.push(await kvs.get(key));
    await Promise.all(keys.map((key) => kvs.delete(key).catch(() => {})));
    if (got.some((x) => typeof x !== 'string')) throw new Error('a part of the scene did not arrive: save again');
    b64 = got.join('');
  }
  return upload(w, gunzipSync(Buffer.from(b64, 'base64')));
});

export const handler = resolver.getDefinitions();

// ---- Rovo actions

// The page the agent is on (from the action's context: inputs may be made up by the model, the context is not)
const pageOf = (payload) => {
  const c = payload?.context?.confluence ?? {};
  if (!c.contentId) throw new Error('open the Confluence page with the Spider Paint macro, and ask there');
  return { contentId: String(c.contentId), kind: /blog/i.test(String(c.resourceType ?? '')) ? 'blogposts' : 'pages' };
};

// The Spider Paint macros in the page's (published) body, in page order: [{ localId }]
const macrosOn = async (page) => {
  const r = await confluence(route`/wiki/api/v2/${page.kind}/${page.contentId}?body-format=atlas_doc_format`);
  if (!r.ok) await fail('reading the page', r);
  const j = await r.json();
  let doc = {};
  try {
    doc = JSON.parse(j.body?.atlas_doc_format?.value ?? '{}');
  } catch {}
  const found = [];
  const walk = (n) => {
    if (!n || typeof n !== 'object') return;
    if (/extension/i.test(String(n.type ?? '')) && String(n.attrs?.extensionKey ?? '').endsWith('spider-paint-macro')) found.push(n.attrs);
    for (const c of n.content ?? []) walk(c);
  };
  walk(doc);
  const macros = [];
  for (const a of found) {
    // a Forge macro carries two ids; the one its own context gets is the one the macro reported (open)
    const ids = [...new Set([a.parameters?.localId, a.localId].filter((x) => typeof x === 'string' && x))];
    let id = null;
    for (const c of ids) if (!id && (await kvs.get(seenKey(page.contentId, c)).catch(() => null))) id = c;
    macros.push({ localId: id ?? ids[0] });
  }
  return { title: j.title ?? '', macros };
};

// The macro an action works on: the n-th (from 1) on the page
const macroOf = async (payload) => {
  const page = pageOf(payload);
  const { title, macros } = await macrosOn(page);
  if (!macros.length) throw new Error('there is no Spider Paint macro in the published page: insert one (type /Spider Paint in the editor), publish the page, then ask again');
  const n = payload.macro === undefined || payload.macro === null || payload.macro === '' ? 1 : Number(payload.macro);
  if (!Number.isInteger(n) || n < 1 || n > macros.length) throw new Error(`macro: a number from 1 to ${macros.length} (the page has ${macros.length} Spider Paint macro${macros.length > 1 ? 's' : ''})`);
  const localId = macros[n - 1].localId;
  return { title, count: macros.length, n, w: { ...page, localId, file: fileOf(localId) } };
};

const brief = (x, max = 600) => {
  const t = typeof x === 'string' ? x : JSON.stringify(x);
  return t.length > max ? `${t.slice(0, max)}… (${t.length} characters)` : x;
};
const answer = (o) => JSON.stringify(o);
const failed = (e) => answer({ error: String(e?.message ?? e) });

// The scene of a macro, read into the modeller: { scene, base } (base: the saved file, or null)
const sceneOf = async (w, fresh) => {
  const scene = createScene();
  if (fresh) return { scene, base: null };
  const att = await attachment(w);
  if (!att) return { scene, base: null };
  const base = JSON.parse((await download(w, att)).toString('utf8'));
  const r = scene.call('import', { json: JSON.stringify(base) });
  if (r.isError) throw new Error(`the saved scene could not be read: ${r.text}`);
  return { scene, base, version: att.version };
};

// spider-scene: what the macro shows (objects with their bounding boxes, groups, joints)
export const rovoScene = async (payload) => {
  try {
    const { title, count, n, w } = await macroOf(payload);
    const { scene, base, version } = await sceneOf(w, false);
    const list = JSON.parse(scene.call('list', {}).text);
    const objects = list.objects ?? [];
    return answer({
      page: title,
      macro: n,
      macros_on_page: count,
      saved: Boolean(base),
      ...(version ? { version } : {}),
      objects: objects.length,
      scene_bounds: list.scene ?? null,
      list: objects.slice(0, 150),
      ...(objects.length > 150 ? { note: `the first 150 of ${objects.length} objects` } : {}),
      ...(list.groups ? { groups: brief(list.groups, 2000) } : {}),
      units: 'metres; Y is up; the ground is y = 0',
    });
  } catch (e) {
    return failed(e);
  }
};

// spider-build: run modelling steps on a macro's scene and save it to the page
export const rovoBuild = async (payload) => {
  try {
    let steps = payload.steps;
    if (typeof steps === 'string') {
      try {
        steps = JSON.parse(steps);
      } catch (e) {
        throw new Error(`steps: not valid JSON (${e.message}); give a JSON array of { "tool": "...", "args": { ... } }`);
      }
    }
    if (steps && !Array.isArray(steps) && Array.isArray(steps.steps)) steps = steps.steps;
    if (!Array.isArray(steps) || !steps.length) throw new Error('steps: a JSON array of { "tool": "...", "args": { ... } }');
    if (steps.length > 400) throw new Error('at most 400 steps in one call: build in batches');
    const fresh = payload.fresh === true || payload.fresh === 'true';

    const { title, count, n, w } = await macroOf(payload);
    const { scene, base } = await sceneOf(w, fresh);
    const results = steps.map((s, i) => {
      const tool = s?.tool;
      if (!MODEL_TOOLS.includes(tool)) return { step: i, tool, error: `not a modelling step (one of ${MODEL_TOOLS.join(', ')})` };
      const r = scene.call(tool, s.args ?? {});
      if (r.isError) return { step: i, tool, error: r.text };
      let out = r.text;
      try {
        out = JSON.parse(r.text);
      } catch {}
      return { step: i, tool, result: brief(out, tool === 'list' || tool === 'inspect' || tool === 'sense' ? 1500 : 300) };
    });
    const made = JSON.parse(scene.call('export', { compact: true }).text);
    // keep what the modeller does not own (the view, background, vehicle, the sky, metadata); merge the palettes
    let out = made;
    if (base) {
      const { objects: _o, prototypes: _p, joints: _j, vvSketch: _v, palette, format: _f, version: _ver, rev: _r, ...keep } = base;
      const pal = new Map((palette ?? []).map((m) => [m.name, m]));
      for (const m of made.palette ?? []) pal.set(m.name, m);
      out = { ...keep, ...made, ...(pal.size ? { palette: [...pal.values()] } : {}) };
    }
    out.name ??= 'spider-paint';
    const saved = await upload(w, Buffer.from(JSON.stringify(out)), 'Spider Paint scene (Rovo)');
    const bad = results.filter((r) => r.error);
    return answer({
      page: title,
      macro: n,
      macros_on_page: count,
      objects: (made.objects ?? []).length,
      steps_run: results.length,
      steps_failed: bad.length,
      ...(bad.length ? { failures: bad.slice(0, 20) } : {}),
      results: results.filter((r) => !r.error).slice(0, 60),
      saved_version: saved.version,
      note: 'Saved to the page. The Spider Paint macro shows it within a few seconds (it reloads by itself unless someone has unsaved edits in it).',
    });
  } catch (e) {
    return failed(e);
  }
};
