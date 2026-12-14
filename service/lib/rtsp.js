'use strict';
// Vídeo por RTSP (puerto 554) con la «cuenta de cámara» de la app Tapo. Es el modo alternativo.
const net = require('net');
const crypto = require('crypto');
const { EventEmitter } = require('events');
const { AppError, md5hex, between } = require('./util');

class RtspStream extends EventEmitter {
  constructor(o) {
    super();
    this.ip = o.ip; this.port = o.port || 554; this.user = o.user; this.pass = o.pass;
    this.url = 'rtsp://' + this.ip + ':' + this.port + '/' + (o.quality === 'VGA' ? 'stream2' : 'stream1');
    this.buf = Buffer.alloc(0); this.cseq = 0; this.wait = null; this.closed = false; this.ch = {};
  }

  start() {
    const s = this.sock = net.connect({ host: this.ip, port: this.port });
    s.setNoDelay(true);
    s.setTimeout(12000, () => this.fail(new AppError('stream_timeout', 'La cámara dejó de enviar vídeo.')));
    s.on('error', () => this.fail(new AppError('cam_offline', 'No se pudo conectar con la cámara.')));
    s.on('close', () => this.fail(new AppError('stream_closed', 'La cámara cerró la conexión.')));
    s.on('data', (d) => { try { this.onData(d); } catch (e) { this.fail(e); } });
    s.on('connect', () => this.setup().catch((e) => this.fail(e)));
  }

  digest(method, uri) {
    const c = this.chal;
    const a1 = md5hex(this.user + ':' + c.realm + ':' + this.pass), a2 = md5hex(method + ':' + uri);
    const base = 'Digest username="' + this.user + '", realm="' + c.realm + '", nonce="' + c.nonce + '", uri="' + uri + '"';
    if (!c.qop) return base + ', response="' + md5hex(a1 + ':' + c.nonce + ':' + a2) + '"';
    const cn = crypto.randomBytes(8).toString('hex'), nc = ('0000000' + (++c.n).toString(16)).slice(-8);
    return base + ', qop=auth, nc=' + nc + ', cnonce="' + cn + '", response="' + md5hex([a1, c.nonce, nc, cn, 'auth', a2].join(':')) + '"';
  }

  async req(method, uri, headers, again) {
    const h = Object.assign({ CSeq: ++this.cseq, 'User-Agent': 'LGTV' }, headers);
    if (this.chal) h.Authorization = this.digest(method, uri);
    if (this.session) h.Session = this.session;
    const r = await new Promise((resolve) => {
      this.wait = resolve;
      this.sock.write(method + ' ' + uri + ' RTSP/1.0\r\n' + Object.keys(h).map((k) => k + ': ' + h[k]).join('\r\n') + '\r\n\r\n');
    });
    if (r.status === 401 && !again) {
      const w = r.headers['www-authenticate'] || '';
      if (w.indexOf('Digest') !== 0) throw new AppError('cam_auth', 'La cámara pide un inicio de sesión no compatible.');
      this.chal = { realm: between(w, 'realm="', '"'), nonce: between(w, 'nonce="', '"'), qop: /qop=/.test(w), n: 0 };
      return this.req(method, uri, headers, true);
    }
    if (r.status === 401) throw new AppError('cam_auth', 'El usuario o la contraseña de la cuenta de cámara no son correctos.');
    if (r.status !== 200) throw new AppError('cam', 'La cámara respondió ' + r.status + '.');
    return r;
  }

  async setup() {
    const d = await this.req('DESCRIBE', this.url, { Accept: 'application/sdp' });
    const base = d.headers['content-base'] || this.url + '/';
    const media = [];
    let m = null;
    d.body.split(/\r?\n/).forEach((l) => {
      if (l.indexOf('m=') === 0) { m = { kind: l.slice(2).split(' ')[0], pt: l.split(' ')[3] }; media.push(m); } else if (m && l.indexOf('a=control:') === 0) m.ctl = l.slice(10);
      else if (m && l.indexOf('a=rtpmap:') === 0) m.codec = l.split(' ')[1].split('/')[0].toUpperCase();
      else if (m && l.indexOf('a=fmtp:') === 0) m.fmtp = l;
    });
    const v = media.find((x) => x.kind === 'video' && (x.codec === 'H264' || x.codec === 'H265'));
    const a = media.find((x) => x.kind === 'audio' && (x.codec === 'PCMA' || x.codec === 'PCMU' || x.pt === '8' || x.pt === '0'));
    if (!v) throw new AppError('cam', 'La cámara no ofrece vídeo compatible.');
    const full = (c) => (/^rtsp:/.test(c) ? c : base.replace(/\/?$/, '/') + c);
    let n = 0;
    for (const t of [v, a]) {
      if (!t) continue;
      const r = await this.req('SETUP', full(t.ctl), { Transport: 'RTP/AVP/TCP;unicast;interleaved=' + n + '-' + (n + 1) });
      this.session = (r.headers.session || '').split(';')[0];
      const il = Number(((r.headers.transport || '').match(/interleaved=(\d+)/) || [])[1] || n);
      this.ch[il] = t; t.last = null; t.ext = 0;
      n += 2;
    }
    const ps = [];
    ((v.fmtp || '').match(/sprop-[a-z-]+=([^;\s]+)/g) || []).forEach((x) => x.slice(x.indexOf('=') + 1).split(',').forEach((b) => ps.push(Buffer.from(b, 'base64'))));
    this.prefix = ps;
    await this.req('PLAY', this.url, { Range: 'npt=0.000-' });
    this.emit('open');
    this.ka = setInterval(() => { if (!this.closed) this.req('GET_PARAMETER', this.url, {}).catch(() => {}); }, 25000);
  }

