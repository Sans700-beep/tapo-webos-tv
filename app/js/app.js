'use strict';
const root = document.getElementById('root');
const App = { session: Store.get('session'), devices: [], view: null, email: '' };
const cams = () => App.devices.filter((d) => d.camera);

// --- utilidades de pantalla --------------------------------------------------
let toastTimer = null;
function toast(t) {
  const e = document.getElementById('toast');
  e.textContent = t; e.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => e.classList.remove('show'), 4000);
}
function show(view, el, first) {
  if (App.view && App.view.leave) App.view.leave();
  App.view = view;
  root.textContent = ''; root.appendChild(el);
  Nav.setScope(el, first);
  if (view.enter) view.enter();
}
const btn = (label, cls, fn, ic) => h('button.f.' + (cls || 'btn'), { on: { click: fn }, tabIndex: -1 }, ic ? icon(ic) : null, h('span', {}, label));
function save(r) {
  if (r.session) { App.session = r.session; Store.set('session', r.session); }
  if (r.devices) App.devices = r.devices;
  if (r.email) App.email = r.email;
}
const thumbOf = (id) => { try { return localStorage.getItem('thumb:' + id); } catch (e) { return null; } };
const saveThumb = (id, d) => { if (d) try { localStorage.setItem('thumb:' + id, d); } catch (e) { /* sin espacio */ } };
const clock = () => new Date().toLocaleTimeString('es', { hour: '2-digit', minute: '2-digit' });

function dialog(title, body, actions, onBack) {
  const prev = { scope: Nav.scope, cur: Nav.current, view: App.view };
  const box = h('div.shade', {}, h('div.dialog', {}, h('h2', {}, title), body, h('div.row', {}, actions.map((a) => btn(a[0], a[2] || 'btn', () => a[1](close))))));
  const me = { key: (k, dir, back) => { if (back) { close(); if (onBack) onBack(); return true; } return false; } };
  function close() { box.remove(); App.view = prev.view; Nav.setScope(prev.scope, prev.cur); }
  root.appendChild(box); App.view = me; Nav.setScope(box);
  return close;
}

// Campo de texto: OK abre el teclado de la TV.
function field(label, type, opts) {
  const input = h('input', { type: type, autocomplete: 'off', tabIndex: -1 });
  Object.keys(opts || {}).forEach((k) => input.setAttribute(k, opts[k]));
  const box = h('div.field.f', { on: { click: () => input.focus() } }, h('label', {}, label), input);
  input.addEventListener('focus', () => { box.classList.add('edit'); Nav.focus(box); });
  input.addEventListener('blur', () => box.classList.remove('edit'));
  return { box: box, input: input };
}

Nav.onKey((k, dir, back, ev) => {
  if (App.view && App.view.key && App.view.key(k, dir, back, ev)) return true;
  if (k >= 49 && k <= 57 && App.view && App.view.numbers) { // teclas 1-9: abrir cámara
    const c = cams()[k - 49];
    if (c) openLive(c.id);
    return true;
  }
  return false;
});

