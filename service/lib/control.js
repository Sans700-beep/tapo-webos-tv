'use strict';
// Control local de la cámara (puerto 443): mover, posiciones guardadas y modo privacidad.
const crypto = require('crypto');
const { AppError, SHA256, md5hex, request } = require('./util');
const tpap = require('./tpap');

const UA = 'Tapo CameraClient Android';
const MAX_FAILS = 2; // las cámaras se bloquean tras varios intentos: no insistir

class Control {
  constructor(ip, hashes, port) {
    this.ip = ip; this.port = port || 443; this.h = hashes;
    this.s = null; this.fails = 0; this.queue = Promise.resolve();
  }

  post(path, body, headers) {
    const referer = 'https://' + this.ip + ':' + this.port;
    return request({
      protocol: 'https:', hostname: this.ip, port: this.port, path: path, timeoutMs: 7000,
      // El certificado de la cámara es autofirmado y sólo se habla con ella en la red local.
      rejectUnauthorized: false, minVersion: 'TLSv1', ciphers: 'DEFAULT@SECLEVEL=0',
      headers: Object.assign({ 'User-Agent': UA, Referer: referer, requestByApp: 'true', Accept: 'application/json', 'Content-Type': 'application/json; charset=UTF-8' }, headers)
    }, body);
  }

  async loginPost(params) {
    const r = await this.post('/', JSON.stringify({ method: 'login', params: params }));
    try { return JSON.parse(r.body.toString('utf8')); } catch (e) { throw new AppError('cam', 'La cámara respondió algo inesperado.'); }
  }

  lockout(r) {
    const d = (r.result && r.result.data) || r.data || r.error_info || {};
    if (Number(d.sec_left) > 0) throw new AppError('cam_locked', 'La cámara está bloqueada ' + Math.ceil(d.sec_left / 60) + ' min por intentos fallidos.');
  }

  async login() {
    if (this.fails >= MAX_FAILS) throw new AppError('cam_auth', 'La cámara no acepta tu cuenta. Activa «Compatibilidad con terceros» en la app Tapo (Yo > Servicios de terceros).');
    const cnonce = crypto.randomBytes(8).toString('hex').toUpperCase();
    const a = await this.loginPost({ encrypt_type: '3', username: 'admin', cnonce: cnonce });
    this.lockout(a);
    if (a.error_code === -40211 || a.error_code === -40209) return this.loginTpap();
    const d = a.result && a.result.data;
    if (!d || !d.nonce || !d.device_confirm) throw new AppError('cam', 'Esta cámara usa un control que aún no conozco.');
    const pw = [this.h.sha256, this.h.md5.toUpperCase()].find((p) => SHA256(cnonce + p + d.nonce) + d.nonce + cnonce === d.device_confirm);
    if (!pw) { this.fails++; throw new AppError('cam_auth', 'La cámara no acepta la contraseña de tu cuenta.'); }
    const b = await this.loginPost({ cnonce: cnonce, encrypt_type: '3', digest_passwd: SHA256(pw + cnonce + d.nonce) + cnonce + d.nonce, username: 'admin' });
    if (b.error_code !== 0 || !b.result || !b.result.stok) { this.fails++; this.lockout(b); throw new AppError('cam_auth', 'La cámara rechazó el inicio de sesión.'); }
    const hk = SHA256(cnonce + pw + d.nonce);
    const k = (t) => crypto.createHash('sha256').update(t + cnonce + d.nonce + hk).digest().slice(0, 16);
    this.s = { kind: 'v3', stok: b.result.stok, seq: Number(b.result.start_seq), key: k('lsk'), iv: k('ivb'), pw: pw, cnonce: cnonce };
    this.fails = 0;
  }

