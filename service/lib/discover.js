'use strict';
// Busca cámaras Tapo en la red local: anuncio UDP (20002) y barrido del puerto de vídeo (8800).
const dgram = require('dgram');
const net = require('net');
const os = require('os');
const fs = require('fs');
const crypto = require('crypto');
const { normMac } = require('./util');

function localNets() {
  if (process.env.TAPO_TEST_HOSTS) return [];
  const out = [];
  const ifs = os.networkInterfaces();
  Object.keys(ifs).forEach((n) => ifs[n].forEach((a) => {
    const v4 = a.family === 'IPv4' || a.family === 4;
    if (v4 && !a.internal && !/^169\.254\./.test(a.address)) out.push(a.address);
  }));
  return out;
}

const CRC = (() => {
  const t = [];
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? (0xedb88320 ^ (c >>> 1)) : c >>> 1; t[n] = c >>> 0; }
  return (b) => { let c = 0xffffffff; for (let i = 0; i < b.length; i++) c = t[(c ^ b[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
})();

// Paquete nuevo: incluye una clave pública, como piden los firmwares recientes.
function keyedQuery() {
  const pem = crypto.generateKeyPairSync('rsa', {
    modulusLength: 1024, publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }
  }).publicKey;
  const body = Buffer.from(JSON.stringify({ params: { rsa_key: pem } }));
  const h = Buffer.alloc(16);
  h[0] = 2; h.writeUInt16BE(1, 2); h.writeUInt16BE(body.length, 4); h[6] = 17;
  crypto.randomBytes(4).copy(h, 8);
  h.writeUInt32BE(0x5a6b7c8d, 12);
  const p = Buffer.concat([h, body]);
  p.writeUInt32BE(CRC(p), 12);
  return p;
}

function udp(ms) {
  return new Promise((resolve) => {
    const found = {};
    const nets = localNets();
    if (!nets.length) { resolve([]); return; }
    const s = dgram.createSocket('udp4');
    const timers = [];
    const end = () => { timers.forEach(clearTimeout); try { s.close(); } catch (e) { /* ya cerrado */ } resolve(Object.keys(found).map((k) => found[k])); };
    s.on('error', end);
    s.on('message', (m, r) => {
      try {
        const res = JSON.parse(m.slice(16).toString('utf8')).result;
        if (res && res.mac) found[r.address] = { ip: r.address, mac: normMac(res.mac), model: res.device_model || '', type: res.device_type || '', tpap: res.tpap || null };
      } catch (e) { /* otro aparato */ }
    });
    s.bind(0, () => {
      try { s.setBroadcast(true); } catch (e) { end(); return; }
      const basic = Buffer.from('020000010000000000000000463cb5d3', 'hex');
      let keyed = null;
      try { keyed = keyedQuery(); } catch (e) { /* sin RSA: basta el básico */ }
      const targets = ['255.255.255.255'].concat(nets.map((a) => a.replace(/\.\d+$/, '.255')));
      const send = () => targets.forEach((t) => { s.send(basic, 20002, t, () => {}); if (keyed) s.send(keyed, 20002, t, () => {}); });
      send(); timers.push(setTimeout(send, 700), setTimeout(send, 1500), setTimeout(end, ms));
    });
  });
}

function open(ip, port, ms) {
  return new Promise((resolve) => {
    const s = net.connect({ host: ip, port: port });
    const end = (v) => { s.destroy(); resolve(v); };
    s.setTimeout(ms, () => end(false));
    s.on('connect', () => end(true));
    s.on('error', () => end(false));
  });
}

async function scan() {
  const ips = [];
  localNets().slice(0, 2).forEach((a) => { const b = a.replace(/\d+$/, ''); for (let i = 1; i < 255; i++) if (b + i !== a) ips.push(b + i); });
  const hits = [];
  const worker = async () => { while (ips.length) { const ip = ips.shift(); if (await open(ip, 8800, 900)) hits.push(ip); } };
  await Promise.all(Array.from({ length: 40 }, worker));
  return hits;
}

function arp() {
  const m = {};
  try {
    fs.readFileSync('/proc/net/arp', 'utf8').split('\n').slice(1).forEach((l) => { const c = l.split(/\s+/); if (c[3]) m[c[0]] = normMac(c[3]); });
  } catch (e) { /* no disponible en la TV */ }
  return m;
}

// Devuelve [{ip, mac?, model?, type?, tpap?}]
async function discover() {
  if (process.env.TAPO_TEST_HOSTS) return JSON.parse(process.env.TAPO_TEST_HOSTS);
  const r = await Promise.all([udp(2600), scan()]);
  const byIp = {};
  r[0].forEach((d) => { byIp[d.ip] = d; });
  const table = arp();
  r[1].forEach((ip) => {
    if (!byIp[ip]) byIp[ip] = { ip: ip, mac: table[ip] || '', model: '', type: 'SMART.IPCAMERA', tpap: null };
    byIp[ip].stream = true;
  });
  return Object.keys(byIp).map((k) => byIp[k]).filter((d) => d.stream || /CAMERA|DOORBELL/i.test(d.type));
}

module.exports = { discover };