// --- inicio de sesión ----------------------------------------------------------
function loginView(message) {
  const email = field('Correo de tu cuenta TP-Link', 'email', { inputmode: 'email', spellcheck: 'false', autocapitalize: 'off' });
  const pass = field('Contraseña', 'password', {});
  const code = field('Código de verificación', 'text', { inputmode: 'numeric', maxlength: '8' });
  const err = h('p.err', {}, message || '');
  let mfa = null, busy = false;
  code.box.hidden = true;
  email.input.value = App.email || (App.session && App.session.email) || '';
  const eye = btn('Mostrar contraseña', 'link', () => {
    const on = pass.input.type === 'password';
    pass.input.type = on ? 'text' : 'password';
    eye.lastChild.textContent = on ? 'Ocultar contraseña' : 'Mostrar contraseña';
  });
  const go = btn('Iniciar sesión', 'btn.primary.wide', () => submit(false));
  const local = btn('Buscar cámaras sin usar la nube', 'link', () => submit(true));
  local.hidden = true;
  const byMail = btn('No me llega: enviar el código por correo', 'link', () => resend(2));
  const again = btn('Reenviar código', 'link', () => resend(0));
  byMail.hidden = again.hidden = true;
  function showMfa(m, text) {
    mfa = m;
    code.box.hidden = false; again.hidden = false; byMail.hidden = m.type === 2;
    err.textContent = text;
    Nav.focus(code.box);
  }
  async function resend(type) {
    if (busy || !mfa) return;
    busy = true; err.textContent = 'Pidiendo el código…';
    try { await Api.post('/login/code', { email: email.input.value.trim(), password: pass.input.value, mfa: mfa, type: type || mfa.type }); }
    catch (e) {
      if (e.code === 'mfa') showMfa(e.extra, e.message);
      else if (e.code === 'mfa_expired') { mfa = null; code.box.hidden = byMail.hidden = again.hidden = true; err.textContent = e.message; }
      else err.textContent = e.message;
    }
    busy = false;
  }
  email.input.addEventListener('done', () => Nav.focus(pass.box));
  pass.input.addEventListener('done', () => Nav.focus(go));
  code.input.addEventListener('done', () => Nav.focus(go));

  async function submit(isLocal) {
    if (busy) return;
    if (!email.input.value.trim() || !pass.input.value) { err.textContent = 'Escribe tu correo y tu contraseña de Tapo.'; return; }
    busy = true; err.textContent = '';
    go.classList.add('busy'); go.lastChild.textContent = isLocal ? 'Buscando cámaras…' : 'Entrando…';
    try {
      save(await Api.post('/login', { email: email.input.value.trim(), password: pass.input.value, code: code.box.hidden ? '' : code.input.value, mfa: mfa, local: isLocal }));
      pass.input.value = '';
      homeView(); locate();
      return;
    } catch (e) {
      if (e.code === 'mfa') {
        showMfa(e.extra, e.message);
      } else {
        err.textContent = e.message;
        if (['cloud_error', 'cloud_unreachable', 'locked'].indexOf(e.code) >= 0) local.hidden = false;
      }
    }
    busy = false; go.classList.remove('busy'); go.lastChild.textContent = 'Iniciar sesión';
  }

  const el = h('div.login', {},
    h('div.hero', {}, h('div.lens', {}, icon('cam')), h('h1', {}, 'Tus cámaras, en la tele'), h('p', {}, 'Entra con la misma cuenta que usas en la app Tapo del móvil.')),
    h('div.form', {}, h('h2', {}, 'Iniciar sesión'), email.box, pass.box, eye, code.box, err, go, byMail, again, local, h('p.fine', {}, 'App no oficial, sin relación con TP-Link. Tu contraseña se envía solo a TP-Link y no se guarda en la TV.')));
  show({ name: 'login', key: (k, dir, back) => { if (back) exit(); return back; } }, el, email.box);
}

function exit() {
  dialog('¿Salir de la app?', h('p', {}, 'Las cámaras dejarán de verse en la TV.'), [
    ['Salir', () => { if (window.PalmSystem && window.PalmSystem.platformBack) window.PalmSystem.platformBack(); else window.close(); }, 'btn.primary'],
    ['Seguir viendo', (close) => close()]]);
}

// --- marco con menú lateral ------------------------------------------------------
function frame(active, content) {
  const item = (id, ic, label, fn) => h('button.f.tab' + (active === id ? '.sel' : ''), { tabIndex: -1, on: { click: fn } }, icon(ic), h('span', {}, label));
  return h('div.frame', {},
    h('nav.rail', {}, item('home', 'home', 'Inicio', () => homeView()), item('me', 'user', 'Yo', () => meView())),
    h('main.page', {}, content));
}