  async loginTpap() {
    let last = null;
    for (const pass of [this.h.md5, this.h.sha256]) {
      const userRandom = crypto.randomBytes(32).toString('base64');
      const r = await this.loginPost({ sub_method: 'pake_register', username: md5hex('admin'), user_random: userRandom, cipher_suites: [1], encryption: ['aes_128_ccm'], passcode_type: 'userpw' });
      this.lockout(r);
      if (!r.result) throw new AppError('cam', 'La cámara rechazó la conexión (' + r.error_code + ').');
      const c = tpap.client(r.result, userRandom, tpap.credentialFor(pass, r.result.extra_crypt));
      const s = await this.loginPost({ sub_method: 'pake_share', user_share: c.Xb.toString('base64'), user_confirm: c.userConfirm.toString('base64') });
      if (s.result) {
        const dc = Buffer.from(s.result.dev_confirm || '', 'base64');
        if (dc.length !== 32 || !crypto.timingSafeEqual(dc, c.devConfirm)) throw new AppError('cam', 'La cámara no se pudo verificar.');
        this.s = { kind: 'tpap', stok: s.result.stok, seq: Number(s.result.start_seq), key: c.key, nonce: c.nonce };
        this.fails = 0;
        return;
      }
      this.lockout(s); last = s;
      if (s.error_code !== -40401) break;
    }
    this.fails++;
    throw new AppError('cam_auth', 'La cámara rechazó el inicio de sesión (' + (last && last.error_code) + ').');
  }

  async roundTrip(req) {
    const s = this.s;
    const path = '/stok=' + s.stok + '/ds';
    if (s.kind === 'tpap') {
      const r = await this.post(path, tpap.seal(s.key, s.nonce, s.seq++, Buffer.from(JSON.stringify(req))), { 'Content-Type': 'application/octet-stream', Accept: 'application/octet-stream' });
      if (r.body[0] === 0x7b || r.body.length < 21) { let c = -1; try { c = JSON.parse(r.body.toString()).error_code; } catch (e) { /* vacío */ } return { error_code: c }; }
      return JSON.parse(tpap.unseal(s.key, s.nonce, r.body).toString('utf8'));
    }
    const ci = crypto.createCipheriv('aes-128-cbc', s.key, s.iv);
    const payload = Buffer.concat([ci.update(JSON.stringify(req)), ci.final()]).toString('base64');
    const body = JSON.stringify({ method: 'securePassthrough', params: { request: payload } });
    const seq = s.seq++;
    const tag = SHA256(SHA256(s.pw + s.cnonce) + body + seq);
    const r = JSON.parse((await this.post(path, body, { Seq: String(seq), Tapo_tag: tag })).body.toString('utf8'));
    if (!r.result || !r.result.response) return r;
    const de = crypto.createDecipheriv('aes-128-cbc', s.key, s.iv);
    return JSON.parse(Buffer.concat([de.update(Buffer.from(r.result.response, 'base64')), de.final()]).toString('utf8'));
  }

  // Las órdenes van de una en una: la cámara numera cada mensaje.
  call(method, params) {
    const run = async () => {
      for (let i = 0; i < 2; i++) {
        if (!this.s) await this.login();
        let r;
        try { r = await this.roundTrip({ method: 'multipleRequest', params: { requests: [{ method: method, params: params }] } }); } catch (e) { this.s = null; if (i) throw e; continue; }
        if (r.error_code && r.error_code !== 0) { this.s = null; if (i) throw new AppError('cam', 'La cámara devolvió el error ' + r.error_code); continue; }
        const x = ((r.result && r.result.responses) || [])[0] || {};
        if (x.error_code) throw new AppError('cam', 'La cámara devolvió el error ' + x.error_code, { code: x.error_code });
        return x.result || {};
      }
      throw new AppError('cam', 'La cámara no respondió.');
    };
    const p = this.queue.then(run, run);
    this.queue = p.catch(() => {});
    return p;
  }

  async info() {
    const b = ((await this.call('getDeviceInfo', { device_info: { name: ['basic_info'] } })).device_info || {}).basic_info || {};
    return { name: b.device_alias || '', model: b.device_model || '', mac: b.mac || '', id: b.dev_id || '' };
  }
  async privacy() { return ((await this.call('getLensMaskConfig', { lens_mask: { name: ['lens_mask_info'] } })).lens_mask || {}).lens_mask_info.enabled === 'on'; }
  setPrivacy(on) { return this.call('setLensMaskConfig', { lens_mask: { lens_mask_info: { enabled: on ? 'on' : 'off' } } }); }
  move(x, y) { return this.call('motorMove', { motor: { move: { x_coord: String(x), y_coord: String(y) } } }); }
  async presets() {
    const p = ((await this.call('getPresetConfig', { preset: { name: ['preset'] } })).preset || {}).preset || {};
    return (p.id || []).map((id, i) => ({ id: String(id), name: (p.name || [])[i] || 'Posición ' + (i + 1) }));
  }
  goPreset(id) { return this.call('motorMoveToPreset', { preset: { goto_preset: { id: String(id) } } }); }
}

module.exports = { Control };
