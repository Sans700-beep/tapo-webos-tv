'use strict';
// Pruebas automáticas del servicio: node test/run.js
const P = { cloud: 4811, stream: 4812, control: 4813, rtsp: 4815 };
Object.assign(process.env, {
  TAPO_CLOUD_URL: 'http://127.0.0.1:' + P.cloud, TAPO_STREAM_PORT: P.stream, TAPO_CONTROL_PORT: P.control, TAPO_RTSP_PORT: P.rtsp,
  TAPO_TEST_HOSTS: JSON.stringify([{ ip: '127.0.0.1', mac: 'AABBCC000001' }, { ip: '::1', mac: '' }])
});
const assert = require('assert'), net = require('net'), fs = require('fs'), path = require('path');
const fakes = require('./fakes');
const { splitNals } = require('../service/lib/ts');
const { md5hex } = require('../service/lib/util');
const { state, start } = require('../service/lib/server');

// Cámara RTSP simulada
let goodAuth = 0;
net.createServer((s) => {
  let buf = '', seq = 1, ts = 0, timer;
  s.on('error', () => {}); s.on('close', () => clearInterval(timer));
  s.on('data', (d) => {
    buf += d.toString('latin1');
    let e;
    while ((e = buf.indexOf('\r\n\r\n')) >= 0) {
      const t = buf.slice(0, e); buf = buf.slice(e + 4);
      const [m, uri] = t.split(' '), cs = /CSeq: (\d+)/.exec(t)[1];
      const r = (c, x, b) => s.write('RTSP/1.0 ' + c + ' X\r\nCSeq: ' + cs + '\r\n' + (x || '') + (b ? 'Content-Length: ' + b.length + '\r\n' : '') + '\r\n' + (b || ''));
      const resp = (/response="(\w+)"/.exec(t) || [])[1];
      if (resp !== md5hex(md5hex('casa:cam:secreta') + ':n1:' + md5hex(m + ':' + uri))) { r(401, 'WWW-Authenticate: Digest realm="cam", nonce="n1"\r\n'); continue; }
      goodAuth++;
      if (m === 'DESCRIBE') r(200, 'Content-Base: ' + uri + '/\r\n', 'v=0\r\nm=video 0 RTP/AVP 96\r\na=rtpmap:96 H264/90000\r\na=control:track1\r\n');
      else if (m === 'SETUP') r(200, 'Session: 9;timeout=60\r\nTransport: RTP/AVP/TCP;unicast;interleaved=0-1\r\n');
      else r(200);
      if (m === 'PLAY') {
        const nals = splitNals(fs.readFileSync(fakes.VIDEO)).filter((n) => [1, 5, 7, 8].indexOf(n[0] & 31) >= 0);
        let i = 0;
        const rtp = (pl, mark) => { const h = Buffer.alloc(16); h[0] = 0x24; h.writeUInt16BE(pl.length + 12, 2); h[4] = 0x80; h[5] = 96 | (mark ? 0x80 : 0); h.writeUInt16BE(seq++ & 65535, 6); h.writeUInt32BE(ts >>> 0, 8); s.write(Buffer.concat([h, pl])); };
        timer = setInterval(() => {
          for (;;) {
            const n = nals[i++ % nals.length], vcl = (n[0] & 31) < 6;
            if (n.length < 1200) rtp(n, vcl);
            else for (let o = 1; o < n.length; o += 1200) rtp(Buffer.concat([Buffer.from([(n[0] & 0xe0) | 28, (o === 1 ? 0x80 : 0) | (o + 1200 >= n.length ? 0x40 : 0) | (n[0] & 31)]), n.slice(o, o + 1200)]), o + 1200 >= n.length);
            if (vcl) break;
          }
          ts += 6000;
        }, 30);
      }
    }
  });
}).listen(P.rtsp, '127.0.0.1');