const preview = new Player({
  playing: () => { const c = preview.card; if (c) { c.classList.add('onair'); c.classList.remove('loading'); } },
  error: () => { const c = preview.card; if (c) c.classList.remove('onair', 'loading'); }
});
let previewTimer = null;
function stopPreview() {
  clearTimeout(previewTimer);
  const c = preview.card;
  if (c) {
    const s = preview.snapshot();
    if (s) { saveThumb(c.camId, s); c.setThumb(s); }
    c.classList.remove('onair', 'loading');
  }
  preview.stop(); preview.card = null; preview.video.remove();
}

function camCard(d, i) {
  const pic = h('div.pic', {}, icon('cam'));
  const st = h('span.st', {}, h('i', {}));
  const text = !d.online && !d.found ? 'Sin conexión' : d.found ? 'En línea' : App.locating ? 'Buscando…' : 'No está en esta red';
  const card = h('button.f.card' + (d.found ? '.ok' : ''), { tabIndex: -1, on: { click: () => openLive(d.id) } },
    h('div.thumb', {}, pic, h('span.badge', {}, 'EN DIRECTO'), i < 9 ? h('span.num', {}, i + 1) : null),
    h('div.meta', {}, h('strong', {}, d.name), st));
  const label = (s) => { st.textContent = ''; st.appendChild(h('i', {})); if (s) st.appendChild(document.createTextNode(s)); };
  label(text);
  card.camId = d.id;
  card.thumb = card.querySelector('.thumb'); card.found = d.found;
  card.live = () => { card.classList.add('onair'); card.classList.remove('loading'); label(text); };
  card.off = (code) => {
    card.classList.remove('onair'); card.classList.toggle('loading', code !== 'cam_auth' && code !== 'cam_locked');
    label(code === 'cam_auth' ? 'Contraseña' : code === 'cam_locked' ? 'Bloqueada' : code === 'cam_other_net' ? 'Otra red' : 'Conectando…');
  };
  card.setThumb = (s) => { pic.style.backgroundImage = 'url(' + s + ')'; pic.classList.add('has'); };
  const t = thumbOf(d.id);
  if (t) card.setThumb(t);
  // TV sin WebCodecs (webOS 22): solo emite la tarjeta en la que te detienes.
  card.addEventListener('navfocus', () => {
    clearTimeout(previewTimer);
    if (!d.found || Wall.supported()) return;
    previewTimer = setTimeout(() => {
      stopPreview();
      preview.card = card; card.classList.add('loading');
      card.querySelector('.thumb').insertBefore(preview.video, card.querySelector('.badge'));
      preview.play(d.id, 'sd');
    }, 800);
  });
  card.addEventListener('navblur', stopPreview);
  return card;
}

