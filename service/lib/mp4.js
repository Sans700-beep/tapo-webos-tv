'use strict';
// Convierte fotogramas H.264/H.265 en MP4 fragmentado, que la TV reproduce sin recodificar.
const u8 = (...a) => Buffer.from(a);
const u16 = (n) => { const b = Buffer.alloc(2); b.writeUInt16BE(n & 0xffff, 0); return b; };
const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32BE(n >>> 0, 0); return b; };
const u64 = (n) => Buffer.concat([u32(Math.floor(n / 4294967296)), u32(n % 4294967296)]);
const z = (n) => Buffer.alloc(n);
const box = (t, ...p) => { const b = Buffer.concat(p); return Buffer.concat([u32(b.length + 8), Buffer.from(t, 'ascii'), b]); };
const full = (t, v, f, ...p) => box(t, u32(((v << 24) | f) >>> 0), ...p);
const MATRIX = Buffer.concat([u32(0x10000), z(12), u32(0x10000), z(12), u32(0x40000000)]);

class Bits {
  constructor(nal, skip) {
    const o = [];
    for (let i = skip, zc = 0; i < nal.length; i++) {
      if (zc >= 2 && nal[i] === 3) { zc = 0; continue; }
      zc = nal[i] === 0 ? zc + 1 : 0;
      o.push(nal[i]);
    }
    this.b = Buffer.from(o); this.p = 0;
  }
  bit() { const i = this.p >> 3; const v = i < this.b.length ? (this.b[i] >> (7 - (this.p & 7))) & 1 : 0; this.p++; return v; }
  n(c) { let v = 0; while (c--) v = v * 2 + this.bit(); return v; }
  ue() { let l = 0; while (!this.bit() && l < 32) l++; return Math.pow(2, l) - 1 + this.n(l); }
  se() { const v = this.ue(); return v & 1 ? (v + 1) / 2 : -(v / 2); }
}

const hex2 = (n) => ('0' + n.toString(16)).slice(-2);

function parseSps264(sps) {
  const r = new Bits(sps, 1);
  const profile = r.n(8), compat = r.n(8), level = r.n(8);
  r.ue();
  let chroma = 1, sep = 0;
  if ([100, 110, 122, 244, 44, 83, 86, 118, 128, 138, 139, 134, 135].indexOf(profile) >= 0) {
    chroma = r.ue(); if (chroma === 3) sep = r.bit();
    r.ue(); r.ue(); r.bit();
    if (r.bit()) for (let i = 0; i < (chroma === 3 ? 12 : 8); i++) if (r.bit()) { let last = 8, next = 8; for (let j = 0; j < (i < 6 ? 16 : 64); j++) { if (next) next = (last + r.se() + 256) % 256; last = next || last; } }
  }
  r.ue();
  const poc = r.ue();
  if (poc === 0) r.ue(); else if (poc === 1) { r.bit(); r.se(); r.se(); const n = r.ue(); for (let i = 0; i < n && i < 256; i++) r.se(); }
  r.ue(); r.bit();
  const w = (r.ue() + 1) * 16, map = r.ue() + 1, mbsOnly = r.bit();
  if (!mbsOnly) r.bit();
  r.bit();
  let cl = 0, cr = 0, ct = 0, cb = 0;
  if (r.bit()) { cl = r.ue(); cr = r.ue(); ct = r.ue(); cb = r.ue(); }
  const ca = sep ? 0 : chroma;
  const sx = ca === 1 || ca === 2 ? 2 : 1, sy = (ca === 1 ? 2 : 1) * (2 - mbsOnly);
  return { width: w - (cl + cr) * sx, height: map * 16 * (2 - mbsOnly) - (ct + cb) * sy, codec: 'avc1.' + hex2(profile) + hex2(compat) + hex2(level) };
}

