'use strict';
// Reproduce el directo: vídeo por MediaSource y audio (G.711) por WebAudio.
const ALAW = new Float32Array(256), ULAW = new Float32Array(256);
for (let i = 0; i < 256; i++) {
  let a = i ^ 0x55, s = (a & 15) << 4; const seg = (a & 0x70) >> 4;
  s = seg ? (s + 0x108) << (seg - 1) : s + 8;
  ALAW[i] = (a & 0x80 ? s : -s) / 32768;
  const u = ~i & 255; const v = (((u & 15) << 3) + 0x84) << ((u & 0x70) >> 4);
  ULAW[i] = (u & 0x80 ? 0x84 - v : v - 0x84) / 32768;
}

class Player {
  // cb: {playing(), error(err), status(text)}
  constructor(cb) {
    this.cb = cb || {};
    this.video = document.createElement('video');
    this.video.muted = true; this.video.playsInline = true; this.video.autoplay = true;
    this.run = 0; this.sound = false; this.id = null;
    this.video.addEventListener('playing', () => { if (this.started) return; this.started = true; if (this.cb.playing) this.cb.playing(); });
  }

  async play(id, quality) {
    this.stop();
    const run = ++this.run;
    this.id = id; this.started = false; this.queue = []; this.sb = null; this.next = 0; this.lastT = -1; this.stuck = 0;
    this.abort = new AbortController();
    this.watch = setInterval(() => this.tick(), 1000);
    this.t0 = Date.now();
    try {
      const r = await Api.stream(id, quality, this.abort.signal);
      if (run !== this.run) return;
      if (!r.ok) throw Object.assign(new Error('El servicio de la TV no responde.'), { code: 'service' });
      const rd = r.body.getReader();
      let buf = new Uint8Array(0);
      for (;;) {
        const x = await rd.read();
        if (run !== this.run) return;
        if (x.done) break;
        const n = new Uint8Array(buf.length + x.value.length); n.set(buf); n.set(x.value, buf.length); buf = n;
        let o = 0;
        while (buf.length - o >= 5) {
          const len = new DataView(buf.buffer, o, 4).getUint32(0);
          if (buf.length - o < 5 + len) break;
          this.message(buf[o + 4], buf.slice(o + 5, o + 5 + len));
          o += 5 + len;
          if (run !== this.run) return;
        }
        if (o) buf = buf.slice(o);
      }
      this.fail(Object.assign(new Error('Se cortó la conexión con la cámara.'), { code: 'stream_closed' }));
    } catch (e) {
      if (run === this.run) this.fail(e);
    }
  }

  fail(e) { this.stop(); if (this.cb.error) this.cb.error(e); }

  message(type, d) {
    if (type === 1) {
      const j = JSON.parse(new TextDecoder().decode(d));
      if (j.type === 'error') this.fail(Object.assign(new Error(j.message), { code: j.code }));
      else if (j.type === 'video') this.open(j);
    } else if (type === 4) this.audio(d);
    else { this.queue.push(d); this.pump(); }
  }

  open(info) {
    const mime = 'video/mp4; codecs="' + info.codec + '"';
    if (this.ms) { if (mime !== this.mime) this.fail(Object.assign(new Error('La cámara cambió de formato.'), { code: 'stream_closed' })); return; }
    if (!window.MediaSource || !MediaSource.isTypeSupported(mime)) {
      this.fail(Object.assign(new Error('Esta TV no puede reproducir el formato de la cámara (' + info.codec + '). Prueba con calidad SD.'), { code: 'codec' })); return;
    }
    this.mime = mime;
    const ms = this.ms = new MediaSource();
    ms.addEventListener('sourceopen', () => {
      if (this.ms !== ms || this.sb) return;
      URL.revokeObjectURL(this.url);
      try { ms.duration = Infinity; } catch (e) { /* algunas TV no lo aceptan */ }
      this.sb = ms.addSourceBuffer(mime);
      this.sb.addEventListener('updateend', () => this.pump());
      this.sb.addEventListener('error', () => { if (this.ms === ms) this.fail(Object.assign(new Error('La TV no pudo mostrar el vídeo.'), { code: 'stream_closed' })); });
      this.pump();
    });
    this.url = URL.createObjectURL(ms);
    this.video.src = this.url;
  }