function homeView(focusId) {
  const list = cams(), others = App.devices.filter((d) => !d.camera);
  const n = list.filter((d) => d.found).length;
  const cards = list.map(camCard);
  const content = [
    h('header', {}, h('div', {}, h('h1', {}, 'Mi casa'), h('p.sub', {}, App.offline || (list.length ? n + ' de ' + list.length + (list.length === 1 ? ' cámara lista' : ' cámaras listas') : ''))), h('time', {}, clock())),
    list.length ? h('section.grid.n' + (list.length > 6 ? 4 : Math.min(list.length, 3)), {}, cards)
      : h('div.empty', {}, icon('cam'), h('h2', {}, 'No hay cámaras en esta cuenta'), h('p', {}, 'Añádelas en la app Tapo del móvil y pulsa «Buscar de nuevo».'), btn('Buscar de nuevo', 'btn.primary', () => locate(true), 'refresh')),
    others.length ? h('section', {}, h('h2.sec', {}, 'Otros dispositivos'), h('div.others', {}, others.map((d) => h('div.other', {}, icon('plug'), h('div', {}, h('strong', {}, d.name), h('span', {}, (d.model ? d.model + ' · ' : '') + (d.online ? 'En línea' : 'Sin conexión'))))))) : null];
  const el = frame('home', content);
  const first = cards.find((c) => c.camId === (focusId || App.lastCam)) || cards[0] || el.querySelector('.page .f') || el.querySelector('.f');
  const t = setInterval(() => { const x = el.querySelector('time'); if (x) x.textContent = clock(); }, 10000);
  // Todas en directo. Con más de Wall.SIZE cámaras, las del grupo donde está el cursor.
  let group = -1;
  const play = (g) => {
    if (!Wall.supported() || document.hidden) return;
    const on = cards.slice(g * Wall.SIZE, (g + 1) * Wall.SIZE).filter((c) => c.found);
    cards.forEach((c) => c.classList.remove('onair', 'loading'));
    group = g;
    if (!on.length) { Wall.stop(); return; }
    on.forEach((c) => c.classList.add('loading'));
    Wall.start(on.map((c) => ({ camId: c.camId, thumb: c.thumb, live: c.live, off: c.off, setThumb: (s) => { saveThumb(c.camId, s); c.setThumb(s); } })), () => cards.forEach((c) => c.classList.remove('onair', 'loading')));
  };
  cards.forEach((c, i) => c.addEventListener('navfocus', () => { const g = Math.floor(i / Wall.SIZE); if (group >= 0 && g !== group) play(g); }));
  const onVis = () => { if (document.hidden) Wall.stop(); else play(Math.max(0, group)); };
  show({ name: 'home', numbers: true, enter: () => { document.addEventListener('visibilitychange', onVis); play(Math.max(0, Math.floor(cards.indexOf(first) / Wall.SIZE))); },
    leave: () => { clearInterval(t); document.removeEventListener('visibilitychange', onVis); Wall.stop(); stopPreview(); }, key: (k, dir, back) => { if (back) exit(); return back; } }, el, first);
}

// Busca la dirección de cada cámara en la red de casa.
async function locate(loud) {
  if (App.locating) return;
  App.locating = true;
  const repaint = () => { if (App.view && App.view.name === 'home') { const c = Nav.current; homeView(c && c.camId); } else if (App.view && App.view.name === 'me') meView(true); };
  const before = JSON.stringify(App.devices);
  try {
    const a = await Api.post('/devices'); save(a); App.offline = a.offline;
    save(await Api.post('/locate'));
    if (loud) toast(cams().filter((d) => d.found).length + ' de ' + cams().length + ' cámaras encontradas');
  } catch (e) {
    if (e.code === 'token' || e.code === 'no_session') { App.locating = false; loginView(e.message); return; }
    if (loud) toast(e.message);
  }
  App.locating = false;
  if (loud || JSON.stringify(App.devices) !== before || cams().some((d) => !d.found)) repaint();
}

// --- Yo (cuenta) --------------------------------------------------------------
function meView(keep) {
  const row = (ic, title, sub, fn) => h('button.f.item', { tabIndex: -1, on: { click: fn } }, icon(ic), h('div', {}, h('strong', {}, title), h('span', {}, sub)), icon('right'));
  const el = frame('me', [
    h('header', {}, h('div', {}, h('h1', {}, 'Yo'), h('p.sub', {}, App.email)), h('time', {}, clock())),
    h('div.list', {},
      row('refresh', 'Buscar cámaras otra vez', App.locating ? 'Buscando en tu red…' : 'Úsalo si cambiaste el router o añadiste una cámara', () => { toast('Buscando en tu red…'); locate(true); }),
      cams().map((d) => row('cam', d.name, (d.model ? d.model + ' · ' : '') + (d.found ? d.ip : 'No encontrada en esta red') + (d.rtsp ? ' · con cuenta de cámara' : ''), () => rtspDialog(d))),
      row('out', 'Cerrar sesión', 'Borra de esta TV tu cuenta y las imágenes guardadas', logout)),
    h('p.tips', {}, 'Mando: las teclas 1-9 abren una cámara desde cualquier pantalla. Viendo una cámara, ◀ ▶ o CH+/CH− pasan a la siguiente y OK muestra los controles.')]);
  show({ name: 'me', numbers: true, key: (k, dir, back) => { if (back) homeView(); return back; } }, el, keep ? el.querySelector('.item') : null);
  if (!keep) Nav.focus(el.querySelector('.item'));
}

