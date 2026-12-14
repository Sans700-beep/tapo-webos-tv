'use strict';
// Vista previa en el ordenador con cámaras simuladas: node test/dev.js
const P = { cloud: 4801, stream: 4802, control: 4803, api: 4804, web: 4800 };
Object.assign(process.env, {
  TAPO_CLOUD_URL: 'http://127.0.0.1:' + P.cloud, TAPO_STREAM_PORT: P.stream, TAPO_CONTROL_PORT: P.control,
  TAPO_TEST_HOSTS: JSON.stringify([{ ip: '127.0.0.1', mac: 'AABBCC000001', type: 'SMART.IPCAMERA' }, { ip: '::1', mac: '', type: 'SMART.IPCAMERA' }])
});
const http = require('http'), fs = require('fs'), path = require('path');
const fakes = require('./fakes');
fakes.startAll(P);
const token = 'prueba-local';
require('../service/lib/server').start(P.api, token);
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png' };
http.createServer((q, r) => {
  const u = new URL(q.url, 'http://x');
  if (u.pathname === '/log') { r.end(JSON.stringify(fakes.log)); return; }
  if (u.pathname === '/upload' && q.method === 'POST') { q.pipe(fs.createWriteStream(fakes.VIDEO)).on('finish', () => r.end('ok')); return; }
  if (u.pathname === '/') { r.writeHead(302, { Location: '/app/index.html?port=' + P.api + '&token=' + token }); r.end(); return; }
  const root = path.join(__dirname, '..'), f = path.normalize(path.join(root, u.pathname));
  if (!(f.startsWith(path.join(root, 'app') + path.sep) || f === path.join(__dirname, 'gen.html')) || !fs.existsSync(f)) { r.writeHead(404); r.end(); return; }
  r.writeHead(200, { 'Content-Type': TYPES[path.extname(f)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
  fs.createReadStream(f).pipe(r);
}).listen(P.web, '127.0.0.1', () => console.log('Listo: http://127.0.0.1:' + P.web));
