// After `vite build`: the page must work under the /app CSP (script-src 'self'; style-src 'self' + nonce).
import fs from 'node:fs';
import path from 'node:path';
const dist = path.resolve(import.meta.dirname, '../../src/dashboard/web-dist');
const html = fs.readFileSync(path.join(dist, 'index.html'), 'utf8');
const fail = (m) => { console.error('check-build: ' + m); process.exit(1); };
if (!html.includes('<meta name="svaraa-config" content="{}">')) fail('config placeholder missing');
if (/<script(?![^>]*\bsrc=)[^>]*>/.test(html)) fail('inline <script> in index.html');
if (/<style/.test(html) || /\sstyle="/.test(html)) fail('inline style in index.html');
const refs = [...html.matchAll(/(?:src|href)="([^"]+)"/g)].map((m) => m[1]);
for (const r of refs) {
  if (!r.startsWith('/app/assets/')) fail('asset outside /app/assets: ' + r);
  if (!/^[A-Za-z0-9._-]+$/.test(path.basename(r))) fail('asset name the server will refuse: ' + r);
  if (!fs.existsSync(path.join(dist, 'assets', path.basename(r)))) fail('missing ' + r);
}
for (const f of fs.readdirSync(path.join(dist, 'assets'))) {
  if (!/\.(js|css|svg|woff2|png)$/.test(f)) fail('asset type the server does not serve: ' + f);
}
const kb = fs.readdirSync(path.join(dist, 'assets')).reduce((s, f) => s + fs.statSync(path.join(dist, 'assets', f)).size, 0) / 1024;
console.log(`check-build: ok (${refs.length} assets referenced, ${Math.round(kb)} KB total)`);
