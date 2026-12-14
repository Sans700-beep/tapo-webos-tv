'use strict';
const ICON_PATHS = {
  home: '<path d="M4 11.2 12 4.5l8 6.7V19a1.5 1.5 0 0 1-1.5 1.5h-4V15h-5v5.5h-4A1.5 1.5 0 0 1 4 19z"/>',
  user: '<circle cx="12" cy="8.2" r="3.9"/><path d="M4.5 20.2c.7-4 3.7-6 7.5-6s6.800 2 7.500 6"/>',
  cam: '<circle cx="12" cy="9.500" r="6"/><circle cx="12" cy="9.500" r="2.300"/><path d="M8 20.500h8M12 15.500v5"/>',
  sound: '<path d="M4 9.500v5h3.500L12 18.500v-13L7.500 9.500z"/><path d="M15.500 9a4.200 4.200 0 0 1 0 6M18 6.500a7.800 7.800 0 0 1 0 11"/>',
  mute: '<path d="M4 9.500v5h3.500L12 18.500v-13L7.500 9.500z"/><path d="m16 9.500 5 5M21 9.500l-5 5"/>',
  quality: '<rect x="3" y="6" width="18" height="12" rx="2.500"/><path d="M7 9.500v5M7 12h3M10 9.500v5M13.500 9.500v5h1.200a2.500 2.500 0 0 0 0-5z"/>',
  move: '<circle cx="12" cy="12" r="2.200"/><path d="m9.500 5.500 2.500-2.500 2.500 2.500M9.500 18.500l2.500 2.500 2.500-2.500M5.500 9.500 3 12l2.500 2.500M18.500 9.500 21 12l-2.500 2.500"/>',
  pin: '<path d="M12 21s6.500-6 6.500-11.200A6.500 6.500 0 0 0 5.500 9.800C5.500 15 12 21 12 21z"/><circle cx="12" cy="9.800" r="2.300"/>',
  hide: '<path d="M3 12s3.300-6 9-6 9 6 9 6-3.300 6-9 6-9-6-9-6z"/><circle cx="12" cy="12" r="2.600"/><path d="M4.500 4.500l15 15"/>',
  grid: '<rect x="4" y="4" width="7" height="7" rx="2"/><rect x="13" y="4" width="7" height="7" rx="2"/><rect x="4" y="13" width="7" height="7" rx="2"/><rect x="13" y="13" width="7" height="7" rx="2"/>',
  refresh: '<path d="M19.500 12a7.500 7.500 0 1 1-2.300-5.400M19.500 3.500v4h-4"/>',
  out: '<path d="M10 4.500H6A1.500 1.500 0 0 0 4.500 6v12A1.500 1.500 0 0 0 6 19.500h4M14.500 8l4 4-4 4M18.500 12H9.500"/>',
  plug: '<path d="M9 3.500v4M15 3.500v4M6.500 7.500h11V12a5.500 5.500 0 0 1-11 0zM12 17.500v3"/>',
  wifi: '<path d="M3.500 9.500a12.500 12.500 0 0 1 17 0M6.500 13a8 8 0 0 1 11 0M9.500 16.300a3.800 3.800 0 0 1 5 0"/><circle cx="12" cy="19.300" r=".6"/>',
  up: '<path d="m6 15 6-6 6 6"/>', down: '<path d="m6 9 6 6 6-6"/>', left: '<path d="m15 6-6 6 6 6"/>', right: '<path d="m9 6 6 6-6 6"/>'
};
function icon(name) {
  const s = document.createElement('span');
  s.className = 'ic';
  s.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">' + (ICON_PATHS[name] || '') + '</svg>';
  return s;
}
// Crea elementos sin interpretar HTML: los nombres de las cámaras llegan de fuera.
function h(tag, props) {
  const parts = tag.split('.');
  const e = document.createElement(parts[0] || 'div');
  if (parts.length > 1) e.className = parts.slice(1).join(' ');
  Object.keys(props || {}).forEach((k) => {
    if (k === 'on') Object.keys(props.on).forEach((ev) => e.addEventListener(ev, props.on[ev]));
    else if (k in e && k !== 'style') e[k] = props[k];
    else e.setAttribute(k, props[k]);
  });
  for (let i = 2; i < arguments.length; i++) {
    const c = arguments[i];
    (Array.isArray(c) ? c : [c]).forEach((x) => { if (x !== null && x !== undefined && x !== false) e.appendChild(typeof x === 'object' ? x : document.createTextNode(String(x))); });
  }
  return e;
}