function parseSps265(sps) {
  const r = new Bits(sps, 2);
  r.n(4); const sub = r.n(3); r.bit();
  const ptlAt = r.p >> 3;
  const space = r.n(2), tier = r.bit(), profile = r.n(5), compat = r.n(32);
  const cons = []; for (let i = 0; i < 6; i++) cons.push(r.n(8));
  const level = r.n(8);
  const f = []; for (let i = 0; i < sub; i++) f.push([r.bit(), r.bit()]);
  if (sub > 0) for (let i = sub; i < 8; i++) r.n(2);
  f.forEach((x) => { if (x[0]) r.n(88); if (x[1]) r.n(8); });
  r.ue();
  const chroma = r.ue(); if (chroma === 3) r.bit();
  let w = r.ue(), h = r.ue();
  if (r.bit()) { const sx = chroma === 1 || chroma === 2 ? 2 : 1, sy = chroma === 1 ? 2 : 1; w -= sx * (r.ue() + r.ue()); h -= sy * (r.ue() + r.ue()); }
  const dl = r.ue(), dc = r.ue();
  let rev = 0; for (let i = 0, c = compat; i < 32; i++) { rev = rev * 2 + (c % 2); c = Math.floor(c / 2); }
  const cs = cons.slice(); while (cs.length && !cs[cs.length - 1]) cs.pop();
  return {
    width: w, height: h, chroma: chroma, dl: dl, dc: dc, sub: sub, ptl: r.b.slice(ptlAt, ptlAt + 12),
    codec: ['hvc1.' + ['', 'A', 'B', 'C'][space] + profile, rev.toString(16), (tier ? 'H' : 'L') + level].concat(cs.map((x) => x.toString(16))).join('.')
  };
}

function initSegment(kind, ps, info) {
  let entry;
  const head = Buffer.concat([z(6), u16(1), z(16), u16(info.width), u16(info.height), u32(0x480000), u32(0x480000), z(4), u16(1), z(32), u16(24), u16(0xffff)]);
  if (kind === 'h264') {
    const c = box('avcC', u8(1, ps.sps[1], ps.sps[2], ps.sps[3], 0xff, 0xe1), u16(ps.sps.length), ps.sps, u8(1), u16(ps.pps.length), ps.pps);
    entry = box('avc1', head, c);
  } else {
    const arr = [[32, ps.vps], [33, ps.sps], [34, ps.pps]].map((x) => Buffer.concat([u8(0x80 | x[0]), u16(1), u16(x[1].length), x[1]]));
    const c = box('hvcC', u8(1), info.ptl, u16(0xf000), u8(0xfc, 0xfc | info.chroma, 0xf8 | info.dl, 0xf8 | info.dc), u16(0), u8(((info.sub + 1) << 3) | 4 | 3, 3), ...arr);
    entry = box('hvc1', head, c);
  }
  const stbl = box('stbl', full('stsd', 0, 0, u32(1), entry), full('stts', 0, 0, u32(0)), full('stsc', 0, 0, u32(0)), full('stsz', 0, 0, u32(0), u32(0)), full('stco', 0, 0, u32(0)));
  const minf = box('minf', full('vmhd', 0, 1, z(8)), box('dinf', full('dref', 0, 0, u32(1), full('url ', 0, 1))), stbl);
  const mdia = box('mdia', full('mdhd', 0, 0, z(8), u32(90000), u32(0), u16(0x55c4), u16(0)), full('hdlr', 0, 0, z(4), Buffer.from('vide'), z(12), Buffer.from('Video\0')), minf);
  const tkhd = full('tkhd', 0, 3, z(8), u32(1), z(4), u32(0), z(8), u16(0), u16(0), u16(0), u16(0), MATRIX, u32(info.width * 65536), u32(info.height * 65536));
  const moov = box('moov', full('mvhd', 0, 0, z(8), u32(1000), u32(0), u32(0x10000), u16(0x100), z(10), MATRIX, z(24), u32(2)), box('trak', tkhd, mdia), box('mvex', full('trex', 0, 0, u32(1), u32(1), u32(0), u32(0), u32(0))));
  return Buffer.concat([box('ftyp', Buffer.from('iso5'), u32(1), Buffer.from('iso5iso6mp41')), moov]);
}

