'use strict';
// Nube y cámaras simuladas, sólo para pruebas en el ordenador.
const http = require('http');
const https = require('https');
const net = require('net');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const tpap = require('../service/lib/tpap');
const { md5, md5hex, SHA256 } = require('../service/lib/util');
const { splitNals } = require('../service/lib/ts');

const EMAIL = 'prueba@example.com', PASS = 'clave-de-prueba';
const log = [];

// ---------- nube ----------
const b64 = (s) => Buffer.from(s).toString('base64');
const DEVICES = [
  { deviceId: 'cam-a', alias: b64('Entrada'), deviceModel: 'C210', deviceMac: 'AABBCC000001', deviceType: 'SMART.IPCAMERA', status: 1 },
  { deviceId: 'cam-b', alias: b64('Jardín trasero'), deviceModel: 'C320WS', deviceMac: 'AABBCC000002', deviceType: 'SMART.IPCAMERA', status: 1 },
  { deviceId: 'cam-c', alias: b64('Garaje'), deviceModel: 'C100', deviceMac: 'AABBCC000003', deviceType: 'SMART.IPCAMERA', status: 0 },
  { deviceId: 'plug-1', alias: b64('Lámpara del salón'), deviceModel: 'P100', deviceMac: 'AABBCC000004', deviceType: 'SMART.TAPOPLUG', status: 1 }
];
function cloud(port) {
  http.createServer((q, r) => {
    let b = '';
    q.on('data', (d) => { b += d; });
    q.on('end', () => {
      const u = new URL(q.url, 'http://x'), j = JSON.parse(b || '{}');
      const ok = (x) => r.end(JSON.stringify({ error_code: 0, result: x })), no = (c, x) => r.end(JSON.stringify({ error_code: c, result: x }));
      if (!q.headers['x-authorization'] || q.headers['content-md5'] !== crypto.createHash('md5').update(b).digest('base64')) return no(-1);
      if (/getAccountStatus/.test(u.pathname)) return ok({ appServerUrl: 'https://servidor-ajeno.example.com' }); // debe ignorarse
      if (/PushVC4/.test(u.pathname)) return j.cloudUserName === 'push@example.com' ? ok({}) : ok({ errorCode: '-20106' });
      if (/EmailVC4/.test(u.pathname)) return j.locale ? ok({ MFAProcessId: 'P9' }) : ok({ errorCode: '-20002' });
      if (/checkMFA/.test(u.pathname)) return j.code === '123456' && j.MFAProcessId === 'P9' && j.MFAType === 2 ? ok({ token: 'T1', refreshToken: 'R1' }) : ok({ errorCode: '-20004' });
      if (/refreshToken/.test(u.pathname)) return j.refreshToken === 'R1' ? ok({ token: 'T1' }) : no(-20655);
      if (/login/.test(u.pathname)) {
        if (j.cloudPassword !== PASS) return ok({ errorCode: '-20601', remainAttempts: 3, lockedMinutes: 10 });
        if (j.cloudUserName === 'mfa@example.com') return ok({ errorCode: '-20677', supportedMFATypes: [1, 2] });
        if (j.cloudUserName === 'push@example.com') return ok({ errorCode: '-20677', MFAProcessId: 'P9', supportedMFATypes: [1, 2], mfaEmail: 'p***@example.com' });
        return ok({ token: 'T1', refreshToken: 'R1' });
      }
      if (j.method === 'getDeviceList') return u.searchParams.get('token') === 'T1' ? ok({ deviceList: DEVICES }) : no(-20651);
      return no(-10000);
    });
  }).listen(port, '127.0.0.1');
}