  onData(d) {
    this.buf = this.buf.length ? Buffer.concat([this.buf, d]) : d;
    for (;;) {
      if (this.buf.length < 4) return;
      if (this.buf[0] === 0x24) {
        const n = this.buf.readUInt16BE(2);
        if (this.buf.length < 4 + n) return;
        const t = this.ch[this.buf[1]];
        const p = this.buf.slice(4, 4 + n);
        this.buf = this.buf.slice(4 + n);
        if (t && n > 12) this.rtp(t, p);
        continue;
      }
      const e = this.buf.indexOf('\r\n\r\n');
      if (e < 0) { if (this.buf.length > 262144) throw new AppError('cam', 'Respuesta inesperada de la cámara.'); return; }
      const lines = this.buf.slice(0, e).toString('utf8').split('\r\n');
      const headers = {};
      lines.slice(1).forEach((l) => { const i = l.indexOf(':'); if (i > 0) headers[l.slice(0, i).toLowerCase()] = l.slice(i + 1).trim(); });
      const len = Number(headers['content-length'] || 0);
      if (this.buf.length < e + 4 + len) return;
      const body = this.buf.slice(e + 4, e + 4 + len).toString('utf8');
      this.buf = this.buf.slice(e + 4 + len);
      const w = this.wait; this.wait = null;
      if (w) w({ status: Number(lines[0].split(' ')[1]), headers: headers, body: body });
    }
  }

  // Alarga el reloj de 32 bits para que no salte al dar la vuelta.
  clock(t, ts) {
    if (t.last !== null) { let d = ts - t.last; if (d < -2147483648) d += 4294967296; else if (d > 2147483648) d -= 4294967296; t.ext += d; } else t.ext = 0;
    t.last = ts;
    return t.ext;
  }

  rtp(t, p) {
    let o = 12 + (p[0] & 15) * 4;
    if (p[0] & 0x10) o += 4 + p.readUInt16BE(o + 2) * 4;
    let end = p.length;
    if (p[0] & 0x20) end -= p[end - 1];
    if (o >= end) return;
    const ts = this.clock(t, p.readUInt32BE(4)), d = p.slice(o, end);
    if (t.kind === 'audio') {
      const ulaw = t.codec === 'PCMU' || t.pt === '0';
      this.emit('audio', d, Math.round(ts * 90 / 8), { codec: ulaw ? 'ulaw' : 'alaw', rate: 8000 });
      return;
    }
    if (t.ts !== ts) this.flush(t);
    t.ts = ts;
    if (!t.nals) t.nals = [];
    if (t.codec === 'H264') this.h264(t, d); else this.h265(t, d);
    if (p[1] & 0x80) this.flush(t);
  }

  h264(t, d) {
    const k = d[0] & 31;
    if (k === 24) { for (let i = 1; i + 2 <= d.length;) { const n = d.readUInt16BE(i); t.nals.push(d.slice(i + 2, i + 2 + n)); i += 2 + n; } } else if (k === 28) {
      if (d[1] & 0x80) t.fu = [Buffer.from([(d[0] & 0xe0) | (d[1] & 31)])];
      if (t.fu) { t.fu.push(d.slice(2)); if (d[1] & 0x40) { t.nals.push(Buffer.concat(t.fu)); t.fu = null; } }
    } else t.nals.push(d);
  }

  h265(t, d) {
    const k = (d[0] >> 1) & 63;
    if (k === 48) { for (let i = 2; i + 2 <= d.length;) { const n = d.readUInt16BE(i); t.nals.push(d.slice(i + 2, i + 2 + n)); i += 2 + n; } } else if (k === 49) {
      if (d[2] & 0x80) t.fu = [Buffer.from([(d[0] & 0x81) | ((d[2] & 63) << 1), d[1]])];
      if (t.fu) { t.fu.push(d.slice(3)); if (d[2] & 0x40) { t.nals.push(Buffer.concat(t.fu)); t.fu = null; } }
    } else t.nals.push(d);
  }

  flush(t) {
    if (!t.nals || !t.nals.length) return;
    const nals = this.prefix && this.prefix.length ? this.prefix.concat(t.nals) : t.nals;
    this.prefix = null; t.nals = [];
    this.emit('video', nals, t.ts);
  }

  fail(e) { if (!this.closed) { this.close(); this.emit('fail', e); } }
  close() { this.closed = true; clearInterval(this.ka); if (this.sock) this.sock.destroy(); }
}

module.exports = { RtspStream };
