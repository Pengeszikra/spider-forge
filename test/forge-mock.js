// In-memory stand-ins for @forge/api and @forge/kvs (@forge/resolver: forge-resolver-mock.js): one Confluence site with pages, their bodies and
// versioned attachments. Only what src/index.js asks for. test/rovo.mjs bundles src/index.js against this file.
export const site = (globalThis.__forgeMockSite ??= { pages: new Map(), canEdit: true, calls: [] }); // (one site: the bundle has its own copy of this file)
const store = (globalThis.__forgeMockKvs ??= new Map());
export const kvs = { get: async (k) => store.get(k), set: async (k, v) => void store.set(k, v), delete: async (k) => void store.delete(k) };
export const route = (strings, ...vals) => strings.reduce((a, s, i) => a + s + (i < vals.length ? encodeURIComponent(String(vals[i])) : ''), '');
const json = (status, o) => ({ ok: status < 300, status, json: async () => o, text: async () => JSON.stringify(o), arrayBuffer: async () => Buffer.from(JSON.stringify(o)) });
const bytes = (b) => ({ ok: true, status: 200, arrayBuffer: async () => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength), text: async () => b.toString('utf8') });
const requestConfluence = async (path, init = {}) => {
  site.calls.push(`${init.method ?? 'GET'} ${path}`);
  const u = new URL(path, 'https://site.example');
  let m;
  if ((m = u.pathname.match(/^\/wiki\/api\/v2\/(pages|blogposts)\/(\d+)(\/.*)?$/))) {
    const page = site.pages.get(m[2]);
    if (!page || page.kind !== m[1]) return json(404, { message: 'not found' });
    if (!m[3]) return json(200, { id: m[2], title: page.title, body: { atlas_doc_format: { value: JSON.stringify(page.body) } } });
    if (m[3] === '/operations') return json(200, { operations: [{ operation: 'read' }, ...(site.canEdit ? [{ operation: 'update' }] : [])] });
    if (m[3] === '/attachments') {
      const name = u.searchParams.get('filename');
      const a = page.attachments.get(name);
      return json(200, { results: a ? [{ id: a.id, title: name, fileSize: a.versions.at(-1).length, version: { number: a.versions.length, createdAt: 'now' } }] : [] });
    }
  }
  if ((m = u.pathname.match(/^\/wiki\/rest\/api\/content\/(\d+)\/child\/attachment(?:\/([^/]+)\/download)?$/))) {
    const page = site.pages.get(m[1]);
    if (!page) return json(404, {});
    if (m[2]) {
      const a = [...page.attachments.values()].find((x) => x.id === m[2]);
      const v = u.searchParams.get('version');
      const b = a && (v ? a.versions[Number(v) - 1] : a.versions.at(-1));
      return b ? bytes(b) : json(404, {});
    }
    if (init.method === 'PUT') {
      if (!site.canEdit) return json(403, {});
      const body = Buffer.from(init.body);
      const text = body.toString('latin1');
      const name = text.match(/filename="([^"]+)"/)[1];
      const start = text.indexOf('\r\n\r\n') + 4;
      const boundary = init.headers['Content-Type'].split('boundary=')[1];
      const end = text.indexOf(`\r\n--${boundary}`, start);
      const file = body.subarray(start, end);
      let a = page.attachments.get(name);
      if (!a) page.attachments.set(name, (a = { id: `att${page.attachments.size + 1}`, versions: [] }));
      a.versions.push(Buffer.from(file));
      return json(200, { results: [{ id: a.id, version: { number: a.versions.length } }] });
    }
  }
  return json(404, { message: `mock: no route ${path}` });
};
const api = { asUser: () => ({ requestConfluence }) };
export default api;