function fragment(seq, dts, dur, key, data) {
  const make = (off) => box('moof', full('mfhd', 0, 0, u32(seq)), box('traf',
    full('tfhd', 0, 0x020000, u32(1)), full('tfdt', 1, 0, u64(dts)),
    full('trun', 0, 0x000701, u32(1), u32(off), u32(dur), u32(data.length), u32(key ? 0x02000000 : 0x01010000))));
  const len = make(0).length;
  return Buffer.concat([make(len + 8), u32(data.length + 8), Buffer.from('mdat'), data]);
}

/* Recibe unidades de acceso (listas de NAL) y emite:
   onInit({codec,width,height}, bytes) y onFrame(bytes, {key, time, dur}) con el tiempo en 1/90000 s */
class Muxer {
  constructor(onInit, onFrame) {
    this.onInit = onInit; this.onFrame = onFrame;
    this.ps = {}; this.kind = null; this.sig = ''; this.ready = false;
    this.base = null; this.last = -1; this.pend = null; this.seq = 0; this.dur = 6000;
  }

  // Línea de tiempo común (para cuadrar el audio). Devuelve null si aún no ha empezado el vídeo.
  rel(pts) {
    if (this.base === null || pts < 0) return null;
    let d = pts - this.base;
    if (d < -4294967296) d += 8589934592; // vuelta del contador de 33 bits
    return d;
  }

  push(nals, pts) {
    let key = false;
    const body = [];
    for (const n of nals) {
      if (n.length < 2) continue;
      if (!this.kind) {
        if (n[0] === 0x40 && n[1] === 1) this.kind = 'h265';
        else if ((n[0] & 0x9f) === 7) this.kind = 'h264';
        else if (((n[0] >> 1) & 63) === 33 && n[1] === 1) this.kind = 'h265';
        else continue;
      }
      if (this.kind === 'h264') {
        const t = n[0] & 31;
        if (t === 7) this.ps.sps = Buffer.from(n); else if (t === 8) this.ps.pps = Buffer.from(n);
        else if (t === 5) { key = true; body.push(n); } else if (t === 1) body.push(n);
      } else {
        const t = (n[0] >> 1) & 63;
        if (t === 32) this.ps.vps = Buffer.from(n); else if (t === 33) this.ps.sps = Buffer.from(n); else if (t === 34) this.ps.pps = Buffer.from(n);
        else if (t >= 16 && t <= 21) { key = true; body.push(n); } else if (t < 10) body.push(n);
      }
    }
    if (!body.length || pts < 0) return;
    if (key) this.maybeInit();
    if (!this.ready) return;
    if (this.base === null) { if (!key) return; this.base = pts; }
    let t = this.rel(pts);
    if (this.pend) {
      let d = t - this.pend.t;
      if (d <= 0 || d > 270000) { // salto del reloj: seguir desde donde íbamos
        t = this.pend.t + this.dur; this.base = pts - t; d = this.dur;
      }
      this.dur = d;
      this.emit(this.pend, d);
    }
    this.pend = { t: t, key: key, data: Buffer.concat(body.reduce((a, n) => { a.push(u32(n.length), n); return a; }, [])) };
  }

  maybeInit() {
    const p = this.ps;
    if (!p.sps || !p.pps || (this.kind === 'h265' && !p.vps)) return;
    const sig = p.sps.toString('hex') + p.pps.toString('hex');
    if (sig === this.sig) return;
    const info = this.kind === 'h264' ? parseSps264(p.sps) : parseSps265(p.sps);
    this.sig = sig; this.ready = true;
    this.onInit({ codec: info.codec, width: info.width, height: info.height }, initSegment(this.kind, p, info));
  }

  emit(f, d) { this.onFrame(fragment(++this.seq, f.t, d, f.key, f.data), { key: f.key, time: f.t, dur: d }); }
}

module.exports = { Muxer, parseSps264, parseSps265 };
