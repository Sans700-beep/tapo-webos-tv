'use strict';
// Pantalla siempre encendida mientras hay cámaras en directo, sin castigar el panel (OLED).
// - El protector de LG pregunta antes de salir; se le dice que no solo si de verdad se ve vídeo.
// - A los 3 minutos sin tocar el mando entra el modo reposo: se apaga todo lo fijo y blanco,
//   baja el brillo y la imagen se desplaza muy despacio para que nada se quede en el mismo sitio.
const Rest = (() => {
  const TV = 'luna://com.webos.service.tvpower/power/', NAME = 'com.micasa.camarastv';
  const STEP = 5000;
  let last = Date.now(), on = false, sub = null, px = null, py = null;
  const me = { WAIT: 180000, asked: 0, held: 0, reg: null, get on() { return on; }, wake: wake, tick: tick };

  const view = () => (App.view && App.view.name) || '';
  function playing() {
    if (document.hidden) return false;
    return !!document.querySelector(view() === 'home' ? '.card.onair' : view() === 'live' ? '.live.playing' : '.none');
  }

  // Va y viene de a hasta b en `min` minutos, a velocidad constante: pasa el mismo tiempo en cada punto.
  function drift(a, b, min) {
    const t = (Date.now() / 60000 / min) % 1;
    return Math.round(a + (b - a) * (t < 0.5 ? t * 2 : 2 - t * 2));
  }
  function place() {
    if (view() === 'live') { // ampliado un 2 % para que al moverse no asomen bordes negros
      const v = document.querySelector('.live > video');
      if (v) v.style.transform = 'translate(' + drift(-18, 18, 7) + 'px,' + drift(-10, 10, 11) + 'px) scale(1.02)';
      return;
    }
    const page = document.querySelector('.page'), grid = document.querySelector('.grid');
    if (!page || !grid) return;
    page.style.transform = '';
    const r = grid.getBoundingClientRect(), m = 24;
    const span = (from, to, size) => (to - from + 2 * m > size ? [-20, 20] : [m - from, size - m - to]);
    const x = span(r.left, r.right, innerWidth), y = span(r.top, r.bottom, innerHeight);
    page.style.transform = 'translate(' + drift(x[0], x[1], 23) + 'px,' + drift(y[0], y[1], 37) + 'px)';
  }
  function tick() {
    if (!on && Date.now() - last >= me.WAIT && playing()) { on = true; document.body.classList.add('rest'); }
    if (on) place();
  }
  function wake() {
    last = Date.now();
    if (!on) return;
    on = false;
    document.body.classList.remove('rest');
    document.querySelectorAll('.page, .live > video').forEach((e) => { e.style.transform = ''; });
  }

  window.addEventListener('keydown', (ev) => {
    // En Inicio, la primera tecla solo despierta la pantalla; los números abren su cámara directamente.
    const eat = on && view() === 'home' && !(ev.keyCode >= 49 && ev.keyCode <= 57);
    wake();
    if (eat) { ev.preventDefault(); ev.stopImmediatePropagation(); }
  }, true);
  window.addEventListener('mousemove', (ev) => { // el navegador repite el evento sin que el puntero se mueva
    if (ev.screenX === px && ev.screenY === py) return;
    px = ev.screenX; py = ev.screenY; wake();
  }, true);
  ['mousedown', 'wheel'].forEach((n) => window.addEventListener(n, wake, true));
  document.addEventListener('visibilitychange', wake);
  setInterval(tick, STEP);

  // La TV rechaza un nombre ya registrado y entonces nunca avisa: cada intento usa uno nuevo.
  function register() {
    const name = NAME + '.' + Date.now(), b = new window.PalmServiceBridge();
    if (sub && sub.cancel) sub.cancel();
    sub = b; me.reg = 'esperando';
    b.onservicecallback = (s) => {
      if (sub !== b) return;
      let m = {};
      try { m = JSON.parse(s); } catch (e) { /* respuesta vacía */ }
      if (m.timestamp === undefined) {
        me.reg = s;
        if (m.returnValue === false) setTimeout(() => { if (sub === b) register(); }, 60000);
        return;
      }
      const hold = playing(), r = new window.PalmServiceBridge();
      me.asked++; if (hold) me.held++;
      me.reply = r; // evita que se libere antes de enviar
      r.onservicecallback = (a) => { me.answer = a; };
      r.call(TV + 'responseScreenSaverRequest', JSON.stringify({ clientName: name, ack: !hold, timestamp: m.timestamp }));
    };
    b.call(TV + 'registerScreenSaverRequest', JSON.stringify({ subscribe: true, clientName: name }));
  }
  if (window.PalmServiceBridge) {
    register();
    document.addEventListener('visibilitychange', () => { if (!document.hidden) register(); });
  }
  return me;
})();