// ---------- vídeo ----------
function crc32m(b) { let c = 0xffffffff; for (const x of b) { c ^= x << 24; for (let i = 0; i < 8; i++) c = c & 0x80000000 ? (c << 1) ^ 0x04c11db7 : c << 1; } return c >>> 0; }
class TsMux {
  constructor() { this.cc = {}; }
  pkt(pid, start, data) { // rellena con campo de adaptación
    const cc = this.cc[pid] = ((this.cc[pid] === undefined ? -1 : this.cc[pid]) + 1) & 15;
    const p = Buffer.alloc(188, 0xff);
    p[0] = 0x47; p[1] = (start ? 0x40 : 0) | (pid >> 8); p[2] = pid & 255;
    const pad = 184 - data.length;
    p[3] = (pad ? 0x30 : 0x10) | cc;
    if (pad) { p[4] = pad - 1; if (pad > 1) p[5] = 0; }
    data.copy(p, 188 - data.length);
    return p;
  }
  psi(pid, body) { const c = Buffer.alloc(4); c.writeUInt32BE(crc32m(body)); const d = Buffer.alloc(184, 0xff); d[0] = 0; Buffer.concat([body, c]).copy(d, 1); return this.pkt(pid, true, d); }
  tables() {
    return Buffer.concat([this.psi(0, Buffer.from([0, 0xb0, 13, 0, 1, 0xc1, 0, 0, 0, 1, 0xe0, 0x42])),
      this.psi(0x42, Buffer.from([2, 0xb0, 23, 0, 1, 0xc1, 0, 0, 0xe0, 0x44, 0xf0, 0, 0x1b, 0xe0, 0x44, 0xf0, 0, 0x90, 0xe0, 0x45, 0xf0, 0]))]);
  }
  pes(pid, sid, pts, data, bounded) {
    const h = Buffer.from([0, 0, 1, sid, 0, 0, 0x80, 0x80, 5, 0x21 | (Math.floor(pts / 1073741824) & 7) << 1, (pts >>> 22) & 255, ((pts >>> 14) & 0xfe) | 1, (pts >>> 7) & 255, ((pts << 1) & 0xfe) | 1]);
    if (bounded) h.writeUInt16BE(data.length + 8, 4);
    const all = Buffer.concat([h, data]), out = [];
    for (let o = 0; o < all.length; o += 184) out.push(this.pkt(pid, o === 0, all.slice(o, o + 184)));
    return Buffer.concat(out);
  }
}
const VIDEO = path.join(__dirname, 'video.h264');
function frames() {
  const out = []; let cur = [];
  splitNals(fs.readFileSync(VIDEO)).forEach((n) => {
    const t = n[0] & 31;
    if (t === 9) return;
    cur.push(Buffer.from([0, 0, 0, 1]), n);
    if (t === 1 || t === 5) { out.push({ key: t === 5, data: Buffer.concat(cur) }); cur = []; }
  });
  return out;
}

