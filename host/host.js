// The Confluence side of Spider Paint inside the macro's iframe (bundled to static/spider/host.js by scripts/build.mjs).
//
// The program hands over a small API when it is up (globalThis.__spiderApp, added to app.js by the build). This file:
//   - asks the backend (src/index.js) whether this user may edit the page and whether the macro has a saved scene;
//   - opens the saved scene, or leaves the program's own start when there is none;
//   - without edit permission: the program's view-only mode (look round, nothing to change);
//   - with it: a "save" button (to the page) (and Ctrl/Cmd+S) that writes the scene to the page as spider-<id>.3draft.
// Outside a page macro (the full-page app, or a plain browser) it does nothing.
import { invoke, view } from '@forge/bridge';

const BUILD = typeof __BUILD__ === 'string' ? __BUILD__ : 'dev';
const CHUNK = 200_000; // base64 characters per request: a resolver request may be about 500 KB, a stored part at most 240 KiB

const appReady = new Promise((resolve) => {
  globalThis.__spiderHost = { ready: resolve };
  if (globalThis.__spiderApp) resolve(globalThis.__spiderApp);
});

const toB64 = (buf) => {
  const bytes = new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
};
const fromB64 = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
const gzip = async (text) => toB64(await new Response(new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer());
const gunzip = async (b64) => new Response(new Blob([fromB64(b64)]).stream().pipeThrough(new DecompressionStream('gzip'))).text();
const errText = (e) => String(e?.message ?? e).replace(/^Error:\s*/, '').slice(0, 160);
const clock = () => new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

// ---- the bar: in the bottom strip of the view, at its left (the readouts move to the right): small, as they are, so nothing
// of the program is covered (its HUD, the edit keys)
const css = `
#spiderHost{position:fixed;left:10px;bottom:max(2px, env(safe-area-inset-bottom, 0px));z-index:8;display:flex;flex-direction:row;align-items:baseline;gap:10px;
  font:600 10px/1.4 var(--font-mono, ui-monospace, Menlo, monospace);letter-spacing:.08em;text-transform:uppercase;color:var(--hudInk, #f2ead3);pointer-events:none;
  max-width:calc(100vw - 20px);white-space:nowrap}
#spiderHost .keys{display:flex;gap:2px;pointer-events:auto}
#spiderHost .keys:not(:has(button:not([hidden]))){display:none}
#spiderHost button{font:inherit;letter-spacing:inherit;text-transform:inherit;color:inherit;background:none;border:0;border-radius:5px;padding:2px 6px;
  cursor:pointer;-webkit-tap-highlight-color:transparent;box-shadow:inset 0 0 0 1px color-mix(in srgb, currentColor 30%, transparent) !important}
#spiderHost button:hover{background:color-mix(in srgb, currentColor 14%, transparent)}
#spiderHost button:active{background:color-mix(in srgb, currentColor 22%, transparent)}
#spiderHost button:disabled{opacity:.5;cursor:default}
#spiderHost button.dirty{color:var(--red, #f1481c);box-shadow:inset 0 0 0 1px var(--red, #f1481c) !important}
#spiderHost .st{font-weight:500;opacity:.7;overflow:hidden;text-overflow:ellipsis;min-width:0}
footer.console .read{left:auto !important;right:10px !important;transform:none !important;max-width:calc(100vw - 340px) !important}`;
let bar, keys, button, statusEl;
const makeBar = () => {
  const style = document.createElement('style');
  style.textContent = css;
  bar = Object.assign(document.createElement('div'), { id: 'spiderHost' });
  button = Object.assign(document.createElement('button'), { type: 'button', textContent: 'save', hidden: true, title: 'Save this scene to the page (Ctrl+S)' });
  statusEl = Object.assign(document.createElement('div'), { className: 'st' });
  keys = Object.assign(document.createElement('div'), { className: 'keys' });
  keys.append(button);
  bar.append(keys, statusEl);
  document.head.append(style);
  document.body.append(bar);
};
const status = (text) => (statusEl.textContent = text);

async function start() {
  // A Custom UI page gets its context from Confluence; a page outside Forge never answers (the local preview).
  console.info(`[spider-forge] host ${BUILD}`);
  const ctx = await Promise.race([view.getContext(), new Promise((r) => setTimeout(() => r(null), 8000))]).catch((e) => (console.warn('[spider-forge] getContext failed', e), null));
  if (!ctx) return console.warn('[spider-forge] no Forge context (not inside Confluence?)');
  console.info('[spider-forge] context', { moduleKey: ctx.moduleKey, type: ctx.extension?.type, localId: ctx.localId, content: ctx.extension?.content, isEditing: ctx.extension?.isEditing });
  if (ctx.extension?.type && ctx.extension.type !== 'macro') return; // the full-page app: nothing to save to
  makeBar();
  if (!ctx.localId || !ctx.extension?.content?.id) return status(`cannot save here: no ${ctx.localId ? 'page id' : 'macro id'} in the context`);
  status('opening…');
  let info;
  try {
    info = await invoke('open');
  } catch (e) {
    return status(`could not reach the page: ${errText(e)}`);
  }
  const app = await appReady;
  for (let i = 0; i < 300 && app.busy(); i++) await new Promise((r) => setTimeout(r, 100)); // the program's own start first
  const canEdit = Boolean(info.canEdit);
  if (!canEdit) app.setViewOnly(true);

  let savedEdits = app.edits();
  let saved = false;
  // ---- unsaved edits kept in the browser (localStorage), so a reload, a crash or leaving the page does not lose them
  const draftKey = `spider-draft:${ctx.extension.content.id}:${ctx.localId}`;
  const draft = {
    get: () => {
      try {
        return JSON.parse(localStorage.getItem(draftKey) ?? 'null');
      } catch {
        return null;
      }
    },
    put: (d) => {
      try {
        localStorage.setItem(draftKey, JSON.stringify(d));
        return true;
      } catch {
        return false; // (full, or no storage in this frame)
      }
    },
    drop: () => {
      try {
        localStorage.removeItem(draftKey);
      } catch {}
    },
  };
  let version = null; // the attachment version on screen
  const settle = async () => {
    for (let i = 0; i < 300 && app.busy(); i++) await new Promise((r) => setTimeout(r, 100));
    // a loaded scene can still add to the undo history for a moment (derived meshes, instances): wait until it holds still,
    // so its own steps do not count as edits made here (else a newer page version is not loaded by itself)
    let n = app.edits();
    for (let i = 0, still = 0; i < 50 && still < 6; i++) {
      await new Promise((r) => setTimeout(r, 100));
      const m = app.edits();
      still = m === n && !app.busy() ? still + 1 : 0;
      n = m;
    }
  };
  // the page's scene into the program (at start, and when Rovo or someone else saved a newer one)
  const loadFromPage = async () => {
    const got = await invoke('load');
    if (!got) return false;
    await app.loadScene(JSON.parse(await gunzip(got.gz)));
    await settle();
    version = got.version;
    savedEdits = app.edits();
    saved = true;
    return true;
  };
  const found = canEdit ? draft.get() : null; // (read before anything here can overwrite it)
  if (info.attachment) {
    status('loading the scene…');
    try {
      await loadFromPage();
    } catch (e) {
      return status(`the saved scene could not be opened: ${errText(e)}`);
    }
  }
  const when = info.attachment?.when ? new Date(info.attachment.when).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' }) : null;
  let restored = false; // the scene on screen came from a kept draft: unsaved until saved
  const dirty = () => canEdit && (restored || app.edits() !== savedEdits); // edits here since the last load or save
  // ---- a newer version on the page (Rovo built something, or another user saved): reload it, unless there are edits here
  let loadNewer = null;
  let checking = false;
  setInterval(async () => {
    if (checking || saving || document.visibilityState !== 'visible') return;
    checking = true;
    try {
      const now = await invoke('version');
      if (now?.version && now.version !== version) {
        if (!dirty()) {
          status('a newer version on the page: loading…');
          await loadFromPage();
          draft.drop();
          status(`updated from the page ${clock()}`);
        } else if (loadNewer) {
          loadNewer.hidden = false;
          status('the page has a newer version');
        }
      }
    } catch {
    } finally {
      checking = false;
    }
  }, 5000);
  let saving = false;
  if (!canEdit) return status(saved ? 'view only' : 'view only · nothing saved here yet');
  status(saved ? `saved ${when ?? ''}`.trim() : 'not saved to the page yet');
  loadNewer = Object.assign(document.createElement('button'), { type: 'button', textContent: 'page version', hidden: true, title: 'Drop the edits here and load what is saved on the page' });
  keys.append(loadNewer);
  loadNewer.addEventListener('click', async () => {
    loadNewer.hidden = true;
    status('loading…');
    try {
      await loadFromPage();
      restored = false;
      draft.drop();
      status(`loaded from the page ${clock()}`);
    } catch (e) {
      status(`could not load: ${errText(e)}`);
    }
  });

  // ---- saving
  const save = async () => {
    if (saving) return;
    saving = true;
    button.disabled = true;
    status('saving…');
    try {
      const data = await gzip(JSON.stringify(app.sceneFile('spider-paint')));
      let res;
      if (data.length <= CHUNK) res = await invoke('save', { data });
      else {
        const upload = Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
        const parts = Math.ceil(data.length / CHUNK);
        for (let n = 0; n < parts; n++) {
          status(`saving… ${Math.round((n / parts) * 100)}%`);
          await invoke('put', { upload, n, data: data.slice(n * CHUNK, (n + 1) * CHUNK) });
        }
        res = await invoke('save', { upload, parts });
      }
      if (res?.version) version = res.version;
      if (loadNewer) loadNewer.hidden = true;
      savedEdits = app.edits();
      saved = true;
      restored = false;
      draft.drop();
      if (restoreBtn) restoreBtn.hidden = true;
      status(`saved ${clock()}`);
    } catch (e) {
      status(`not saved: ${errText(e)}`);
    } finally {
      saving = false;
      button.disabled = false;
      mark();
    }
  };
  // "changed since the last save": the program's undo history moved
  const mark = () => button.classList.toggle('dirty', dirty() || !saved);
  button.hidden = false;
  button.addEventListener('click', save);
  window.addEventListener(
    'keydown',
    (e) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 's') {
        e.preventDefault();
        e.stopPropagation();
        save();
      }
    },
    true,
  );
  setInterval(mark, 1000);
  mark();

  // keep the unsaved edits every few seconds; offer the ones a reload left behind
  let keptAt = -1;
  setInterval(async () => {
    if (saving || !dirty() || app.busy()) return;
    const n = app.edits();
    if (n === keptAt && !restored) return;
    try {
      const gz = await gzip(JSON.stringify(app.sceneFile('spider-paint')));
      if (gz.length < 4_000_000 && draft.put({ at: Date.now(), version, gz })) keptAt = n;
    } catch {}
  }, 4000);
  let restoreBtn = null;
  if (found?.gz) {
    const d = new Date(found.at);
    const at = d.toDateString() === new Date().toDateString() ? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : d.toLocaleString([], { dateStyle: 'short', timeStyle: 'short' });
    restoreBtn = Object.assign(document.createElement('button'), { type: 'button', textContent: `restore ${at}`, title: 'Edits made here that were never saved to the page: bring them back (then save to keep them)' });
    keys.append(restoreBtn);
    status(found.version && version && found.version !== version ? 'unsaved edits kept (the page is newer)' : 'unsaved edits kept');
    restoreBtn.addEventListener('click', async () => {
      restoreBtn.hidden = true;
      status('restoring…');
      try {
        await app.loadScene(JSON.parse(await gunzip(found.gz)));
        await settle();
        restored = true;
        mark();
        status('restored: save to keep it');
      } catch (e) {
        status(`could not restore: ${errText(e)}`);
      }
    });
  }
}

start();
