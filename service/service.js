'use strict';
// Servicio que la TV arranca junto con la app.
const Service = require('webos-service');
const pkg = require('./package.json');
const { start, state } = require('./lib/server');

const service = new Service(pkg.name);
let running = null, activity = null, timer = null;

// webOS cierra los servicios inactivos a los 5 segundos: mientras la app esté abierta, se mantiene vivo.
function keepAlive() {
  if (!activity) service.activityManager.create('tapotv-keepalive', (a) => { activity = a; });
  if (timer) return;
  timer = setInterval(() => {
    if (Date.now() - state.lastPing < 90000) return;
    clearInterval(timer); timer = null;
    const r = running; running = null;
    if (r) r.then((x) => x.server.close(), () => {});
    if (activity) { service.activityManager.complete(activity, () => {}); activity = null; }
  }, 15000);
}

service.register('start', (message) => {
  state.lastPing = Date.now();
  keepAlive();
  if (!running) running = start(0);
  running.then((r) => message.respond({ returnValue: true, port: r.port, token: r.token }),
    (e) => { running = null; message.respond({ returnValue: false, errorText: String(e && e.message) }); });
});

process.on('unhandledRejection', (e) => console.error('unhandledRejection', e && e.message));