// ---------- cámara: puerto de vídeo ----------
function media(host, port, o) {
  net.createServer((s) => {
    const nonce = crypto.randomBytes(16).toString('hex'), pw = SHA256(PASS);
    let buf = '', step = 0, timer = null;
    s.on('error', () => {}); s.on('close', () => clearInterval(timer));
    s.on('data', (d) => {
      buf += d.toString('latin1');
      if (step === 2) { if (buf.indexOf('"preview"') > 0) { step = 3; log.push('vídeo ' + o.id + (buf.indexOf('"HD"') > 0 ? ' HD' : ' SD')); play(); } return; }
      const e = buf.indexOf('\r\n\r\n');
      if (e < 0) return;
      const head = buf.slice(0, e); buf = buf.slice(e + 4);
      if (step === 0) { step = 1; s.write('HTTP/1.1 401 Unauthorized\r\nContent-Length: 2\r\nWWW-Authenticate: Digest realm="TP-LINK IP-Camera", algorithm=MD5, qop="auth", nonce="' + nonce + '", opaque="op", encrypt_type="3"\r\n\r\nno'); return; }
      const g = (k) => (new RegExp(k + '="?([^",]+)').exec(head) || [])[1];
      const want = md5hex([md5hex('admin:TP-LINK IP-Camera:' + pw), nonce, g('nc'), g('cnonce'), 'auth', md5hex('POST:/stream')].join(':'));
      if (g('response') !== want) { s.end('HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\n\r\n'); return; }
      step = 2;
      s.write('HTTP/1.1 200 OK\r\nContent-Type: multipart/mixed;boundary=--device-stream-boundary--\r\nKey-Exchange: cipher="AES_128_CBC" username="admin" padding="PKCS7_16" algorithm="MD5" nonce="' + nonce + '"\r\n\r\n');
    });
    function part(d) { s.write('----device-stream-boundary--\r\nContent-Type: video/mp2t\r\nX-If-Encrypt: 1\r\nContent-Length: ' + d.length + '\r\n\r\n'); s.write(d); s.write('\r\n'); }
    function play() {
      const j = '{"type":"response","seq":1,"params":{"error_code":0,"session_id":"1"}}';
      s.write('----device-stream-boundary--\r\nContent-Type: application/json\r\nContent-Length: ' + j.length + '\r\n\r\n' + j + '\r\n');
      const fr = frames(), m = new TsMux(), key = md5(nonce + ':' + pw), iv = md5('admin:' + nonce);
      let i = o.offset || 0, pts = 8589934592 - 90000 * 4, ph = 0; // empieza cerca de la vuelta del contador
      while (!fr[i % fr.length].key) i++;
      timer = setInterval(() => {
        const f = fr[i++ % fr.length];
        const a = Buffer.alloc(8000 / 15 | 0); for (let k = 0; k < a.length; k++) { ph += 2 * Math.PI * 440 / 8000; a[k] = alaw(Math.sin(ph) * 4000); }
        const t = pts % 8589934592;
        const plain = Buffer.concat([f.key ? m.tables() : Buffer.alloc(0), m.pes(0x44, 0xe0, t, f.data), m.pes(0x45, 0xc0, t, a, true)]);
        const c = crypto.createCipheriv('aes-128-cbc', key, iv);
        part(Buffer.concat([c.update(plain), c.final()]));
        pts += 6000;
      }, 1000 / 15);
    }
  }).listen(port, host);
}
function alaw(x) { let s = Math.round(x), m = 0x55 | 0x80; if (s < 0) { s = -s - 1; m = 0x55; } s = Math.min(s, 32635) >> 4; let e = 0, v = s >> 4; while (v > 1) { v >>= 1; e++; } const n = s >= 16 ? (e + 1) << 4 | ((s >> e) & 15) : s; return n ^ m; }

