'use strict';
// Vídeo en directo por el puerto 8800 de la cámara, con la propia cuenta Tapo.
// El formato lo documentan los proyectos libres go2rtc y pytapo (ambos MIT).
const net = require('net');
const os = require('os');
const crypto = require('crypto');
const { EventEmitter } = require('events');
const { AppError, md5, md5hex, between } = require('./util');
const { TsDemux, splitNals } = require('./ts');

const CLIENT_BOUNDARY = '--client-stream-boundary--';
// Registro de diagnóstico (sin claves ni contraseñas): qué pasos dio cada conexión.
const LOG = [];
const log = (ip, m) => { LOG.push(new Date().toISOString().slice(11, 19) + ' ' + ip + ' ' + m); if (LOG.length > 80) LOG.shift(); };

// Red /24 de la TV (p. ej. 192.168.1) para avisar si la cámara está en otra.
function tvNets() {
  const out = [];
  const all = os.networkInterfaces();
  Object.keys(all).forEach((k) => (all[k] || []).forEach((a) => { if (a.family === 'IPv4' && !a.internal) out.push(a.address.split('.').slice(0, 3).join('.')); }));
  return out;
}
function unreachable(ip) {
  const net3 = ip.split('.').slice(0, 3).join('.'), mine = tvNets();
  if (mine.length && mine.indexOf(net3) < 0) return new AppError('cam_other_net', 'Esta cámara está en otra red (' + net3 + '.x) y la TV en ' + mine[0] + '.x, así que la TV no llega a ella. Conecta la TV y la cámara al mismo router.');
  return new AppError('cam_unreachable', 'La cámara (' + ip + ') no responde. Comprueba que esté encendida y conectada.');
}

class TapoStream extends EventEmitter {
  constructor(o) {
    super();
    this.ip = o.ip; this.port = o.port || 8800; this.h = o.hashes; this.quality = o.quality || 'HD';
    this.buf = Buffer.alloc(0); this.phase = 'auth'; this.part = null; this.closed = false;
    this.demux = new TsDemux((d, pts) => this.emit('video', splitNals(d), pts), (d, pts, f) => this.emit('audio', d, pts, f));
  }

  start() { this.connect(null); }

  connect(forceMd5) {
    this.phase = 'auth'; this.buf = Buffer.alloc(0); this.force = forceMd5;
    const s = this.sock = net.connect({ host: this.ip, port: this.port });
    s.setNoDelay(true);
    let up = false; s.on('connect', () => { up = true; });
    s.setTimeout(12000, () => { if (!up) { log(this.ip, 'sin respuesta al conectar'); this.fail(unreachable(this.ip)); return; } log(this.ip, 'sin datos 12 s; fase=' + this.phase + ' bytes=' + this.got + ' partes=' + this.parts_n + ' resto=' + this.buf.length + (this.phase === 'media' && this.buf.length ? ' inicio=' + JSON.stringify(this.buf.slice(0, 120).toString('latin1').replace(/[^\x20-\x7e\r\n]/g, '.')) : '')); this.fail(new AppError('stream_timeout', 'La cámara dejó de enviar vídeo.')); });
    log(this.ip, 'conectar' + (forceMd5 ? ' (md5)' : ''));
    this.got = 0; this.parts_n = 0;
    s.on('connect', () => { log(this.ip, 'conectado'); s.write(this.head(null)); });
    s.on('data', (d) => { if (s !== this.sock || this.closed) return; this.got += d.length; try { this.onData(d); } catch (e) { this.fail(e); } });
    s.on('error', (e) => { log(this.ip, 'error ' + (e && e.code)); if (s === this.sock) this.fail(e && /EHOSTUNREACH|ENETUNREACH|ETIMEDOUT/.test(e.code) ? unreachable(this.ip) : new AppError('cam_offline', 'No se pudo conectar con la cámara.')); });
    s.on('close', () => { log(this.ip, 'cerrada; fase=' + this.phase + ' bytes=' + this.got); if (s === this.sock) this.fail(new AppError('stream_closed', 'La cámara cerró la conexión.')); });
  }

  head(auth) {
    return 'POST /stream HTTP/1.1\r\nHost: ' + this.ip + ':' + this.port + '\r\nContent-Type: multipart/mixed; boundary=' + CLIENT_BOUNDARY +
      '\r\nConnection: keep-alive\r\nContent-Length: ' + (auth ? '-1' : '0') + '\r\n' + (auth ? 'Authorization: ' + auth + '\r\n' : '') + '\r\n';
  }