function logout() {
  dialog('¿Cerrar sesión?', h('p', {}, 'Tendrás que volver a escribir tu correo y contraseña.'), [
    ['Cerrar sesión', async (close) => { close(); try { await Api.post('/logout'); } catch (e) { /* se borra igualmente */ } Store.clear(); App.session = null; App.devices = []; App.email = ''; loginView(); }, 'btn.primary'],
    ['Cancelar', (close) => close()]]);
}

function rtspDialog(d, after) {
  const u = field('Usuario de la cuenta de cámara', 'text', { spellcheck: 'false', autocapitalize: 'off' }), p = field('Contraseña de la cuenta de cámara', 'password', {});
  u.input.addEventListener('done', () => Nav.focus(p.box));
  dialog(d.name, h('div', {}, h('p', {}, 'Rellena esto solo si la cámara no se ve. En la app Tapo: Ajustes de la cámara > Ajustes avanzados > Cuenta de cámara.'), u.box, p.box), [
    ['Guardar', async (close) => { try { save(await Api.post('/action', { action: 'rtsp', id: d.id, user: u.input.value.trim(), pass: p.input.value })); close(); toast('Guardado'); if (after) after(); else meView(); } catch (e) { toast(e.message); } }, 'btn.primary'],
    ['Cancelar', (close) => close()]]);
}

// --- directo a pantalla completa -----------------------------------------------
function openLive(id) {
  const d = cams().find((c) => c.id === id);
  if (d) liveView(d);
}

