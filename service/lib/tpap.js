'use strict';
// Cifrado SPAKE2+ (P-256) que usan los firmwares recientes de Tapo para el control local.
// Protocolo: RFC 9383 y documentación pública de freeKC/tapo-v4-protocol (MIT).
const crypto = require('crypto');

const P = BigInt('0xffffffff00000001000000000000000000000000ffffffffffffffffffffffff');
const N = BigInt('0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551');
const B = BigInt('0x5ac635d8aa3a93e7b3ebbd55769886bc651d06b0cc53b0f63bce3c3e27d2604b');
const _0 = BigInt(0), _1 = BigInt(1), _2 = BigInt(2), _3 = BigInt(3), _4 = BigInt(4);
const G = [BigInt('0x6b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296'), BigInt('0x4fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5')];

const mod = (a, m) => { const r = a % m; return r < _0 ? r + m : r; };
function powm(b, e) { let r = _1; b = mod(b, P); while (e > _0) { if (e & _1) r = r * b % P; b = b * b % P; e >>= _1; } return r; }
const inv = (a) => powm(a, P - _2);

function add(p, q) {
  if (!p) return q; if (!q) return p;
  let m;
  if (p[0] === q[0]) {
    if (mod(p[1] + q[1], P) === _0) return null;
    m = mod((_3 * p[0] * p[0] + P - _3) * inv(_2 * p[1]), P);
  } else m = mod((q[1] - p[1]) * inv(q[0] - p[0]), P);
  const x = mod(m * m - p[0] - q[0], P);
  return [x, mod(m * (p[0] - x) - p[1], P)];
}
function mul(k, p) { k = mod(k, N); let r = null, a = p; while (k > _0) { if (k & _1) r = add(r, a); a = add(a, a); k >>= _1; } return r; }
const neg = (p) => [p[0], mod(-p[1], P)];
const toInt = (b) => BigInt('0x' + b.toString('hex'));
const be32 = (n) => Buffer.from(n.toString(16).padStart(64, '0'), 'hex');
const enc = (p) => Buffer.concat([Buffer.from([4]), be32(p[0]), be32(p[1])]);

function dec(b) {
  const x = toInt(b.slice(1, 33));
  let y;
  const rhs = mod(x * x * x - _3 * x + B, P);
  if (b[0] === 4 && b.length === 65) {
    y = toInt(b.slice(33, 65));
    if (mod(y * y, P) !== rhs) throw new Error('punto fuera de la curva');
  } else {
    y = powm(rhs, (P + _1) / _4);
    if (Number(y & _1) !== (b[0] & 1)) y = P - y;
  }
  return [x, y];
}
const M = dec(Buffer.from('02886e2f97ace46e55ba9dd7242579f2993b64e16ef3dcab95afd497333d8fa12f', 'hex'));
const NP = dec(Buffer.from('03d8bbd6c639c62937b04d997f38c3770719c629d7014d49a24b4f98baa1292b49', 'hex'));

const hmac = (k, d) => crypto.createHmac('sha256', k).update(d).digest();
const H = (d) => crypto.createHash('sha256').update(d).digest();
function hkdf(ikm, salt, info, len) {
  const prk = hmac(salt || Buffer.alloc(32), ikm);
  let t = Buffer.alloc(0), out = Buffer.alloc(0), i = 1;
  while (out.length < len) { t = hmac(prk, Buffer.concat([t, Buffer.from(info), Buffer.from([i++])])); out = Buffer.concat([out, t]); }
  return out.slice(0, len);
}
const lp = (chunks) => Buffer.concat(chunks.reduce((a, c) => { const l = Buffer.alloc(8); l.writeUInt32LE(c.length, 0); a.push(l, c); return a; }, []));

// Cálculo común a cliente y verificador (el verificador sólo se usa en las pruebas).
function keysFrom(userRandom, devRandom, Xb, Yb, Z, V, w0) {
  const ctx = H(Buffer.concat([Buffer.from('PAKE V1'), Buffer.from(userRandom, 'base64'), Buffer.from(devRandom, 'base64')]));
  const ke = H(lp([ctx, Buffer.alloc(0), Buffer.alloc(0), enc(M), enc(NP), Xb, Yb, enc(Z), enc(V), be32(w0)]));
  const conf = hkdf(ke, null, 'ConfirmationKeys', 64);
  const shared = hkdf(ke, null, 'SharedKey', 32);
  return {
    userConfirm: hmac(conf.slice(0, 32), Yb),
    devConfirm: hmac(conf.slice(32), Xb),
    key: hkdf(shared, Buffer.from('tp-kdf-salt-aes128-key'), 'tp-kdf-info-aes128-key', 32).slice(0, 16),
    nonce: hkdf(shared, Buffer.from('tp-kdf-salt-aes128-iv'), 'tp-kdf-info-aes128-iv', 32).slice(0, 12)
  };
}
function weights(credential, salt, iterations) {
  const dk = crypto.pbkdf2Sync(credential, salt, iterations, 80, 'sha256');
  return { w0: mod(toInt(dk.slice(0, 40)), N), w1: mod(toInt(dk.slice(40)), N) };
}
const scalar = () => mod(toInt(crypto.randomBytes(32)), N - _1) + _1;

