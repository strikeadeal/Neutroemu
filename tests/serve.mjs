// Static server for site/ under /Neutroemu/, like GitHub Pages (no custom headers).
// Usage: node tests/serve.mjs [port]. Also exported for the test runner.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'site');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.png': 'image/png', '.webmanifest': 'application/manifest+json', '.json': 'application/json' };

// `dir` may be a function, so a test can switch which build is served (an update).
export function serve(port = 8125, dir = root) {
  const server = http.createServer((req, res) => {
    const base = typeof dir === 'function' ? dir() : dir;
    // Offline: nothing comes from the network. (A 503 rather than a dropped connection, which
    // intermittently takes down this WebKit build's network process.)
    if (!base) { res.writeHead(503); return res.end(); }
    const u = new URL(req.url, 'http://x');
    if (!u.pathname.startsWith('/Neutroemu/')) { res.writeHead(404); return res.end(); }
    let f = path.join(base, decodeURIComponent(u.pathname.slice('/Neutroemu/'.length)));
    if (!f.startsWith(base)) { res.writeHead(403); return res.end(); }
    if (f.endsWith(path.sep) || f === base) f = path.join(f, 'index.html');
    fs.readFile(f, (err, data) => {
      if (err) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { 'content-type': TYPES[path.extname(f)] || 'application/octet-stream', 'cache-control': 'max-age=600' });
      res.end(data);
    });
  });
  return new Promise((r) => server.listen(port, () => r(server)));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = Number(process.argv[2] || 8125);
  await serve(port);
  console.log(`http://localhost:${port}/Neutroemu/`);
}
