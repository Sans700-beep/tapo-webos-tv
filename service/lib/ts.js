'use strict';
// Separa el flujo MPEG-TS de la cámara en vídeo (H.264/H.265) y audio (G.711).
class TsDemux {
  constructor(onVideo, onAudio) {
    this.onVideo = onVideo; this.onAudio = onAudio;
    this.rest = Buffer.alloc(0); this.pmt = -1; this.pids = {};
  }

  push(chunk) {
    let b = this.rest.length ? Buffer.concat([this.rest, chunk]) : chunk;
    let o = 0;
    while (o + 188 <= b.length) {
      if (b[o] !== 0x47) { o++; continue; }
      this.packet(b.slice(o, o + 188));
      o += 188;
    }
    this.rest = b.slice(o);
  }

  packet(p) {
    const start = !!(p[1] & 0x40);
    const pid = ((p[1] & 0x1f) << 8) | p[2];
    const afc = (p[3] >> 4) & 3;
    if (!(afc & 1)) return;
    let o = 4;
    if (afc & 2) o += 1 + p[4];
    if (o >= 188) return;
    const d = p.slice(o);
    if (pid === 0 && start) this.pat(d);
    else if (pid === this.pmt && start) this.readPmt(d);
    else if (this.pids[pid]) this.pes(this.pids[pid], start, d);
  }

  pat(d) {
    const t = d.slice(1 + d[0]);
    if (t[0] !== 0 || t.length < 12) return;
    const end = Math.min(3 + (((t[1] & 0x0f) << 8) | t[2]) - 4, t.length);
    for (let i = 8; i + 4 <= end; i += 4) if ((t[i] << 8) | t[i + 1]) { this.pmt = ((t[i + 2] & 0x1f) << 8) | t[i + 3]; return; }
  }

  readPmt(d) {
    const t = d.slice(1 + d[0]);
    if (t[0] !== 2 || t.length < 16) return;
    const end = Math.min(3 + (((t[1] & 0x0f) << 8) | t[2]) - 4, t.length);
    let i = 12 + (((t[10] & 0x0f) << 8) | t[11]);
    while (i + 5 <= end) {
      const type = t[i];
      const pid = ((t[i + 1] & 0x1f) << 8) | t[i + 2];
      if (!this.pids[pid] || this.pids[pid].type !== type) this.pids[pid] = { type: type, parts: [], len: 0, size: 0, pts: -1, on: false };
      i += 5 + (((t[i + 3] & 0x0f) << 8) | t[i + 4]);
    }
  }

  pes(s, start, d) {
    if (start) {
      this.flush(s);
      if (d.length < 9 || d[0] || d[1] || d[2] !== 1) { s.on = false; return; }
      const n = (d[4] << 8) | d[5];
      const hl = d[8];
      s.pts = -1;
      if ((d[7] & 0x80) && d.length >= 14) {
        s.pts = ((d[9] >> 1) & 7) * 1073741824 + ((d[10] << 22) | ((d[11] >> 1) << 15) | (d[12] << 7) | (d[13] >> 1));
      }
      s.size = n ? n - 3 - hl : 0;
      s.on = true;
      d = d.slice(9 + hl);
    }
    if (!s.on) return;
    if (d.length) { s.parts.push(d); s.len += d.length; }
    if (s.size && s.len >= s.size) this.flush(s);
    if (s.len > 8 * 1024 * 1024) { s.parts = []; s.len = 0; s.on = false; }
  }

  flush(s) {
    if (!s.len) return;
    let data = Buffer.concat(s.parts);
    if (s.size && data.length > s.size) data = data.slice(0, s.size);
    s.parts = []; s.len = 0; s.on = false;
    if (s.type === 0x1b || s.type === 0x24) this.onVideo(data, s.pts, s.type);
    else if (s.type === 0x90 || s.type === 0x91) this.onAudio(data, s.pts, s.type === 0x91 ? { codec: 'ulaw', rate: 16000 } : { codec: 'alaw', rate: 8000 });
  }
}

// Corta un bloque Annex-B en unidades NAL.
function splitNals(b) {
  const out = [];
  let start = -1, i = 0;
  for (;;) {
    const p = b.indexOf(1, i);
    if (p < 0) break;
    if (p >= 2 && b[p - 1] === 0 && b[p - 2] === 0) {
      if (start >= 0) { let e = p - 2; while (e > start && b[e - 1] === 0) e--; if (e > start) out.push(b.slice(start, e)); }
      start = p + 1;
    }
    i = p + 1;
  }
  if (start >= 0 && start < b.length) out.push(b.slice(start));
  return out;
}

module.exports = { TsDemux, splitNals };
