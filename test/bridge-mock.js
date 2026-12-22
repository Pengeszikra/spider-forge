// @forge/bridge for test/host-browser.mjs: a macro on page 100 that the user may edit, nothing saved yet; saves are kept here
export const view = { getContext: async () => ({ moduleKey: 'spider-paint-macro', localId: 'mac-1', extension: { type: 'macro', content: { id: '100' }, isEditing: false } }) };
const saves = (globalThis.__saves ??= []);
export const invoke = async (name, p) => {
  if (name === 'open') return { canEdit: true, file: 'spider-mac-1.3draft', attachment: null };
  if (name === 'version') return saves.length ? { version: saves.length } : null;
  if (name === 'load') return saves.length ? { gz: saves.at(-1).data, version: saves.length } : null;
  if (name === 'save') return saves.push(p), { id: 'att1', version: saves.length };
  return true;
};
