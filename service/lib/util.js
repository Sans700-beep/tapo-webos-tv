'use strict';
// Utilidades comunes. Compatible con Node 12 (webOS 22): sin ?. ni ??
const crypto = require('crypto');
const http = require('http');
const https = require('https');

const md5 = (d) => crypto.createHash('md5').update(d).digest();
const md5hex = (d) => md5(d).toString('hex');
const sha256 = (d) => crypto.createHash('sha256').update(d).digest();
const SHA256 = (d) => sha256(d).toString('hex').toUpperCase();

class AppError extends Error {
  constructor(code, message, extra) {
    super(message);
    this.code = code;
    this.extra = extra || null;
  }
}

// Petición HTTP(S) que devuelve {status, headers, body:Buffer}
function request(opts, body) {
  return new Promise((resolve, reject) => {
    const mod = opts.protocol === 'http:' ? http : https;
    const o = Object.assign({ method: 'POST' }, opts);
    if (body !== undefined && body !== null) {
      o.headers = Object.assign({ 'Content-Length': Buffer.byteLength(body) }, o.headers);
    }
    let done = false;
    const finish = (fn, v) => { if (!done) { done = true; clearTimeout(timer); fn(v); } };
    const req = mod.request(o, (res) => {
      const parts = [];
      let size = 0;
      res.on('data', (d) => {
        size += d.length;
        if (size > 8 * 1024 * 1024) { req.destroy(); finish(reject, new AppError('net', 'Respuesta demasiado grande')); return; }
        parts.push(d);
      });
      res.on('end', () => finish(resolve, { status: res.statusCode, headers: res.headers, body: Buffer.concat(parts) }));
      res.on('error', (e) => finish(reject, e));
    });
    const timer = setTimeout(() => { req.destroy(); finish(reject, new AppError('timeout', 'Sin respuesta')); }, opts.timeoutMs || 12000);
    req.on('error', (e) => finish(reject, e));
    if (body !== undefined && body !== null) req.write(body);
    req.end();
  });
}

const normMac = (m) => String(m || '').replace(/[^0-9a-fA-F]/g, '').toUpperCase();

const between = (s, a, b) => {
  const i = s.indexOf(a);
  if (i < 0) return '';
  const j = s.indexOf(b, i + a.length);
  return j < 0 ? '' : s.slice(i + a.length, j);
};

// Las cámaras guardan el resumen (hash) de la contraseña, nunca la contraseña en claro.
const passwordHashes = (pw) => ({ md5: md5hex(pw), sha256: SHA256(pw) });

module.exports = { md5, md5hex, sha256, SHA256, AppError, request, normMac, between, passwordHashes };
