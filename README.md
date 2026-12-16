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

## What is not wired yet

The scene is not saved into Confluence: it lives in the browser's storage, as on the web. No Rovo, no MCP.
