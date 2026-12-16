// The backend of the macro: each Spider Paint macro keeps its scene as an attachment of its page,
// spider-<localId>.3draft. Every request runs as the user (asUser), so Confluence's own permissions decide:
// whoever can see the page can read the scene, whoever can edit the page can save it.
//
// Transfer: the frontend and this function exchange the scene gzipped and in base64 (a resolver answer may be 5 MB,
// a request about 500 KB). A large scene goes up in parts, kept for a moment in the app's key-value store.
import ResolverModule from '@forge/resolver';
import apiModule, { route } from '@forge/api';
import { kvs } from '@forge/kvs';
import { gunzipSync, gzipSync } from 'node:zlib';

// The Forge packages are CommonJS: as an ES module (package.json "type": "module") the default import may be the whole
// module.exports, with the real default under .default. Take whichever is there.
const Resolver = typeof ResolverModule === 'function' ? ResolverModule : ResolverModule.default;
const api = typeof apiModule.asUser === 'function' ? apiModule : apiModule.default;
const resolver = new Resolver();
const MAX_ANSWER = 4_800_000; // base64 characters (under the 5 MB answer limit)

// The macro this call came from, from the server-side context (not from the payload: the frontend cannot point it elsewhere).
const where = (context) => {
  const contentId = context?.extension?.content?.id;
  const localId = context?.localId;
  if (!contentId || !localId) throw new Error('Spider Paint saves only from a macro on a page');
  return {
    contentId: String(contentId),
    localId: String(localId),
    file: `spider-${String(localId).replace(/[^a-zA-Z0-9-]/g, '')}.3draft`,
    editing: Boolean(context.extension.isEditing),
    kind: context.extension.content.type === 'blogpost' ? 'blogposts' : 'pages', // (the v2 API's path for it)
  };
};

const confluence = (path, init) => api.asUser().requestConfluence(path, init);

const fail = async (what, r) => {
  const text = await r.text().catch(() => '');
  throw new Error(`${what}: Confluence answered HTTP ${r.status}${text ? ` ${text.slice(0, 200)}` : ''}`);
};

// Can this user change the page? (Then the scene too.) A page open in the editor: yes.
// (REST v2: the v1 content and attachment-list reads answer 410 Gone on Confluence Cloud.)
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

// What the macro needs to start: may this user edit, and is there a saved scene
resolver.define('open', async ({ context }) => {
  const w = where(context);
  const [edit, att] = await Promise.all([canEdit(w), attachment(w)]);
  return { canEdit: edit, file: w.file, attachment: att };
});

// The saved scene: { gz: base64 of the gzipped .3draft, version } or null
resolver.define('load', async ({ context }) => {
  const w = where(context);
  const att = await attachment(w);
  if (!att) return null;
  const r = await confluence(route`/wiki/rest/api/content/${w.contentId}/child/attachment/${att.id}/download`);
  if (!r.ok) await fail('downloading the scene', r);
  const gz = gzipSync(Buffer.from(await r.arrayBuffer())).toString('base64');
  if (gz.length > MAX_ANSWER) throw new Error(`the saved scene is too large to open here (${Math.round(gz.length / 1e6)} MB packed)`);
  return { gz, version: att.version };
});

// A part of a large scene on its way up
const partKey = (w, upload, n) => `up:${w.localId}:${String(upload).replace(/[^a-zA-Z0-9-]/g, '')}:${Number(n)}`;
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
  const scene = gunzipSync(Buffer.from(b64, 'base64'));
  JSON.parse(scene.toString('utf8')); // only a readable scene goes onto the page

  const boundary = `spider${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`;
  const field = (name, value) => `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`;
  const body = Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${w.file}"\r\nContent-Type: application/json\r\n\r\n`),
    scene,
    Buffer.from(`\r\n${field('minorEdit', 'true')}${field('comment', 'Spider Paint scene')}--${boundary}--\r\n`),
  ]);
  // PUT: creates the attachment, or adds a new version to it (the page's attachment history keeps the earlier ones)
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
});

export const handler = resolver.getDefinitions();
