'use strict';
// Inicio de sesión en la nube de TP-Link y lista de dispositivos de la cuenta.
// El formato de la API es el que documenta el proyecto libre piekstra/tplink-cloud-api (MIT).
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const tls = require('tls');
const { AppError, request } = require('./util');

const CA = [fs.readFileSync(path.join(__dirname, '..', 'certs', 'tplink-ca.pem'))].concat(tls.rootCertificates || []);
const HOST = process.env.TAPO_CLOUD_URL || 'https://n-wap.i.tplinkcloud.com';
const IS_TEST = !!process.env.TAPO_CLOUD_URL;
// Claves que identifican a la aplicación (no al usuario); son públicas.
const ACCESS_KEY = '4d11b6b9d5ea4d19a829adbb9714b057';
const SECRET_KEY = '6ed7d97f3e73467f8a5bab90b577ba4c';
const APP = 'TP-Link_Tapo_Android';
const APP_VER = '3.4.451';

const ERR = { MFA: -20677, TOKEN: -20651, REFRESH: -20655, CREDENTIALS: -20601, LOCKED: -20675, NO_ACCOUNT: -20600 };

function uuid() {
  const b = crypto.randomBytes(16);
  b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
  const h = b.toString('hex');
  return [h.slice(0, 8), h.slice(8, 12), h.slice(12, 16), h.slice(16, 20), h.slice(20)].join('-');
}

// Nunca enviar el token a un servidor que no sea de TP-Link.
function safeHost(u) {
  try {
    const x = new URL(u);
    if (IS_TEST && x.hostname === '127.0.0.1') return x.origin;
    if (x.protocol === 'https:' && /(^|\.)tplinkcloud\.com$/.test(x.hostname)) return x.origin;
  } catch (e) { /* no es una URL */ }
  return null;
}

async function call(base, urlPath, body, termId, token) {
  const json = JSON.stringify(body);
  const contentMd5 = crypto.createHash('md5').update(json).digest('base64');
  const nonce = uuid();
  const ts = '9999999999';
  const sig = crypto.createHmac('sha1', SECRET_KEY).update([contentMd5, ts, nonce, urlPath].join('\n')).digest('hex');
  const q = new URLSearchParams({
    appName: APP, appVer: APP_VER, netType: 'wifi', termID: termId, ospf: 'Android 14',
    brand: 'TPLINK', locale: 'es_ES', model: 'Pixel', termName: 'Pixel', termMeta: 'Pixel'
  });
  if (token) q.set('token', token);
  const u = new URL(base);
  let res;
  try {
    res = await request({
      protocol: u.protocol, hostname: u.hostname, port: u.port || undefined, ca: CA,
      path: urlPath + '?' + q.toString(), timeoutMs: 15000,
      headers: {
        'Content-Type': 'application/json;charset=UTF-8',
        'User-Agent': 'Dalvik/2.1.0 (Linux; U; Android 14; Pixel Build/UP1A)',
        'Content-MD5': contentMd5,
        'X-Authorization': 'Timestamp=' + ts + ', Nonce=' + nonce + ', AccessKey=' + ACCESS_KEY + ', Signature=' + sig
      }
    }, json);
  } catch (e) {
    throw new AppError('cloud_unreachable', 'No se pudo conectar con la nube de Tapo. Comprueba Internet en la TV.');
  }
  let data;
  try { data = JSON.parse(res.body.toString('utf8')); } catch (e) {
    throw new AppError('cloud_error', 'La nube de Tapo respondió algo inesperado (HTTP ' + res.status + ').');
  }
  return data;
}

// La nube real suele responder error_code 0 y poner el error de verdad en result.errorCode.
function codeOf(data) {
  if (data.error_code) return Number(data.error_code);
  return Number((data.result && data.result.errorCode) || 0);
}

function fail(data) {
  const c = codeOf(data), r = data.result || {};
  if (c === ERR.CREDENTIALS || c === ERR.NO_ACCOUNT) {
    const left = Number(r.remainAttempts);
    return new AppError('credentials', 'El correo o la contraseña no son correctos.' + (left > 0 && left < 4 ? ' Te quedan ' + left + ' intentos.' : ''));
  }
  if (c === ERR.LOCKED || (r.lockedMinutes && Number(r.remainAttempts) === 0)) return new AppError('locked', 'Cuenta bloqueada por varios intentos. Espera ' + (r.lockedMinutes || 'unos') + ' minutos.');
  if (c === ERR.TOKEN || c === ERR.REFRESH) return new AppError('token', 'La sesión ha caducado. Vuelve a entrar.');
  return new AppError('cloud_error', 'La nube de Tapo devolvió el error ' + c + '.');
}

// Pide que TP-Link envíe el código: aviso en la app Tapo del móvil (1) o correo (2).
async function sendType(host, email, password, termId, t) {
  const body = { appType: APP, cloudPassword: password, cloudUserName: email, terminalUUID: termId };
  if (t === 2) body.locale = 'es_ES';
  const d = await call(host, '/api/v2/account/' + (t === 1 ? 'getPushVC4TerminalMFA' : 'getEmailVC4TerminalMFA'), body, termId);
  return codeOf(d) === 0 ? d : null;
}

async function sendCode(host, email, password, termId, result) {
  const types = (result && result.supportedMFATypes) || [];
  const order = types.length && types.indexOf(1) < 0 ? [2] : [1, 2];
  for (const t of order) {
    const d = await sendType(host, email, password, termId, t);
    if (d) return { type: t, id: (result && result.MFAProcessId) || (d.result && d.result.MFAProcessId) || '' };
  }
  return { type: order[order.length - 1], id: (result && result.MFAProcessId) || '' };
}

