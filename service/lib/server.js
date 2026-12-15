'use strict';
// Servidor interno de la TV: sólo escucha en 127.0.0.1 y exige una clave que cambia en cada arranque.
const http = require('http');
const crypto = require('crypto');
const cloud = require('./cloud');
const { discover } = require('./discover');
const { Control } = require('./control');
const { TapoStream } = require('./tapostream');
const { RtspStream } = require('./rtsp');
const { Muxer } = require('./mp4');
const { AppError, normMac, passwordHashes } = require('./util');

const CONTROL_PORT = Number(process.env.TAPO_CONTROL_PORT) || 443;
const STREAM_PORT = Number(process.env.TAPO_STREAM_PORT) || 8800;
const RTSP_PORT = Number(process.env.TAPO_RTSP_PORT) || 554;

const state = { session: null, controls: {}, finding: null, lastPing: 0 };

// --- sesión y dispositivos -------------------------------------------------
function control(ip) {
  if (!state.controls[ip]) state.controls[ip] = new Control(ip, state.session.hashes, CONTROL_PORT);
  return state.controls[ip];
}

function need() { if (!state.session) throw new AppError('no_session', 'Inicia sesión para ver tus cámaras.'); return state.session; }

function publicDevices() {
  const s = need();
  return s.devices.map((d) => ({
    id: d.id, name: d.name, model: d.model, type: d.type, camera: d.camera, online: d.online,
    found: !!s.ips[d.id], ip: s.ips[d.id] || '', rtsp: !!s.rtsp[d.id]
  }));
}

// Averigua la IP de cada cámara de la cuenta. Una sola búsqueda a la vez.
function locate() {
  if (!state.finding) {
    state.finding = doLocate().then((r) => { state.finding = null; return r; }, (e) => { state.finding = null; throw e; });
  }
  return state.finding;
}

async function doLocate() {
  const s = need();
  const found = await discover();
  const cams = s.devices.filter((d) => d.camera);
  const ips = {};
  const free = [];
  found.forEach((f) => {
    const d = f.mac && cams.find((c) => normMac(c.mac) === normMac(f.mac));
    if (d) ips[d.id] = f.ip; else free.push(f);
  });
  // Lo que no se reconoce por su MAC, se le pregunta a la propia cámara.
  if (cams.some((c) => !ips[c.id]) || s.local) {
    await Promise.all(free.map(async (f) => {
      try {
        const i = await control(f.ip).info();
        let d = cams.find((c) => normMac(c.mac) === normMac(i.mac));
        if (!d && s.local && i.mac) {
          d = { id: i.id || normMac(i.mac), name: i.name || i.model || 'Cámara', model: i.model, mac: i.mac, type: 'SMART.IPCAMERA', camera: true, online: true };
          s.devices.push(d); cams.push(d);
        }
        if (d) ips[d.id] = f.ip;
      } catch (e) { /* no es de esta cuenta o no responde */ }
    }));
  }
  // Sólo hay una cámara por situar y un único equipo sin dueño: es ella.
  const missing = cams.filter((c) => !ips[c.id]);
  const left = free.filter((f) => Object.keys(ips).every((k) => ips[k] !== f.ip));
  if (!s.local && missing.length === 1 && left.length === 1 && missing[0].online && !left[0].mac) ips[missing[0].id] = left[0].ip;
  // Si no aparece en esta búsqueda, se conserva la última IP conocida.
  s.ips = Object.assign({}, s.ips, ips);
  return publicDevices();
}

async function login(b) {
  const email = String(b.email || '').trim(), password = String(b.password || '');
  if (!email || !password) throw new AppError('credentials', 'Escribe tu correo y tu contraseña de Tapo.');
  const s = { v: 1, email: email, hashes: passwordHashes(password), cloud: null, devices: [], ips: {}, rtsp: {}, local: false };
  if (b.local) s.local = true;
  else {
    s.cloud = await cloud.login(email, password, b.code ? String(b.code).trim() : '', b.mfa);
    s.devices = await cloud.devices(s.cloud);
  }
  state.session = s; state.controls = {};
  if (s.local) {
    await locate();
    if (!s.devices.length) { state.session = null; throw new AppError('none_found', 'No encontré cámaras de tu cuenta en esta red.'); }
  }
  return result();
}

async function refreshDevices() {
  const s = need();
  if (s.local || !s.cloud) return;
  try { s.devices = await cloud.devices(s.cloud); } catch (e) {
    if (e.code !== 'token' || !s.cloud.refreshToken) throw e;
    s.cloud = await cloud.refresh(s.cloud);
    s.devices = await cloud.devices(s.cloud);
  }
}

// La app guarda esta sesión en la TV y la devuelve al volver a abrirse.
const result = () => ({ session: state.session, email: state.session.email, devices: publicDevices() });

async function restore(b) {
  const s = b.session;
  if (!s || s.v !== 1 || !s.hashes || !Array.isArray(s.devices)) throw new AppError('no_session', 'Inicia sesión para ver tus cámaras.');
  s.ips = s.ips || {}; s.rtsp = s.rtsp || {};
  if (!state.session || state.session.email !== s.email || state.session.hashes.sha256 !== s.hashes.sha256) { state.session = s; state.controls = {}; }
  return result();
}