  onData(d) {
    this.buf = this.buf.length ? Buffer.concat([this.buf, d]) : d;
    if (this.phase === 'media') { this.parts(); return; }
    if (this.skip) { // resto del cuerpo del 401
      const n = Math.min(this.skip, this.buf.length);
      this.buf = this.buf.slice(n); this.skip -= n;
      if (this.skip) return;
      this.sock.write(this.head(this.auth)); return;
    }
    const e = this.buf.indexOf('\r\n\r\n');
    if (e < 0) { if (this.buf.length > 65536) throw new AppError('cam', 'Respuesta inesperada de la cámara.'); return; }
    const lines = this.buf.slice(0, e).toString('latin1').split('\r\n');
    this.buf = this.buf.slice(e + 4);
    const status = Number(lines[0].split(' ')[1]);
    const hd = {};
    lines.slice(1).forEach((l) => { const i = l.indexOf(':'); if (i > 0) hd[l.slice(0, i).trim().toLowerCase()] = l.slice(i + 1).trim(); });
    log(this.ip, 'respuesta ' + status + ' en fase ' + this.phase + '; cabeceras: ' + Object.keys(hd).join(',') + '; tipo=' + (hd['content-type'] || '') + (hd['www-authenticate'] ? '; auth=' + hd['www-authenticate'].replace(/nonce="[^"]*"/, 'nonce=…') : ''));
    if (this.phase === 'auth') this.onChallenge(status, hd); else this.onReady(status, hd);
  }

  onChallenge(status, hd) {
    const w = hd['www-authenticate'] || '';
    if (status !== 401 || w.indexOf('Digest') !== 0) throw new AppError('cam', 'La cámara respondió algo inesperado (' + status + ').');
    this.pw = /encrypt_type="?3/.test(w) && !this.force ? this.h.sha256 : this.h.md5.toUpperCase();
    this.usedSha = this.pw === this.h.sha256;
    const realm = between(w, 'realm="', '"'), nonce = between(w, 'nonce="', '"'), opaque = between(w, 'opaque="', '"');
    const qop = between(w, 'qop="', '"') ? 'auth' : '';
    const cnonce = crypto.randomBytes(16).toString('hex');
    const a1 = md5hex('admin:' + realm + ':' + this.pw), a2 = md5hex('POST:/stream');
    const resp = qop ? md5hex([a1, nonce, '00000001', cnonce, qop, a2].join(':')) : md5hex([a1, nonce, a2].join(':'));
    this.auth = 'Digest username="admin", realm="' + realm + '", nonce="' + nonce + '", uri="/stream", algorithm=MD5, ' +
      (qop ? 'qop=' + qop + ', nc=00000001, cnonce="' + cnonce + '", ' : '') + 'response="' + resp + '"' + (opaque ? ', opaque="' + opaque + '"' : '');
    this.phase = 'ready';
    this.skip = Math.max(0, Number(hd['content-length']) || 0);
    const n = Math.min(this.skip, this.buf.length);
    this.buf = this.buf.slice(n); this.skip -= n;
    if (!this.skip) this.sock.write(this.head(this.auth));
  }

  onReady(status, hd) {
    if (status === 401) {
      if (this.usedSha && !this.force) { const old = this.sock; this.sock = null; old.destroy(); this.connect(true); return; }
      throw new AppError('cam_auth', 'La cámara no acepta la contraseña de tu cuenta Tapo.');
    }
    if (status !== 200) throw new AppError('cam', 'La cámara respondió ' + status + '.');
    const kx = hd['key-exchange'] || '';
    const nonce = between(kx, 'nonce="', '"');
    if (!nonce) throw new AppError('cam', 'La cámara no envió la clave del vídeo.');
    const user = between(kx, 'username="', '"') || 'admin';
    if (user === 'none') throw new AppError('cam_noenc', 'Activa el cifrado de vídeo (Media Encryption) de esta cámara en la app Tapo.');
    this.key = md5(nonce + ':' + this.pw); this.iv = md5(user + ':' + nonce);
    const m = /boundary="?([^";]+)/.exec(hd['content-type'] || '');
    this.boundary = Buffer.from('--' + (m ? m[1].trim() : '--device-stream-boundary--'));
    this.phase = 'media';
    const body = JSON.stringify({ type: 'request', seq: 1, params: { preview: { audio: ['default'], channels: [0], resolutions: [this.quality] }, method: 'get' } });
    this.sock.write('--' + CLIENT_BOUNDARY + '\r\nContent-Type: application/json\r\nContent-Length: ' + Buffer.byteLength(body) + '\r\n\r\n' + body + '\r\n');
    this.emit('open');
    if (this.buf.length) this.parts();
  }

  parts() {
    for (;;) {
      if (!this.part) {
        const i = this.buf.indexOf(this.boundary);
        if (i < 0) { if (this.buf.length > 65536) this.buf = this.buf.slice(this.buf.length - 256); return; }
        const e = this.buf.indexOf('\r\n\r\n', i);
        if (e < 0) return;
        const h = this.buf.slice(i, e).toString('latin1').toLowerCase();
        const len = Number((/content-length:\s*(\d+)/.exec(h) || [])[1] || 0);
        if (len > 16 * 1024 * 1024) throw new AppError('cam', 'Respuesta inesperada de la cámara.');
        this.parts_n++; if (this.parts_n <= 3) log(this.ip, 'parte ' + this.parts_n + ': ' + h.replace(/\s+/g, ' ').slice(0, 160));
        this.part = { video: h.indexOf('video/mp2t') > 0, crypt: /x-if-encrypt:\s*1/.test(h) || h.indexOf('x-if-encrypt') < 0, len: len };
        this.buf = this.buf.slice(e + 4);
      }
      const p = this.part;
      if (this.buf.length < p.len) return;
      const d = this.buf.slice(0, p.len);
      this.buf = this.buf.slice(p.len); this.part = null;
      if (p.video) this.video(d, p.crypt); else this.json(d);
    }
  }

  json(d) {
    let j;
    try { j = JSON.parse(d.toString('utf8')); } catch (e) { return; }
    const c = j.params && j.params.error_code;
    if (c) throw new AppError('cam_busy', 'La cámara no pudo iniciar el vídeo (' + c + ').');
  }

  video(d, crypt) {
    if (crypt) {
      if (!d.length || d.length % 16) return;
      const c = crypto.createDecipheriv('aes-128-cbc', this.key, this.iv);
      try { d = Buffer.concat([c.update(d), c.final()]); } catch (e) { throw new AppError('cam_auth', 'No se pudo descifrar el vídeo: revisa la contraseña de tu cuenta.'); }
    }
    this.demux.push(d);
  }

  fail(e) { if (!this.closed) { this.close(); this.emit('fail', e); } }
  close() { this.closed = true; if (this.sock) this.sock.destroy(); }
}

module.exports = { TapoStream, LOG };
