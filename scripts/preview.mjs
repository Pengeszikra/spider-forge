#!/usr/bin/env node
// A local stand-in for the Forge iframe: static/spider served under a Content-Security-Policy like the one manifest.yml
// asks for, inside a sandboxed iframe of a page on another origin. What the browser console reports here as a CSP
// violation would fail in Confluence too. Not the real thing: only `forge deploy` shows that.
//
//   node scripts/preview.mjs        then open http://localhost:8790/
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { dirname, extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = join(dirname(fileURLToPath(import.meta.url)), '..', 'static', 'spider');
const APP = 8791;
const HOST = 8790;
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.md': 'text/markdown; charset=utf-8', '.3draft': 'application/json' };
const CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-eval' blob:",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com",
  "img-src 'self' data: blob:",
  "connect-src 'self' https://pengeszikra.github.io https://raw.githubusercontent.com",
  `frame-ancestors http://localhost:${HOST}`,
].join('; ');

createServer(async (req, res) => {
  const path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^([/\\])+/, '') || 'index.html';
  try {
    const body = await readFile(join(dir, path));
    res.writeHead(200, { 'content-type': TYPES[extname(path)] ?? 'application/octet-stream', 'content-security-policy': CSP, 'cache-control': 'no-store' });
    res.end(body);
  } catch {
    res.writeHead(404).end('not found');
  }
}).listen(APP);

const page = `<!doctype html><meta charset="utf-8"><title>spider-forge preview</title>
<style>body{margin:0;background:#f4f5f7;font:14px system-ui}main{max-width:1000px;margin:24px auto}iframe{width:100%;height:524px;border:0;display:block}</style>
<main><p>A Confluence page would go here. Below: the macro's iframe.</p>
<iframe src="http://localhost:${APP}/" sandbox="allow-downloads allow-forms allow-modals allow-pointer-lock allow-same-origin allow-scripts" allow="camera; clipboard-write; display-capture; fullscreen; microphone"></iframe></main>`;
createServer((req, res) => res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(page)).listen(HOST);
console.log(`preview: http://localhost:${HOST}/  (the app itself: http://localhost:${APP}/)`);