// --- acciones de la cámara -------------------------------------------------
const STEP = 12;
const DIRS = { left: [-STEP, 0], right: [STEP, 0], up: [0, STEP], down: [0, -STEP] };

async function camera(id) {
  const s = need();
  const d = s.devices.find((x) => x.id === id && x.camera);
  if (!d) throw new AppError('cam', 'Esa cámara no está en tu cuenta.');
  if (!s.ips[id]) await locate();
  if (!s.ips[id]) throw new AppError('cam_not_found', 'No encuentro esta cámara en tu red. La TV y la cámara deben usar el mismo Wi-Fi.');
  return { d: d, ip: s.ips[id] };
}

async function action(b) {
  if (b.action === 'rtsp') {
    const s = need();
    if (!s.devices.some((d) => d.id === b.id)) throw new AppError('cam', 'Esa cámara no está en tu cuenta.');
    if (b.user && b.pass) s.rtsp[b.id] = { user: String(b.user), pass: String(b.pass) }; else delete s.rtsp[b.id];
    return result();
  }
  const c = control((await camera(b.id)).ip);
  switch (b.action) {
    case 'state': {
      const r = { ptz: false, presets: [], privacy: null };
      try { r.privacy = await c.privacy(); } catch (e) { if (e.code === 'cam_auth' || e.code === 'cam_locked') throw e; }
      try { r.presets = await c.presets(); r.ptz = true; } catch (e) { /* cámara fija */ }
      return r;
    }
    case 'move': {
      const d = DIRS[b.dir];
      if (!d) throw new AppError('cam', 'Dirección no válida.');
      try { await c.move(d[0], d[1]); } catch (e) { if (e.extra && e.extra.code === -64304) throw new AppError('limit', 'La cámara no gira más hacia ese lado.'); throw e; }
      return {};
    }
    case 'preset': await c.goPreset(b.preset); return {};
    case 'privacy': await c.setPrivacy(!!b.on); return { privacy: !!b.on };
    default: throw new AppError('cam', 'Acción desconocida.');
  }
}

// --- vídeo -----------------------------------------------------------------
// Cada mensaje: 4 bytes de longitud + 1 de tipo + contenido. Tipos: 1 JSON, 2 cabecera, 3 vídeo, 4 audio.
function msg(type, data) {
  const h = Buffer.alloc(5);
  h.writeUInt32BE(data.length, 0); h[4] = type;
  return Buffer.concat([h, data]);
}