const mfaMsg = (t, hint) => t === 1
  ? 'Te enviamos un aviso a la app Tapo del móvil: ábrela y escribe aquí el código. Si no te llega, pídelo por correo.'
  : 'Escribe el código que te llegó por correo' + (hint ? ' (' + hint + ')' : '') + '. Revisa también la carpeta de spam.';

// Reenvía el código, o lo pide por otro medio (por ejemplo correo si el aviso al móvil no llega).
async function resendCode(email, password, mfa, type) {
  const host = mfa && safeHost(mfa.host);
  if (!host || !mfa.termId) throw new AppError('mfa_expired', 'Vuelve a pulsar Iniciar sesión.');
  const t = type === 1 ? 1 : 2;
  const d = await sendType(host, email, password, mfa.termId, t);
  if (!d) throw new AppError('mfa_send', t === 2 ? 'TP-Link no pudo enviar el correo. Espera un minuto y vuelve a intentarlo.' : 'No se pudo enviar el aviso al móvil. Pídelo por correo.', mfa);
  const m = Object.assign({}, mfa, { type: t, id: mfa.id || (d.result && d.result.MFAProcessId) || '' });
  throw new AppError('mfa', mfaMsg(t, m.hint), m);
}

async function login(email, password, code, mfa) {
  const termId = (mfa && mfa.termId) || uuid();
  let host = (mfa && safeHost(mfa.host)) || null;
  let data;
  if (!host) {
    const st = await call(HOST, '/api/v2/account/getAccountStatusAndUrl', { appType: APP, cloudUserName: email }, termId);
    host = (st.result && safeHost(st.result.appServerUrl)) || HOST;
  }
  if (code && mfa) {
    const body = { appType: APP, cloudPassword: password, cloudUserName: email, code: code, terminalUUID: termId, MFAType: mfa.type || 2, terminalBindEnabled: true };
    if (mfa.id) body.MFAProcessId = mfa.id;
    data = await call(host, '/api/v2/account/checkMFACodeAndLogin', body, termId);
    if (codeOf(data) !== 0) throw new AppError('mfa_code', 'El código no es correcto o ha caducado.');
  } else {
    data = await call(host, '/api/v2/account/login', {
      appType: APP, appVersion: APP_VER, cloudPassword: password, cloudUserName: email, platform: 'Android',
      refreshTokenNeeded: true, supportBindAccount: false, terminalUUID: termId, terminalName: 'LG TV', terminalMeta: 'LG TV'
    }, termId);
    if (codeOf(data) === ERR.MFA || (data.result && data.result.MFAProcessId)) {
      const m = await sendCode(host, email, password, termId, data.result);
      const hint = String((data.result && data.result.mfaEmail) || '').slice(0, 80);
      throw new AppError('mfa', mfaMsg(m.type, hint), { termId: termId, host: host, type: m.type, id: m.id, hint: hint });
    }
    if (codeOf(data) !== 0) throw fail(data);
  }
  if (!data.result || !data.result.token) throw new AppError('cloud_error', 'La nube de Tapo no devolvió la sesión.');
  return { token: data.result.token, refreshToken: data.result.refreshToken || '', host: safeHost(data.result.appServerUrl) || host, termId: termId };
}

async function refresh(s) {
  const data = await call(safeHost(s.host) || HOST, '/api/v2/account/refreshToken', { appType: APP, refreshToken: s.refreshToken, terminalUUID: s.termId }, s.termId);
  if (codeOf(data) !== 0 || !data.result || !data.result.token) throw new AppError('token', 'La sesión ha caducado. Vuelve a iniciar sesión.');
  return Object.assign({}, s, { token: data.result.token, refreshToken: data.result.refreshToken || s.refreshToken });
}

// La nube manda los nombres en base64 para los equipos Tapo.
function decodeAlias(a) {
  if (!a) return '';
  if (/^[A-Za-z0-9+/]+={0,2}$/.test(a) && a.length % 4 === 0) {
    const b = Buffer.from(a, 'base64');
    const t = b.toString('utf8');
    if (b.toString('base64') === a && t.indexOf('�') < 0 && !/[\x00-\x1f]/.test(t)) return t;
  }
  return a;
}

const isCamera = (type) => /IPCAMERA|DOORBELL/i.test(type || '');

async function devices(s) {
  const host = safeHost(s.host) || HOST;
  let data = await call(host, '/', { method: 'getDeviceList' }, s.termId, s.token);
  if (codeOf(data) === ERR.TOKEN) throw fail(data);
  if (codeOf(data) !== 0 || !data.result || !(data.result.deviceList || []).length) {
    const d2 = await call(host, '/api/v2/common/getDeviceListByPage', { index: 0, limit: 100 }, s.termId, s.token);
    if (codeOf(d2) === 0) data = d2;
  }
  if (codeOf(data) !== 0) throw fail(data);
  return ((data.result && data.result.deviceList) || []).map((d) => ({
    id: String(d.deviceId || d.deviceMac),
    name: decodeAlias(d.alias) || d.deviceName || d.deviceModel || 'Dispositivo',
    model: d.deviceModel || d.deviceName || '',
    mac: d.deviceMac || '',
    type: d.deviceType || '',
    camera: isCamera(d.deviceType),
    online: d.status === 1
  }));
}

module.exports = { login, resendCode, refresh, devices, decodeAlias, isCamera, safeHost };
