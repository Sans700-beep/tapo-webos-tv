'use strict';
// Habla con el servicio que corre dentro de la TV.
const Api = (() => {
  let base = null, token = null, starting = null;

  function boot() {
    const q = new URLSearchParams(location.search);
    if (!window.PalmServiceBridge) { // pruebas en un ordenador
      base = 'http://127.0.0.1:' + q.get('port'); token = q.get('token');
      return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
      const b = new window.PalmServiceBridge();
      const t = setTimeout(() => reject(new Error('El servicio de la TV no arrancó. Cierra la app y vuelve a abrirla.')), 20000);
      b.onservicecallback = (s) => {
        clearTimeout(t);
        let r = {};
        try { r = JSON.parse(s); } catch (e) { /* respuesta vacía */ }
        if (!r.port) { reject(new Error('El servicio de la TV no arrancó' + (r.errorText ? ': ' + r.errorText : '.'))); return; }
        base = 'http://127.0.0.1:' + r.port; token = r.token; resolve();
      };
      b.call('luna://com.micasa.camarastv.service/start', '{}');
      boot.keep = b; // evita que se libere antes de responder
    });
  }
  function ready() { if (!starting) starting = boot().catch((e) => { starting = null; throw e; }); return starting; }

  async function post(path, body, retried) {
    await ready();
    let r;
    try {
      r = await fetch(base + path, { method: 'POST', headers: { 'X-Token': token, 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
    } catch (e) { // la TV pudo haber cerrado el servicio mientras la app estaba en segundo plano
      if (retried) throw new Error('El servicio de la TV no responde.');
      starting = null;
      await ready();
      if (path !== '/restore' && path !== '/login' && Api.onRestart) await Api.onRestart();
      return post(path, body, true);
    }
    const d = await r.json();
    if (d.error) { const e = new Error(d.error.message); e.code = d.error.code; e.extra = d.error.extra; throw e; }
    return d;
  }
  async function stream(id, q, signal) {
    await ready();
    return fetch(base + '/stream?id=' + encodeURIComponent(id) + '&q=' + q, { headers: { 'X-Token': token }, signal: signal });
  }
  async function wallUrl(ids) {
    await ready();
    return { url: base + '/wall?ids=' + ids.map(encodeURIComponent).join(','), token: token };
  }
  setInterval(() => { if (base && !document.hidden) post('/ping').catch(() => {}); }, 20000);
  return { ready: ready, post: post, stream: stream, wallUrl: wallUrl, onRestart: null };
})();

const Store = {
  get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch (e) { return null; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* sin espacio */ } },
  clear() { try { localStorage.clear(); } catch (e) { /* bloqueado */ } }
};