  pump() {
    const sb = this.sb, v = this.video;
    if (!sb || !this.ms || this.ms.readyState !== 'open' || sb.updating) return;
    const b = v.buffered;
    if (b.length) {
      const end = b.end(b.length - 1);
      if (!this.started && v.currentTime < b.start(0)) v.currentTime = b.start(0);
      if (v.paused && end - b.start(0) > 0.4) { const p = v.play(); if (p) p.catch(() => {}); }
      if (v.currentTime - b.start(0) > 25) { sb.remove(0, v.currentTime - 10); return; }
    }
    if (!this.queue.length) return;
    let n = 0; const take = this.queue.splice(0, 60);
    take.forEach((x) => { n += x.length; });
    const all = new Uint8Array(n); n = 0;
    take.forEach((x) => { all.set(x, n); n += x.length; });
    try { sb.appendBuffer(all); } catch (e) {
      if (e.name === 'QuotaExceededError' && v.currentTime > 3) { this.queue.unshift(all); sb.remove(0, v.currentTime - 2); } else this.fail(Object.assign(new Error('La TV no pudo mostrar el vídeo.'), { code: 'stream_closed' }));
    }
  }

  tick() {
    const v = this.video;
    if (!this.started) { if (Date.now() - this.t0 > 25000) this.fail(Object.assign(new Error('La cámara tarda demasiado en responder.'), { code: 'stream_timeout' })); return; }
    const b = v.buffered;
    if (!b.length) return;
    const end = b.end(b.length - 1);
    if (end - v.currentTime > 4) v.currentTime = end - 0.8; // volver al directo
    if (Math.abs(v.currentTime - this.lastT) < 0.05) this.stuck++; else this.stuck = 0;
    this.lastT = v.currentTime;
    if (this.stuck > 8) this.fail(Object.assign(new Error('El vídeo se detuvo.'), { code: 'stream_closed' }));
  }

  audio(d) {
    if (!this.sound || !this.started || d.length < 8) return;
    const dv = new DataView(d.buffer, d.byteOffset);
    const t = dv.getUint32(0) / 1000, table = d[4] ? ULAW : ALAW, rate = dv.getUint16(5);
    const ctx = this.ctx;
    if (!ctx || ctx.state !== 'running') return;
    const pcm = ctx.createBuffer(1, d.length - 7, rate), ch = pcm.getChannelData(0);
    for (let i = 7; i < d.length; i++) ch[i - 7] = table[d[i]];
    let at = ctx.currentTime + (t - this.video.currentTime); // al compás de la imagen
    if (Math.abs(this.next - at) < 0.3) at = this.next;
    if (at < ctx.currentTime) { if (at < ctx.currentTime - 0.3) return; at = ctx.currentTime; }
    const s = ctx.createBufferSource();
    s.buffer = pcm; s.connect(this.gain); s.start(at);
    this.next = at + pcm.duration;
  }

  setSound(on) {
    this.sound = on;
    if (on && !this.ctx) {
      const C = window.AudioContext || window.webkitAudioContext;
      if (!C) return;
      this.ctx = new C(); this.gain = this.ctx.createGain(); this.gain.gain.value = 1.6; this.gain.connect(this.ctx.destination);
    }
    if (this.ctx) { if (on) this.ctx.resume(); else this.ctx.suspend(); }
    this.next = 0;
  }

  // Última imagen, para enseñarla en la tarjeta de la cámara.
  snapshot() {
    if (!this.started || !this.video.videoWidth) return null;
    try {
      const c = document.createElement('canvas'); c.width = 640; c.height = 360;
      const x = c.getContext('2d');
      x.drawImage(this.video, 0, 0, 640, 360);
      const p = x.getImageData(0, 0, 640, 360).data;
      let sum = 0; for (let i = 0; i < p.length; i += 4004) sum += p[i] + p[i + 1] + p[i + 2];
      return sum < 400 ? null : c.toDataURL('image/jpeg', 0.72); // imagen negra: la TV no deja copiarla
    } catch (e) { return null; }
  }

  stop() {
    this.run++;
    clearInterval(this.watch);
    if (this.abort) { this.abort.abort(); this.abort = null; }
    this.ms = null; this.sb = null; this.queue = []; this.started = false; this.id = null;
    if (this.video.src) { this.video.removeAttribute('src'); this.video.load(); }
  }
}