(async () => {
  fakes.startAll(P);
  const { port, token } = await start(0);
  const raw = (p, b, t) => fetch('http://127.0.0.1:' + port + p, { method: 'POST', headers: { 'X-Token': t === undefined ? token : t }, body: JSON.stringify(b || {}) });
  const post = async (p, b) => (await raw(p, b)).json();
  const watch = async (id, ms) => {
    const c = new AbortController(); const r = await fetch('http://127.0.0.1:' + port + '/stream?id=' + id + '&q=hd', { headers: { 'X-Token': token }, signal: c.signal });
    const out = { n: {}, json: [] }; let buf = Buffer.alloc(0); setTimeout(() => c.abort(), ms);
    try { for await (const x of r.body) { buf = Buffer.concat([buf, x]); while (buf.length >= 5 && buf.length >= 5 + buf.readUInt32BE(0)) { const l = buf.readUInt32BE(0), t = buf[4]; out.n[t] = (out.n[t] || 0) + 1; if (t === 1) out.json.push(JSON.parse(buf.slice(5, 5 + l))); buf = buf.slice(5 + l); } } } catch (e) { /* fin */ }
    return out;
  };
  const test = async (name, f) => { await f(); console.log('ok   ' + name); };
  const login = (x) => post('/login', Object.assign({ email: fakes.EMAIL, password: fakes.PASS }, x));

  await test('sin clave interna no se puede usar', async () => assert.strictEqual((await raw('/devices', {}, 'x')).status, 403));
  await test('contraseña incorrecta', async () => assert.strictEqual((await login({ password: 'mala' })).error.code, 'credentials'));
  await test('verificación en dos pasos', async () => {
    const r = await login({ email: 'mfa@example.com' });
    assert.strictEqual(r.error.code, 'mfa');
    assert.strictEqual((await login({ email: 'mfa@example.com', code: '1', mfa: r.error.extra })).error.code, 'mfa_code');
    assert.ok((await login({ email: 'mfa@example.com', code: '123456', mfa: r.error.extra })).devices);
  });
  await test('el aviso al móvil no llega: pedir el código por correo', async () => {
    const r = await login({ email: 'push@example.com' });
    assert.strictEqual(r.error.code, 'mfa'); assert.strictEqual(r.error.extra.type, 1);
    const m = await post('/login/code', { email: 'push@example.com', password: fakes.PASS, mfa: r.error.extra, type: 2 });
    assert.strictEqual(m.error.code, 'mfa'); assert.strictEqual(m.error.extra.type, 2); assert.ok(/p\*\*\*@example.com/.test(m.error.message));
    assert.strictEqual((await post('/login/code', { email: 'push@example.com', password: fakes.PASS, mfa: {}, type: 2 })).error.code, 'mfa_expired');
    assert.ok((await login({ email: 'push@example.com', code: '123456', mfa: m.error.extra })).devices);
  });
  await test('un servidor ajeno a TP-Link no recibe el token', async () => { const r = await login(); assert.ok(r.session.cloud.host.indexOf('127.0.0.1') > 0); });
  await test('lista y localiza las cámaras', async () => {
    const r = await post('/locate');
    assert.deepStrictEqual(r.devices.map((d) => [d.name, d.camera, d.found]), [['Entrada', true, true], ['Jardín trasero', true, true], ['Garaje', true, false], ['Lámpara del salón', false, false]]);
    assert.ok(JSON.stringify(r.session).indexOf(fakes.PASS) < 0);
  });
  await test('renueva la sesión caducada', async () => { state.session.cloud.token = 'viejo'; assert.ok((await post('/devices')).session.cloud.token === 'T1'); });
  await test('sesión caducada del todo pide volver a entrar', async () => { const c = state.session.cloud, o = Object.assign({}, c); c.token = 'x'; c.refreshToken = 'x'; assert.strictEqual((await post('/devices')).error.code, 'token'); state.session.cloud = o; });
  await test('control: cámara clásica y cámara con firmware nuevo', async () => {
    assert.deepStrictEqual(await post('/action', { action: 'state', id: 'cam-a' }), { ptz: true, privacy: false, presets: [{ id: '1', name: 'Puerta' }, { id: '2', name: 'Calle' }] });
    assert.deepStrictEqual(await post('/action', { action: 'state', id: 'cam-b' }), { ptz: false, privacy: false, presets: [] });
  });
  await test('vídeo y audio', async () => { const r = await watch('cam-a', 2500); assert.ok(r.n[2] === 1 && r.n[3] > 20 && r.n[4] > 15, JSON.stringify(r)); assert.strictEqual(r.json[1].codec, 'avc1.4d001f'); });
  await test('varias cámaras por una sola conexión', async () => {
    const ids = (await post('/devices')).devices.filter((d) => d.camera).map((d) => d.id);
    const c = new AbortController(), n = {}, errs = {}; let buf = Buffer.alloc(0);
    const r = await fetch('http://127.0.0.1:' + port + '/wall?ids=' + ids.join(','), { headers: { 'X-Token': token }, signal: c.signal });
    setTimeout(() => c.abort(), 2500);
    try { for await (const x of r.body) { buf = Buffer.concat([buf, x]); while (buf.length >= 5 && buf.length >= 5 + buf.readUInt32BE(0)) { const l = buf.readUInt32BE(0), t = buf[4], i = buf[5]; n[i + ':' + t] = (n[i + ':' + t] || 0) + 1; if (t === 1) { const j = JSON.parse(buf.slice(6, 5 + l)); if (j.type === 'error') errs[i] = j.code; } buf = buf.slice(5 + l); } } } catch (e) { /* fin */ }
    assert.ok(n['0:2'] === 1 && n['1:2'] === 1 && n['0:3'] > 10 && n['1:3'] > 10, JSON.stringify([n, errs]));
    assert.ok(!n['0:4'] && errs[2], JSON.stringify([n, errs])); // sin audio, y una cámara apagada no estropea las demás
  });
  await test('contraseña de cámara incorrecta: avisa y no insiste', async () => {
    const h = state.session.hashes; state.session.hashes = { md5: '0', sha256: '0' };
    const r = await watch('cam-a', 3000); assert.strictEqual(r.json.pop().code, 'cam_auth');
    await post('/action', { action: 'rtsp', id: 'cam-a', user: 'casa', pass: 'secreta' });
    const v = await watch('cam-a', 3000); assert.ok(v.n[2] === 1 && v.n[3] > 20, JSON.stringify(v)); assert.ok(goodAuth >= 3);
    console.log('ok   modo alternativo RTSP');
    state.session.hashes = h;
  });
  await test('modo sin nube', async () => { const r = await login({ local: true }); assert.deepStrictEqual(r.devices.map((d) => d.name).sort(), ['Entrada', 'Jardín trasero']); });
  console.log('\nTodo correcto'); process.exit(0);
})().catch((e) => { console.error('FALLO', e); process.exit(1); });
