# spider-forge

[Spider Paint](https://github.com/Pengeszikra/spider-paint) as an Atlassian Forge app for Confluence.

- **Macro** (`/Spider Paint` in the editor): the program inside a page.
- **Full page** (Apps → Spider Paint): the same program on its own page.

This repo holds only the Forge layer. The program is the `spider-paint` npm package; `scripts/build.mjs` copies it
into `static/spider` and changes what the Forge iframe needs (see the top of that file).

## First time

```sh
npm install -g @forge/cli
forge login
npm install
forge register          # writes this app's own id into manifest.yml (commit that)
npm run deploy          # builds static/spider, then forge deploy
forge install           # product: Confluence, then your site (xxx.atlassian.net)
```

## Later

```sh
npm run deploy                              # after any change
forge install --upgrade                     # only when manifest.yml permissions changed
npm run build -- --from ../spider-paint     # build from a local checkout instead of the npm package
npm run preview                             # the build under a Forge-like CSP at http://localhost:8790/
```

A new Spider Paint version: change the `spider-paint` version in `package.json`, `npm install`, `npm run deploy`.

## Saving and permissions

Each macro keeps its own scene as an attachment of its page, `spider-<macro id>.3draft`. Every request runs as the user,
so Confluence's own permissions decide:

- **can edit the page:** a *save to page* button (or Ctrl/Cmd+S) on the left; it turns red when there are unsaved changes.
  Each save is a new version of the attachment (a minor edit: no notifications), so earlier ones stay in the page's
  attachment history.
- **can only view the page:** Spider Paint's view-only mode: flying and looking round, no editing.

A macro with no saved scene starts the way Spider Paint starts on the web. A copied macro keeps its id, so the copy
opens the same scene. The full-page app (Apps → Spider Paint) saves nothing to Confluence.

How: `host/host.js` (in the iframe, bundled into `static/spider/host.js`) talks to `src/index.js` (the resolver).
The build adds a small API to the end of Spider Paint's `app.js` (`globalThis.__spiderApp`).

After changing `manifest.yml` permissions: `npm run deploy`, then `forge install --upgrade`.

## Not wired yet

No Rovo, no MCP.