// ---------- cámara: control ----------
function cert() {
  const d = fs.mkdtempSync(path.join(require('os').tmpdir(), 'cert-'));
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', d + '/k', '-out', d + '/c', '-days', '2', '-subj', '/CN=TPRI-DEVICE'], { stdio: 'ignore' });
  return { key: fs.readFileSync(d + '/k'), cert: fs.readFileSync(d + '/c') };
}
function controlPort(host, port, o, tls) {
  const st = { privacy: false };
  let v3 = null, v4 = null;
  function run(q) {
    const one = (m) => {
      const p = m.params;
      if (m.method === 'getDeviceInfo') return { device_info: { basic_info: { device_alias: o.name, device_model: o.model, mac: o.mac, dev_id: o.id } } };
      if (m.method === 'getLensMaskConfig') return { lens_mask: { lens_mask_info: { enabled: st.privacy ? 'on' : 'off' } } };
      if (m.method === 'setLensMaskConfig') { st.privacy = p.lens_mask.lens_mask_info.enabled === 'on'; log.push('privacidad ' + o.id + ' ' + st.privacy); return {}; }
      if (o.ptz && m.method === 'getPresetConfig') return { preset: { preset: { id: ['1', '2'], name: ['Puerta', 'Calle'] } } };
      if (o.ptz && m.method === 'motorMove') { log.push('mover ' + o.id + ' ' + p.motor.move.x_coord + ',' + p.motor.move.y_coord); return {}; }
      if (o.ptz && m.method === 'motorMoveToPreset') { log.push('posición ' + o.id + ' ' + p.preset.goto_preset.id); return {}; }
      return null;
    };
    return { error_code: 0, result: { responses: q.params.requests.map((m) => { const r = one(m); return r ? { method: m.method, error_code: 0, result: r } : { method: m.method, error_code: -40106 }; }) } };
  }
  https.createServer(tls, (q, r) => {
    const ps = []; q.on('data', (d) => ps.push(d));
    q.on('end', () => {
      const b = Buffer.concat(ps), send = (x) => r.end(JSON.stringify(x));
      const isDs = /^\/stok=s1\/ds$/.test(q.url);
      if (isDs && o.tpap) { const x = JSON.parse(tpap.unseal(v4.key, v4.nonce, b)); r.end(tpap.seal(v4.key, v4.nonce, b.readUInt32BE(0), Buffer.from(JSON.stringify(run(x))))); return; }
      const j = JSON.parse(b.toString());
      if (isDs) {
        const tag = SHA256(SHA256(v3.pw + v3.cnonce) + b.toString() + q.headers.seq);
        if (tag !== q.headers.tapo_tag) return send({ error_code: -40401 });
        const de = crypto.createDecipheriv('aes-128-cbc', v3.key, v3.iv), x = JSON.parse(Buffer.concat([de.update(Buffer.from(j.params.request, 'base64')), de.final()]));
        const ci = crypto.createCipheriv('aes-128-cbc', v3.key, v3.iv);
        return send({ error_code: 0, result: { response: Buffer.concat([ci.update(JSON.stringify(run(x))), ci.final()]).toString('base64') } });
      }
      const p = j.params;
      if (o.tpap) {
        if (p.encrypt_type) return send({ error_code: -40211 });
        const T = tpap._t;
        if (p.sub_method === 'pake_register') {
          const salt = crypto.randomBytes(16), cred = tpap.sha256crypt(md5hex(PASS), '$5$abcdefgh'), w = T.weights(cred, salt, 1000), y = T.scalar();
          v4 = { w: w, y: y, Y: T.add(T.mul(y, T.G), T.mul(w.w0, T.NP)), ur: p.user_random, dr: crypto.randomBytes(32).toString('base64') };
          return send({ error_code: 0, result: { iterations: 1000, dev_salt: salt.toString('base64'), dev_share: T.enc(v4.Y).toString('base64'), dev_random: v4.dr, extra_crypt: { type: 'password_shadow', params: { passwd_id: 5, passwd_prefix: '$5$abcdefgh' } } } });
        }
        const Xb = Buffer.from(p.user_share, 'base64'), Z = T.mul(v4.y, T.add(T.dec(Xb), T.neg(T.mul(v4.w.w0, T.M)))), V = T.mul(v4.y, T.mul(v4.w.w1, T.G));
        const k = T.keysFrom(v4.ur, v4.dr, Xb, T.enc(v4.Y), Z, V, v4.w.w0);
        if (k.userConfirm.toString('base64') !== p.user_confirm) return send({ error_code: -40401 });
        Object.assign(v4, k);
        return send({ error_code: 0, result: { stok: 's1', start_seq: 10, dev_confirm: k.devConfirm.toString('base64'), expired: 3600 } });
      }
      const pw = SHA256(PASS);
      if (!p.digest_passwd) { v3 = { cnonce: p.cnonce, nonce: crypto.randomBytes(8).toString('hex').toUpperCase(), pw: pw }; return send({ error_code: -40413, result: { data: { encrypt_type: ['3'], nonce: v3.nonce, device_confirm: SHA256(p.cnonce + pw + v3.nonce) + v3.nonce + p.cnonce } } }); }
      if (p.digest_passwd !== SHA256(pw + v3.cnonce + v3.nonce) + v3.cnonce + v3.nonce) return send({ error_code: -40401 });
      const hk = SHA256(v3.cnonce + pw + v3.nonce), kk = (t) => crypto.createHash('sha256').update(t + v3.cnonce + v3.nonce + hk).digest().slice(0, 16);
      v3.key = kk('lsk'); v3.iv = kk('ivb');
      send({ error_code: 0, result: { stok: 's1', start_seq: 100, user_group: 'root' } });
    });
  }).listen(port, host);
}

function startAll(p) {
  const tls = cert();
  cloud(p.cloud);
  const a = { id: 'cam-a', name: 'Entrada', model: 'C210', mac: 'AA-BB-CC-00-00-01', ptz: true };
  const b = { id: 'cam-b', name: 'Jardín trasero', model: 'C320WS', mac: 'AA-BB-CC-00-00-02', tpap: true, offset: 40 };
  media('127.0.0.1', p.stream, a); media('::1', p.stream, b);
  controlPort('127.0.0.1', p.control, a, tls); controlPort('::1', p.control, b, tls);
}
module.exports = { startAll, log, EMAIL, PASS, VIDEO };