const STREAM_HEAD = { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' };
const errorJson = (e) => ({ type: 'error', code: e.code || 'cam', message: e instanceof AppError ? e.message : 'Fallo inesperado con la cámara.' });

function stream(req, res, q) {
  let f = null, over = false;
  const stop = () => { if (over) return; over = true; if (f) f.close(); res.end(); };
  const send = (t, d) => {
    if (over) return;
    if (res.writableLength > 12 * 1024 * 1024) { stop(); return; } // la TV no da abasto
    res.write(msg(t, d));
  };
  res.writeHead(200, STREAM_HEAD);
  res.on('close', () => { over = true; if (f) f.close(); });
  send(1, Buffer.from(JSON.stringify({ type: 'connecting' })));
  f = feed(q.get('id'), q.get('q') === 'sd' ? 'VGA' : 'HD', send, (e) => { send(1, Buffer.from(JSON.stringify(errorJson(e)))); stop(); });
}

// Varias cámaras en calidad baja por una sola conexión (el navegador no abre más de 6 a la vez).
// Igual que /stream, pero cada contenido empieza con un byte que dice de qué cámara es.
const WALL_MAX = 12;
function wall(req, res, q) {
  const ids = String(q.get('ids') || '').split(',').filter(Boolean).slice(0, WALL_MAX);
  const feeds = [], timers = [];
  let over = false;
  const close = () => { over = true; timers.forEach(clearTimeout); feeds.forEach((f) => f && f.close()); };
  res.writeHead(200, STREAM_HEAD);
  res.on('close', close);
  ids.forEach((id, i) => {
    const tag = Buffer.from([i]);
    let tries = 0;
    const send = (t, d) => {
      if (over || t === 4) return; // sin audio
      if (res.writableLength > 12 * 1024 * 1024) { close(); res.end(); return; }
      if (t === 2) tries = 0;
      res.write(msg(t, Buffer.concat([tag, d])));
    };
    const go = () => {
      feeds[i] = feed(id, 'VGA', send, (e) => {
        if (over) return;
        send(1, Buffer.from(JSON.stringify(errorJson(e))));
        // Si rechaza la contraseña no se insiste: la cámara podría bloquearse.
        if (['cam_auth', 'cam_locked', 'cam_noenc', 'no_session'].indexOf(e.code) >= 0) return;
        tries++; timers[i] = setTimeout(go, Math.min(30000, 2000 * tries));
      });
    };
    timers[i] = setTimeout(go, i * 120);
  });
}

// Recibe una cámara y la entrega por send(tipo, datos). fail(e) se llama una sola vez.
function feed(id, quality, send, onFail) {
  let src = null, over = false;
  const json = (o) => send(1, Buffer.from(JSON.stringify(o)));
  const fail = (e) => { if (over) return; over = true; if (src) src.close(); onFail(e); };
  const run = (ip, rtsp, useRtsp) => {
    const mux = new Muxer((info, init) => { json(Object.assign({ type: 'video' }, info)); send(2, init); }, (b) => send(3, b));
    src = useRtsp ? new RtspStream({ ip: ip, port: RTSP_PORT, user: rtsp.user, pass: rtsp.pass, quality: quality })
      : new TapoStream({ ip: ip, port: STREAM_PORT, hashes: state.session.hashes, quality: quality });
    src.on('video', (n, pts) => mux.push(n, pts));
    src.on('audio', (d, pts, f) => {
      const t = mux.rel(pts);
      if (t === null || t < 0 || useRtsp) return; // por RTSP, audio y vídeo no comparten reloj
      const h = Buffer.alloc(7);
      h.writeUInt32BE(Math.round(t / 90) >>> 0, 0); h[4] = f.codec === 'ulaw' ? 1 : 0; h.writeUInt16BE(f.rate, 5);
      send(4, Buffer.concat([h, d]));
    });
    src.on('fail', (e) => {
      if (over) return;
      if (!useRtsp && rtsp && !mux.ready && e.code !== 'cam_offline') { run(ip, rtsp, true); return; }
      fail(e);
    });
    src.start();
  };
  // Con cuenta de cámara guardada se usa RTSP directamente: así no se repiten inicios
  // de sesión rechazados en el puerto 8800, que pueden bloquear la cámara un rato.
  camera(id).then((c) => { if (!over) { const r = state.session.rtsp[c.d.id]; run(c.ip, r, !!r); } }).catch(fail);
  return { close: () => { over = true; if (src) src.close(); } };
}

// --- servidor ----------------------------------------------------------------
function body(req) {
  return new Promise((resolve, reject) => {
    const p = []; let n = 0;
    req.on('data', (d) => { n += d.length; if (n > 1048576) { req.destroy(); reject(new AppError('cam', 'Petición demasiado grande.')); } else p.push(d); });
    req.on('end', () => { try { resolve(JSON.parse(Buffer.concat(p).toString('utf8') || '{}')); } catch (e) { reject(new AppError('cam', 'Petición no válida.')); } });
    req.on('error', reject);
  });
}

async function loginCode(b) {
  const email = String(b.email || '').trim(), password = String(b.password || '');
  if (!email || !password) throw new AppError('credentials', 'Escribe tu correo y tu contraseña de Tapo.');
  return cloud.resendCode(email, password, b.mfa, Number(b.type));
}

const routes = {
  '/debug': async () => ({ log: require('./tapostream').LOG.slice() }),
  '/login': login,
  '/login/code': loginCode,
  '/restore': restore,
  '/devices': async () => { let offline = null; try { await refreshDevices(); } catch (e) { if (e.code === 'token' || e.code === 'no_session') throw e; offline = e.message; } return Object.assign(result(), { offline: offline }); },
  '/locate': async () => { await locate(); return result(); },
  '/action': action,
  '/logout': async () => { state.session = null; state.controls = {}; return {}; },
  '/ping': async () => ({})
};

function start(port, fixedToken) {
  const token = fixedToken || crypto.randomBytes(24).toString('hex');
  const tokenBuf = Buffer.from(token);
  state.lastPing = Date.now();
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    const reply = (code, o) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' }); res.end(JSON.stringify(o)); };
    if (req.method === 'OPTIONS') { res.writeHead(204, { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'X-Token, Content-Type', 'Access-Control-Allow-Methods': 'GET, POST', 'Access-Control-Max-Age': '600' }); res.end(); return; }
    const given = Buffer.from(String(req.headers['x-token'] || ''));
    if (given.length !== tokenBuf.length || !crypto.timingSafeEqual(given, tokenBuf)) { reply(403, { error: { code: 'forbidden', message: 'No autorizado.' } }); return; }
    state.lastPing = Date.now();
    if (u.pathname === '/stream' && req.method === 'GET') { stream(req, res, u.searchParams); return; }
    if (u.pathname === '/wall' && req.method === 'GET') { wall(req, res, u.searchParams); return; }
    const h = req.method === 'POST' && Object.prototype.hasOwnProperty.call(routes, u.pathname) ? routes[u.pathname] : null;
    if (!h) { reply(404, { error: { code: 'not_found', message: 'No existe.' } }); return; }
    body(req).then(h).then((r) => reply(200, r), (e) => {
      const known = e instanceof AppError;
      if (!known) console.error('[' + u.pathname + ']', e && e.stack);
      reply(200, { error: { code: known ? e.code : 'internal', message: known ? e.message : 'Algo falló en la TV. Vuelve a intentarlo.', extra: known ? e.extra : null } });
    });
  });
  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(port || 0, '127.0.0.1', () => resolve({ server: server, port: server.address().port, token: token }));
  });
}

module.exports = { start, state };
