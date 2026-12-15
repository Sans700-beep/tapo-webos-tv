'use strict';
// Todas las cámaras en directo a la vez en Inicio.
// webOS solo garantiza un <video> a la vez, así que aquí se decodifica por software (WebCodecs) y se
// pinta con WebGL subiendo los planos YUV: en la TV, drawImage tarda unas 17 veces más por imagen.
// Todo ocurre en un worker para que el mando siga respondiendo.
function wallWorker() {
  const cells = [];
  let ac = null, G = null; // un solo contexto WebGL para todas: la TV descarta los que pasan de 4
  const VS = 'attribute vec2 p;varying vec2 t;void main(){t=vec2(p.x*.5+.5,.5-p.y*.5);gl_Position=vec4(p,0.,1.);}';
  const FS = 'precision mediump float;varying vec2 t;uniform sampler2D a,b,c;uniform vec2 s;uniform float rgb;void main(){' +
    'if(rgb>.5){gl_FragColor=vec4(texture2D(a,t).rgb,1.);return;}' +
    'float y=1.1644*(texture2D(a,vec2(t.x*s.x,t.y)).r-.0627);float u=texture2D(b,vec2(t.x*s.y,t.y)).r-.502;float v=texture2D(c,vec2(t.x*s.y,t.y)).r-.502;' +
    'gl_FragColor=vec4(y+1.7927*v,y-.2132*u-.5329*v,y+2.1124*u,1.);}';

  function setup(canvas) {
    const gl = canvas.getContext('webgl', { alpha: false, antialias: false, depth: false });
    if (!gl) throw new Error('webgl');
    const pr = gl.createProgram();
    [[gl.VERTEX_SHADER, VS], [gl.FRAGMENT_SHADER, FS]].forEach((x) => { const s = gl.createShader(x[0]); gl.shaderSource(s, x[1]); gl.compileShader(s); gl.attachShader(pr, s); });
    gl.linkProgram(pr); gl.useProgram(pr);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const p = gl.getAttribLocation(pr, 'p');
    gl.enableVertexAttribArray(p); gl.vertexAttribPointer(p, 2, gl.FLOAT, false, 0, 0);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    ['a', 'b', 'c'].forEach((n, i) => {
      gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.uniform1i(gl.getUniformLocation(pr, n), i);
    });
    return { gl: gl, canvas: canvas, s: gl.getUniformLocation(pr, 's'), rgb: gl.getUniformLocation(pr, 'rgb'), dims: '' };
  }

  async function draw(c, f) {
    const g = G, gl = g.gl, w = f.displayWidth, h = f.displayHeight;
    if (f.format === 'I420') {
      const size = f.allocationSize();
      if (!c.mem || c.mem.length < size) c.mem = new Uint8Array(size);
      const l = await f.copyTo(c.mem);
      const cw = f.visibleRect.width, ch = f.visibleRect.height, hh = (ch + 1) >> 1;
      const dims = l[0].stride + 'x' + ch;
      [[l[0], ch], [l[1], hh], [l[2], hh]].forEach((x, i) => {
        const d = c.mem.subarray(x[0].offset, x[0].offset + x[0].stride * x[1]);
        gl.activeTexture(gl.TEXTURE0 + i);
        if (g.dims === dims) gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, x[0].stride, x[1], gl.LUMINANCE, gl.UNSIGNED_BYTE, d);
        else gl.texImage2D(gl.TEXTURE_2D, 0, gl.LUMINANCE, x[0].stride, x[1], 0, gl.LUMINANCE, gl.UNSIGNED_BYTE, d);
      });
      g.dims = dims;
      gl.uniform2f(g.s, cw / l[0].stride, ((cw + 1) >> 1) / l[1].stride); gl.uniform1f(g.rgb, 0);
    } else {
      gl.activeTexture(gl.TEXTURE0); g.dims = '';
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, f); gl.uniform1f(g.rgb, 1);
    }
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    c.out.transferFromImageBitmap(g.canvas.transferToImageBitmap());
    c.drawn++;
    if (c.drawn === 1) postMessage({ i: c.i, s: 'live', w: w, h: h });
    if (!c.saved && c.drawn >= 30 && f.format === 'I420') { c.saved = true; still(c, f); }
  }

  // Imagen fija para la próxima vez que se abra Inicio. Se calcula desde los planos YUV porque
  // la TV no deja releer todos los lienzos WebGL cuando hay varios.
  function still(c, f) {
    const W = 480, H = 270, w = f.visibleRect.width, h = f.visibleRect.height, sy = w, sc = (w + 1) >> 1, m = c.mem;
    const uo = w * h, vo = uo + sc * ((h + 1) >> 1);
    const cv = new OffscreenCanvas(W, H), x = cv.getContext('2d', { willReadFrequently: true }), im = x.createImageData(W, H), p = im.data;
    for (let j = 0, o = 0; j < H; j++) {
      const yy = Math.floor(j * h / H), cy = yy >> 1;
      for (let i = 0; i < W; i++, o += 4) {
        const xx = Math.floor(i * w / W), y = 1.1644 * (m[yy * sy + xx] - 16), u = m[uo + cy * sc + (xx >> 1)] - 128, v = m[vo + cy * sc + (xx >> 1)] - 128;
        p[o] = y + 1.7927 * v; p[o + 1] = y - 0.2132 * u - 0.5329 * v; p[o + 2] = y + 2.1124 * u; p[o + 3] = 255;
      }
    }
    x.putImageData(im, 0, 0);
    cv.convertToBlob({ type: 'image/jpeg', quality: 0.7 }).then((b) => { const r = new FileReader(); r.onload = () => postMessage({ i: c.i, s: 'thumb', data: r.result }); r.readAsDataURL(b); }).catch((e) => { c.thumbErr = String(e); });
  }

  // Pinta por turnos solo la imagen más reciente de cada cámara: si la TV va justa, baja la fluidez, no se acumula retraso.
  let turn = 0, painting = false;
  async function paint() {
    if (painting) return;
    painting = true;
    for (;;) {
      let c = null;
      for (let k = 0; k < cells.length; k++) { const x = cells[(turn + k) % cells.length]; if (x.next) { c = x; turn = (turn + k + 1) % cells.length; break; } }
      if (!c) break;
      const f = c.next; c.next = null;
      try { await draw(c, f); } catch (e) { /* imagen perdida */ }
      f.close();
      await new Promise((r) => setTimeout(r, 0));
    }
    painting = false;
  }

  const u32 = (b, o) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
  function box(b, name) { // contenido de una caja MP4
    for (let i = 4; i + 4 <= b.length; i++) if (b[i] === name.charCodeAt(0) && b[i + 1] === name.charCodeAt(1) && b[i + 2] === name.charCodeAt(2) && b[i + 3] === name.charCodeAt(3)) return b.slice(i + 4, i - 4 + u32(b, i - 4));
    return null;
  }
  function closeDec(c) { if (c.dec && c.dec.state !== 'closed') c.dec.close(); c.dec = null; c.wait = true; if (c.next) { c.next.close(); c.next = null; } }

  function message(type, c, d) {
    if (type === 1) {
      const j = JSON.parse(new TextDecoder().decode(d));
      if (j.type === 'video') c.info = j;
      else if (j.type === 'error') { closeDec(c); c.drawn = 0; postMessage({ i: c.i, s: 'off', code: j.code, message: j.message }); }
    } else if (type === 2) {
      c.hevc = c.info.codec[0] === 'h';
      c.conf = { codec: c.info.codec, description: box(d, c.hevc ? 'hvcC' : 'avcC'), hardwareAcceleration: 'prefer-software', optimizeForLatency: true };
      closeDec(c);
    } else if (type === 3 && c.conf) {
      const s = d.subarray(u32(d, 0) + 8); // tras la caja moof va mdat con una imagen
      let key = false;
      for (let q = 0; q + 4 < s.length; q += 4 + u32(s, q)) { const t = c.hevc ? (s[q + 4] >> 1) & 63 : s[q + 4] & 31; if (c.hevc ? t >= 16 && t <= 21 : t === 5) key = true; }
      if (c.dec && c.dec.decodeQueueSize > 20) c.wait = true; // la TV no da abasto: saltar a la siguiente imagen completa
      if (c.wait && !key) return;
      if (!c.dec) {
        const dec = c.dec = new VideoDecoder({
          output: (f) => { c.got++; if (c.dec !== dec || (dec.decodeQueueSize > 4 && c.got % 2)) { f.close(); return; } /* con retraso, pintar una de cada dos */ if (c.next) c.next.close(); c.next = f; paint(); },
          error: () => { if (c.dec === dec) { c.dec = null; c.wait = true; } }
        });
        dec.configure(c.conf);
      }
      c.wait = false; c.ts += 66000;
      c.dec.decode(new EncodedVideoChunk({ type: key ? 'key' : 'delta', timestamp: c.ts, data: s }));
    }
  }

  async function run(m) {
    ac = new AbortController();
    const r = await fetch(m.url, { headers: { 'X-Token': m.token }, signal: ac.signal });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const rd = r.body.getReader();
    let buf = new Uint8Array(0);
    for (;;) {
      const x = await rd.read();
      if (x.done) throw new Error('fin');
      const n = new Uint8Array(buf.length + x.value.length); n.set(buf); n.set(x.value, buf.length); buf = n;
      let o = 0;
      while (buf.length - o >= 6) {
        const len = u32(buf, o);
        if (buf.length - o < 5 + len) break;
        const c = cells[buf[o + 5]];
        if (c) try { message(buf[o + 4], c, buf.slice(o + 6, o + 5 + len)); } catch (e) { closeDec(c); }
        o += 5 + len;
      }
      if (o) buf = buf.slice(o);
    }
  }

  self.onmessage = (ev) => {
    const m = ev.data;
    if (m.stats) { postMessage({ stats: cells.map((c) => ({ thumb: c.thumbErr || !!c.saved, lost: G.gl.isContextLost(), drawn: c.drawn, decoded: c.got, queue: c.dec ? c.dec.decodeQueueSize : -1 })) }); return; }
    try { G = setup(new OffscreenCanvas(640, 360)); G.canvas.addEventListener('webglcontextlost', () => postMessage({ s: 'end', message: 'webgl' })); m.canvases.forEach((cv, i) => cells.push({ i: i, out: cv.getContext('bitmaprenderer', { alpha: false }), wait: true, ts: 0, drawn: 0, got: 0, next: null })); } catch (e) { postMessage({ s: 'unsupported' }); return; }
    run(m).catch((e) => postMessage({ s: 'end', message: String(e && e.message) }));
  };
}