function client(reg, userRandom, credential) {
  const w = weights(credential, Buffer.from(reg.dev_salt, 'base64'), Number(reg.iterations));
  const Y = dec(Buffer.from(reg.dev_share, 'base64'));
  const x = scalar();
  const Xb = enc(add(mul(x, G), mul(w.w0, M)));
  const T = add(Y, neg(mul(w.w0, NP)));
  const k = keysFrom(userRandom, reg.dev_random, Xb, enc(Y), mul(x, T), mul(w.w1, T), w.w0);
  return Object.assign(k, { Xb: Xb });
}

// --- transformaciones de la contraseña que puede pedir la cámara ---
const A64 = './0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
function sha256crypt(pass, prefix) {
  let rest = prefix.indexOf('$5$') === 0 ? prefix.slice(3) : prefix;
  let rounds = 5000, explicit = false;
  const m = /^rounds=(\d+)\$(.*)$/.exec(rest);
  if (m) { rounds = Math.max(1000, Math.min(5000000, Number(m[1]))); rest = m[2]; explicit = true; }
  const cut = rest.indexOf('$');
  const salt = (cut > 0 ? rest.slice(0, cut) : rest).slice(0, 16);
  const k = Buffer.from(pass), s = Buffer.from(salt);
  const rep = (d, n) => { const o = Buffer.alloc(n); for (let i = 0; i < n; i++) o[i] = d[i % 32]; return o; };
  const b = H(Buffer.concat([k, s, k]));
  const parts = [k, s, rep(b, k.length)];
  for (let n = k.length; n; n >>= 1) parts.push(n & 1 ? b : k);
  let c = H(Buffer.concat(parts));
  const p = rep(H(Buffer.concat(Array.from({ length: k.length }, () => k))), k.length);
  const sb = rep(H(Buffer.concat(Array.from({ length: 16 + c[0] }, () => s))), s.length);
  for (let i = 0; i < rounds; i++) {
    const h = [i & 1 ? p : c];
    if (i % 3) h.push(sb);
    if (i % 7) h.push(p);
    h.push(i & 1 ? c : p);
    c = H(Buffer.concat(h));
  }
  const to64 = (v, n) => { let o = ''; while (n--) { o += A64[v & 63]; v >>= 6; } return o; };
  let out = '';
  for (let i = 0, t = [0, 10, 20]; i < 10; i++) {
    out += to64((c[t[0]] << 16) | (c[t[1]] << 8) | c[t[2]], 4);
    t = [(t[0] + 21) % 30, (t[1] + 21) % 30, (t[2] + 21) % 30];
  }
  out += to64((c[31] << 8) | c[30], 3);
  return '$5$' + (explicit ? 'rounds=' + rounds + '$' : '') + salt + '$' + out;
}
function credentialFor(passcode, extra) {
  if (!extra || !extra.type) return passcode;
  const prm = extra.params || {};
  if (String(extra.type).toLowerCase() === 'password_shadow') {
    const id = Number(prm.passwd_id || 0);
    if (id === 5) return sha256crypt(passcode, String(prm.passwd_prefix || ''));
    if (id === 2) return crypto.createHash('sha1').update(passcode).digest('hex');
  }
  throw new Error('cifrado de contraseña no soportado');
}

const nonceFor = (nonce, seq) => { const n = Buffer.from(nonce); n.writeUInt32BE(seq >>> 0, 8); return n; };
function seal(key, nonce, seq, plain) {
  const c = crypto.createCipheriv('aes-128-ccm', key, nonceFor(nonce, seq), { authTagLength: 16 });
  const h = Buffer.alloc(4); h.writeUInt32BE(seq >>> 0, 0);
  const body = c.update(plain); c.final();
  return Buffer.concat([h, body, c.getAuthTag()]);
}
function unseal(key, nonce, raw) {
  const d = crypto.createDecipheriv('aes-128-ccm', key, nonceFor(nonce, raw.readUInt32BE(0)), { authTagLength: 16 });
  d.setAuthTag(raw.slice(raw.length - 16));
  const p = d.update(raw.slice(4, raw.length - 16)); d.final();
  return p;
}

module.exports = { client, credentialFor, sha256crypt, seal, unseal, _t: { G, M, NP, add, mul, neg, enc, dec, weights, scalar, keysFrom } };