const live = new Player({});
function liveView(d) {
  // Cerrar antes la vista anterior: comparte el reproductor con esta.
  if (App.view && App.view.leave) App.view.leave();
  App.view = null;
  App.lastCam = d.id;
  const list = cams();
  let quality = Store.get('quality') || 'hd', info = null, ptz = false, hideTimer = null, retry = 0, retryTimer = null, alive = true, lastMove = 0, shot = null;
  live.sound = !!Store.get('sound');

  const pic = h('div.still', {});
  const t = thumbOf(d.id);
  if (t) pic.style.backgroundImage = 'url(' + t + ')';
  const status = h('div.status', {}, h('div.spin', {}), h('p', {}, 'Conectando con ' + d.name + '…'));
  const tools = h('div.tools', {}), strip = h('div.strip', {}, list.length > 1 ? list.map((c, i) => {
    const th = h('div.mini', {}, icon('cam')); const s = thumbOf(c.id);
    if (s) { th.style.backgroundImage = 'url(' + s + ')'; th.classList.add('has'); }
    return h('button.f.mc' + (c.id === d.id ? '.sel' : ''), { tabIndex: -1, on: { click: () => { if (c.id === d.id) hide(); else liveView(c); } } }, th, h('span', {}, (i < 9 ? i + 1 + '  ' : '') + c.name));
  }) : []);
  const pad = h('div.pad', {}, ['up', 'left', 'right', 'down'].map((x) => h('button.' + x, { tabIndex: -1, on: { click: () => move(x) } }, icon(x))), h('p', {}, 'Flechas para mover · Atrás para terminar'));
  const top = h('div.top', {}, btn('Inicio', 'chip', () => homeView(d.id), 'left'), h('div.name', {}, h('strong', {}, d.name), h('span.livedot', {}, h('i', {}), 'EN DIRECTO')), h('time', {}, clock()));
  const el = h('div.live', {}, pic, live.video, status, top, pad, h('div.bottom', {}, strip, tools));
  const ct = setInterval(() => { top.querySelector('time').textContent = clock(); }, 10000);

  // Botones
  function drawTools() {
    const cur = Nav.current && Nav.current.toolId;
    tools.textContent = '';
    const add = (id, ic, label, fn) => { const b = btn(label, 'tool', fn, ic); b.toolId = id; tools.appendChild(b); };
    add('sound', live.sound ? 'sound' : 'mute', live.sound ? 'Con sonido' : 'Sin sonido', () => { live.setSound(!live.sound); Store.set('sound', live.sound); drawTools(); });
    add('quality', 'quality', quality === 'hd' ? 'Calidad HD' : 'Calidad SD', () => { quality = quality === 'hd' ? 'sd' : 'hd'; Store.set('quality', quality); drawTools(); connect(); });
    if (info && info.ptz) add('move', 'move', 'Mover', () => setPtz(true));
    if (info && info.presets.length) add('preset', 'pin', 'Posiciones', presets);
    if (info && info.privacy !== null) add('privacy', 'hide', info.privacy ? 'Quitar privacidad' : 'Privacidad', privacy);
    add('home', 'grid', 'Todas', () => homeView(d.id));
    if (Nav.scope === el && el.classList.contains('ui') && (cur || !Nav.current || !Nav.current.isConnected)) Nav.focus(Array.from(tools.children).find((b) => b.toolId === cur) || tools.firstChild);
  }
  async function presets() {
    const box = h('div', {}); let close = null;
    info.presets.forEach((p) => box.appendChild(btn(p.name, 'btn.wide', async () => { close(); try { await Api.post('/action', { action: 'preset', id: d.id, preset: p.id }); } catch (e) { toast(e.message); } }, 'pin')));
    close = dialog('Ir a una posición', box, [['Cancelar', (c) => c()]]);
  }
  async function privacy() {
    const on = !info.privacy;
    try {
      await Api.post('/action', { action: 'privacy', id: d.id, on: on });
      if (!alive) return;
      info.privacy = on; drawTools(); connect();
    } catch (e) { toast(e.message); }
  }

  // Mover la cámara
  function setPtz(on) { ptz = on; el.classList.toggle('ptz', on); if (on) hide(); else ui(); }
  async function move(dir) {
    const now = Date.now();
    if (now - lastMove < 450) return;
    lastMove = now;
    const b = pad.querySelector('.' + dir);
    b.classList.add('hit'); setTimeout(() => b.classList.remove('hit'), 300);
    try { await Api.post('/action', { action: 'move', id: d.id, dir: dir }); } catch (e) { toast(e.message); }
  }

  // Controles: aparecen con OK y se ocultan solos
  function ui() {
    const was = el.classList.contains('ui');
    el.classList.add('ui');
    if (!was) Nav.focus(tools.firstChild);
    clearTimeout(hideTimer); hideTimer = setTimeout(hide, 6000);
  }
  function hide() { clearTimeout(hideTimer); el.classList.remove('ui'); }

  // Conexión y reintentos
  function message(text, spin, action) {
    status.textContent = '';
    if (spin) status.appendChild(h('div.spin', {}));
    status.appendChild(h('p', {}, text));
    if (action) { const b = btn(action[0], 'btn.primary', action[1]); status.appendChild(b); Nav.focus(b); }
    el.classList.remove('playing');
  }
  function connect() {
    clearTimeout(retryTimer);
    el.classList.remove('playing');
    if (info && info.privacy) { live.stop(); message('El modo privacidad está activado: la cámara no graba ni emite.', false, ['Quitar privacidad', privacy]); return; }
    message('Conectando con ' + d.name + '…', true);
    live.setSound(live.sound);
    live.play(d.id, quality);
  }
  live.cb = {
    playing: () => { if (!alive) return; retry = 0; el.classList.add('playing'); status.textContent = ''; if (Nav.current && !Nav.current.isConnected) Nav.focus(tools.firstChild); clearTimeout(shot); shot = setTimeout(() => saveThumb(d.id, live.snapshot()), 3000); },
    error: (e) => {
      if (!alive) return;
      const soft = ['stream_closed', 'stream_timeout', 'cam_offline', 'cam_busy'].indexOf(e.code) >= 0 || !e.code;
      if (soft && retry < 4) { retry++; message('Reconectando con ' + d.name + '…', true); retryTimer = setTimeout(connect, 1200 * retry); }
      else if (e.code === 'cam_auth') { retry = 0; message(e.message + ' Crea una «Cuenta de cámara» en la app Tapo (Ajustes de la cámara > Ajustes avanzados) y escríbela aquí.', false, ['Usar cuenta de cámara', () => rtspDialog(d, connect)]); }
      else { retry = 0; message(e.message, false, ['Reintentar', connect]); }
    }
  };
  async function load() {
    try { const r = await Api.post('/action', { action: 'state', id: d.id }); if (!alive) return; info = r; drawTools(); if (r.privacy) connect(); } catch (e) { /* el vídeo puede funcionar aunque el control no */ }
  }
  function step(n) {
    const i = list.findIndex((c) => c.id === d.id);
    if (list.length > 1) liveView(list[(i + n + list.length) % list.length]);
  }

  const onVis = () => { if (document.hidden) live.stop(); else connect(); };
  const onMouse = () => { if (!ptz) ui(); };
  show({
    name: 'live', numbers: true,
    enter: () => {
      document.addEventListener('visibilitychange', onVis);
      el.addEventListener('mousemove', onMouse);
      drawTools(); connect(); load(); ui();
    },
    leave: () => {
      alive = false;
      saveThumb(d.id, live.snapshot());
      clearTimeout(hideTimer); clearTimeout(retryTimer); clearTimeout(shot); clearInterval(ct);
      document.removeEventListener('visibilitychange', onVis);
      live.cb = {}; live.stop(); live.setSound(false); live.video.remove();
    },
    key: (k, dir, back, ev) => {
      if (k === KEY.CH_UP) { step(1); return true; }
      if (k === KEY.CH_DOWN) { step(-1); return true; }
      if (k === KEY.BLUE) { if (info && info.ptz) setPtz(!ptz); return true; }
      if (k === KEY.GREEN) { live.setSound(!live.sound); Store.set('sound', live.sound); drawTools(); toast(live.sound ? 'Con sonido' : 'Sin sonido'); return true; }
      if (ptz) {
        if (dir) { move(dir); return true; }
        if (back || k === KEY.OK) { if (!ev.repeat) setPtz(false); return true; }
        return false;
      }
      const open = el.classList.contains('ui');
      if (back) { if (open && el.classList.contains('playing')) hide(); else homeView(d.id); return true; }
      if (!el.classList.contains('playing') && status.querySelector('.f')) { ui(); return false; }
      if (!open) {
        if (dir === 'left') step(-1); else if (dir === 'right') step(1); else if (dir || k === KEY.OK) ui(); else return false;
        return true;
      }
      ui();
      return false;
    }
  }, el, null);
}

// --- arranque ------------------------------------------------------------------
Api.onRestart = async () => { if (App.session) save(await Api.post('/restore', { session: App.session })); };
(async () => {
  root.appendChild(h('div.splash', {}, h('div.lens', {}, icon('cam')), h('div.spin', {})));
  try {
    await Api.ready();
    if (!App.session) { loginView(); return; }
    save(await Api.post('/restore', { session: App.session }));
    homeView(); locate();
  } catch (e) {
    if (e.code === 'no_session') { loginView(); return; }
    root.textContent = '';
    const el = h('div.splash', {}, h('h2', {}, 'No se pudo iniciar'), h('p', {}, e.message), btn('Reintentar', 'btn.primary', () => location.reload()));
    show({ name: 'error', key: (k, dir, back) => { if (back) exit(); return back; } }, el);
  }
})();