const Wall = {
  SIZE: 8, // cámaras a la vez: lo medido en una LG de 2024
  worker: null, retry: null, broken: false,
  supported() { return !this.broken && typeof VideoDecoder === 'function' && typeof OffscreenCanvas === 'function' && !!HTMLCanvasElement.prototype.transferControlToOffscreen; },

  // cards: [{camId, thumb, live(), off(code), setThumb(data)}]
  async start(cards, onBroken) {
    this.stop();
    const run = this.run = {};
    let url;
    try { url = await Api.wallUrl(cards.map((c) => c.camId)); } catch (e) { return; }
    if (this.run !== run) return;
    const again = () => { if (this.run === run) { this.kill(); cards.forEach((c) => c.off()); this.retry = setTimeout(() => this.start(cards, onBroken), 4000); } };
    const broken = () => { if (this.run === run) { this.broken = true; this.stop(); if (onBroken) onBroken(); } };
    try {
      const src = URL.createObjectURL(new Blob(['(' + wallWorker.toString() + ')()'], { type: 'text/javascript' }));
      const w = this.worker = new Worker(src);
      URL.revokeObjectURL(src);
      this.canvases = cards.map((c) => { const v = document.createElement('canvas'); v.width = 640; v.height = 360; c.thumb.insertBefore(v, c.thumb.children[1]); return v; });
      w.onmessage = (ev) => {
        const m = ev.data, c = cards[m.i];
        if (this.worker !== w) return;
        if (m.stats) { if (this.onStats) this.onStats(m.stats); }
        else if (m.s === 'live') c.live();
        else if (m.s === 'off') c.off(m.code);
        else if (m.s === 'thumb') c.setThumb(m.data);
        else if (m.s === 'unsupported') broken();
        else if (m.s === 'end') again();
      };
      w.onerror = broken;
      const off = this.canvases.map((v) => v.transferControlToOffscreen());
      w.postMessage({ url: url.url, token: url.token, canvases: off }, off);
    } catch (e) { broken(); }
  },
  kill() {
    if (this.worker) { this.worker.terminate(); this.worker = null; }
    (this.canvases || []).forEach((v) => v.remove()); this.canvases = [];
  },
  stop() { this.run = null; clearTimeout(this.retry); this.kill(); }
};
