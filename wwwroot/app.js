'use strict';

// ---------- Utilidades ----------
const $ = (sel, root = document) => root.querySelector(sel);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const clock = (s) => {
  s = Math.max(0, Math.floor(s || 0));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), ss = s % 60;
  return (h ? h + ':' + String(m).padStart(2, '0') : String(m).padStart(2, '0')) + ':' + String(ss).padStart(2, '0');
};
const num = (n, d = 0) => (n ?? 0).toLocaleString('es-ES', { minimumFractionDigits: d, maximumFractionDigits: d });
const kfmt = (n) => n >= 1000 ? num(n / 1000, 1) + ' k' : num(n);
const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { } }
};
function toast(text, ms = 2600) {
  document.querySelectorAll('.toast').forEach(x => x.remove());
  const t = document.createElement('div');
  t.className = 'toast'; t.setAttribute('role', 'status'); t.textContent = text;
  document.body.appendChild(t);
  requestAnimationFrame(() => t.classList.add('show'));
  setTimeout(() => { t.classList.remove('show'); setTimeout(() => t.remove(), 250); }, ms);
}
// Datos sueltos (posición, modo, duración, fecha) separados por espacio, sin puntos medios.
const meta = (parts, cls = 'meta') => `<span class="${cls}">${parts.filter(Boolean).map(x => `<span>${x}</span>`).join('')}</span>`;

// ---------- Comunicación con el programa (C#) ----------
const host = (() => {
  const wv = window.chrome && window.chrome.webview;
  let next = 1;
  const waiting = new Map();
  const listeners = {};
  if (wv) {
    wv.addEventListener('message', (e) => {
      const m = e.data;
      if (m && m.id && waiting.has(m.id)) {
        const { resolve, reject } = waiting.get(m.id);
        waiting.delete(m.id);
        m.ok ? resolve(m.datos) : reject(new Error(m.error || 'Error'));
      } else if (m && m.tipo) {
        (listeners[m.tipo] || []).forEach(fn => fn(m));
      }
    });
  }
  return {
    available: !!wv,
    call(tipo, args = {}, timeout = 120000) {
      if (!wv) return Promise.reject(new Error('Sin conexión con el programa'));
      const id = next++;
      return new Promise((resolve, reject) => {
        waiting.set(id, { resolve, reject });
        wv.postMessage(Object.assign({ id, tipo }, args));
        if (timeout) setTimeout(() => { if (waiting.has(id)) { waiting.delete(id); reject(new Error('El programa no responde')); } }, timeout);
      });
    },
    on(tipo, fn) { (listeners[tipo] = listeners[tipo] || []).push(fn); },
    async readJson(carpeta, archivo) {
      const text = await host.call('leer', { carpeta, archivo });
      if (!text) return null;
      try { return JSON.parse(text); } catch { return null; }
    }
  };
})();

// ---------- Data Dragon: iconos y datos oficiales de Riot ----------
const DD = (() => {
  const BASE = 'https://ddragon.leagueoflegends.com';
  let version = store.get('dd.version', '16.24.1');
  let champs = null, champByKey = null, items = null, spells = null, runes = null;
  const champDetail = {};
  let ready = null;

  async function getJson(url) {
    const r = await fetch(url);
    if (!r.ok) throw new Error(r.status + ' ' + url);
    return r.json();
  }

  function init() {
    if (ready) return ready;
    ready = (async () => {
      try {
        const vs = await getJson(BASE + '/api/versions.json');
        if (Array.isArray(vs) && vs.length) { version = vs[0]; store.set('dd.version', version); }
      } catch { /* sin internet: se usa la última versión conocida */ }
      const lang = 'es_ES';
      const [c, i, s, r] = await Promise.allSettled([
        getJson(`${BASE}/cdn/${version}/data/${lang}/champion.json`),
        getJson(`${BASE}/cdn/${version}/data/${lang}/item.json`),
        getJson(`${BASE}/cdn/${version}/data/${lang}/summoner.json`),
        getJson(`${BASE}/cdn/${version}/data/${lang}/runesReforged.json`)
      ]);
      if (c.status === 'fulfilled') {
        champs = c.value.data; champByKey = {};
        for (const id in champs) champByKey[champs[id].key] = id;
      }
      if (i.status === 'fulfilled') items = i.value.data;
      if (s.status === 'fulfilled') {
        spells = {};   // por nombre ("SummonerFlash", del juego) y por número ("4", del cliente)
        for (const k in s.value.data) { const sp = s.value.data[k]; spells[sp.id] = sp; spells[sp.key] = sp; }
      }
      if (r.status === 'fulfilled') {
        runes = {};
        for (const tree of r.value) {
          runes[tree.id] = { name: tree.name, icon: tree.icon };
          for (const slot of tree.slots) for (const rr of slot.runes) runes[rr.id] = { name: rr.name, icon: rr.icon };
        }
      }
    })();
    return ready;
  }

  // El id interno a veces no coincide con el nombre ("MonkeyKing" = Wukong): se corrige con los datos de Riot.
  function champId(id) {
    if (!id) return '';
    if (!champs || champs[id]) return id;
    const low = String(id).toLowerCase().replace(/[^a-z]/g, '');
    for (const k in champs) if (k.toLowerCase() === low || champs[k].name.toLowerCase().replace(/[^a-z]/g, '') === low) return k;
    return id;
  }

  return {
    init,
    get version() { return version; },
    champName: (id) => (champs && champs[champId(id)] ? champs[champId(id)].name : id),
    champImg: (id) => id ? `${BASE}/cdn/${version}/img/champion/${champId(id)}.png` : '',
    profileIcon: (id) => `${BASE}/cdn/${version}/img/profileicon/${Number(id) || 29}.png`,
    splash: (id) => id ? `${BASE}/cdn/img/champion/splash/${champId(id)}_0.jpg` : '',
    champIdFromKey: (key) => champByKey ? champByKey[String(key)] : null,
    champ: (id) => { const c = champs && champs[champId(id)]; return c ? { id: c.id, key: +c.key, name: c.name, tags: c.tags || [], info: c.info, range: c.stats ? c.stats.attackrange : 500 } : null; },
    allChamps: () => champs ? Object.values(champs).map(c => ({ id: c.id, key: +c.key, name: c.name, tags: c.tags || [], info: c.info, range: c.stats ? c.stats.attackrange : 500 })) : [],
    itemImg: (id) => `${BASE}/cdn/${version}/img/item/${id}.png`,
    itemName: (id) => items && items[id] ? items[id].name : 'Objeto ' + id,
    itemGold: (id) => items && items[id] ? items[id].gold.total : 0,
    hasItems: () => !!items,
    // Componentes de un objeto (y los componentes de esos), para saber qué se gasta al construirlo.
    itemParts(id) {
      const out = new Set();
      const walk = (x) => { const it = items && items[x]; if (!it || !it.from) return; for (const c of it.from) if (!out.has(+c)) { out.add(+c); walk(c); } };
      walk(id);
      return out;
    },
    isTrinket: (id) => [3340, 3363, 3364, 3330, 3513].includes(+id) || !!(items && items[id] && (items[id].tags || []).includes('Trinket')),
    itemStacks: (id) => [2003, 2055, 2010].includes(+id) ? 5 : (items && items[id] && items[id].stacks > 1 ? items[id].stacks : 1),
    spellImg: (id) => spells && spells[id] ? `${BASE}/cdn/${version}/img/spell/${spells[id].image.full}` : '',
    spellName: (id) => spells && spells[id] ? spells[id].name : id,
    runeImg: (id) => runes && runes[id] ? `${BASE}/cdn/img/${runes[id].icon}` : '',
    runeName: (id) => runes && runes[id] ? runes[id].name : '',
    mapImg: () => `${BASE}/cdn/${version}/img/map/map11.png`,
    async abilities(id) {
      id = champId(id);
      if (champDetail[id]) return champDetail[id];
      try {
        const d = await getJson(`${BASE}/cdn/${version}/data/es_ES/champion/${id}.json`);
        const c = d.data[id];
        champDetail[id] = c.spells.map(s => ({ name: s.name, img: `${BASE}/cdn/${version}/img/spell/${s.image.full}` }));
      } catch { champDetail[id] = null; }
      return champDetail[id];
    }
  };
})();

// Icono con plan B (iniciales) si no hay internet.
function icon(src, label, cls = '') {
  const initials = esc(String(label || '?').slice(0, 2));
  if (!src) return `<span class="ico ${cls}" title="${esc(label)}">${initials}</span>`;
  return `<img class="ico ${cls}" src="${esc(src)}" alt="${esc(label)}" title="${esc(label)}" loading="lazy" onerror="this.outerHTML='<span class=&quot;ico ${cls}&quot;>${initials}</span>'">`;
}
const champIcon = (id, cls = '') => icon(DD.champImg(id), DD.champName(id), cls);
const itemIcon = (id, cls = 'sm') => id ? icon(DD.itemImg(id), DD.itemName(id), cls) : `<span class="ico ${cls}" aria-hidden="true"></span>`;

// ---------- Estado de la grabación (cabecera) ----------
const recStatus = (() => {
  let last = { estado: 'esperando' };
  function render() {
    const el = $('#rec-status');
    const st = norm(last);
    el.classList.toggle('live', st.estado === 'grabando');
    let html;
    if (st.estado === 'grabando') {
      const key = store.get('teclaClip', 'F8');
      html = `<span class="dot" aria-hidden="true"></span><span class="time num" title="Grabando ${esc(DD.champName(st.campeonId) || st.campeon || '')}">${clock(st.tiempo)}</span>${key ? `<span class="hint-k" title="Pulsa ${esc(key)} en el juego para guardar un clip">${esc(key)} clip</span>` : ''}
              <button class="btn sm" id="btn-parar" title="Parar la grabación">${ico('square', 14)}<span class="sr">Parar</span></button>`;
    } else if (st.estado === 'guardando') {
      html = `<span class="dot on" aria-hidden="true"></span><span>Guardando</span>`;
    } else if (st.estado === 'apagado') {
      html = `<span class="dot" aria-hidden="true"></span><span title="La grabación automática está apagada (Ajustes)">Apagado</span>`;
    } else {
      html = `<span class="dot on" aria-hidden="true"></span><span title="Graba sola cada partida que empieces">Esperando partida</span>`;
    }
    if (st.error) html += `<span class="warn" title="${esc(st.error)}">${ico('circle-alert', 16)}<span class="sr">Problema con el vídeo</span></span>`;
    el.innerHTML = html;
    const b = $('#btn-parar');
    if (b) b.onclick = () => host.call('parar').catch(e => toast(e.message));
  }
  function norm(s) {
    return {
      estado: s.Estado || s.estado, campeon: s.Campeon || s.campeon, campeonId: s.CampeonId || s.campeonId,
      tiempo: s.Tiempo ?? s.tiempo, conVideo: s.ConVideo ?? s.conVideo, error: s.Error || s.error
    };
  }
  host.on('estado', (m) => { last = m.datos || {}; render(); });
  return {
    async start() { try { last = await host.call('estado'); } catch { } render(); },
    get current() { return norm(last); }
  };
})();

// ---------- Rutas ----------
const app = {
  game: store.get('ultimaPartida', null),
  views: {},
  setGame(carpeta) { app.game = carpeta; store.set('ultimaPartida', carpeta); },
  async route() {
    const parts = location.hash.replace(/^#\/?/, '').split('/');
    let name = parts[0] || 'biblioteca';
    const arg = parts[1] ? decodeURIComponent(parts[1]) : null;
    if ((name === 'partida' || name === 'estadisticas') && arg) app.setGame(arg);
    if ((name === 'partida' || name === 'estadisticas') && !arg && app.game) {
      location.replace(`#/${name}/${encodeURIComponent(app.game)}`); return;
    }
    if (!app.views[name]) name = 'biblioteca';
    document.querySelectorAll('[data-nav]').forEach(a => {
      a.classList.toggle('active', a.dataset.nav === name);
      if (a.classList.contains('needs-game')) {
        a.classList.toggle('disabled', !app.game);
        if (app.game) a.href = `#/${a.dataset.nav}/${encodeURIComponent(app.game)}`;
      }
    });
    if (app.current && app.current.leave) app.current.leave();
    const view = $('#view');
    view.className = 'view';
    view.innerHTML = '';
    app.current = app.views[name];
    try { await app.current.enter(view, arg); }
    catch (e) { view.innerHTML = `<div class="empty"><span class="e-ico">${ico('circle-alert', 26)}</span><h2>Algo ha fallado</h2><p>${esc(e.message)}</p><div class="e-acts"><a class="btn" href="#/biblioteca">Volver a tus partidas</a></div></div>`; }
  }
};

// ---------- Conversión de replays a vídeo (estado compartido) ----------
const conv = (() => {
  const map = new Map();
  const subs = new Set();
  const norm = (x) => ({
    id: Number(x.IdPartida ?? x.idPartida), carpeta: x.Carpeta ?? x.carpeta, estado: x.Estado ?? x.estado,
    mensaje: x.Mensaje ?? x.mensaje ?? '', pct: Math.round((x.Progreso ?? x.progreso ?? 0) * 100), enCola: x.EnCola ?? x.enCola ?? 0
  });
  const ACTIVE = ['en cola', 'preparando', 'descargando', 'abriendo', 'grabando', 'guardando'];
  function set(x) {
    const c = norm(x);
    map.set(c.id, c);
    if (c.carpeta && (c.estado === 'lista' || c.estado === 'error')) Game.invalidate(c.carpeta);
    subs.forEach(fn => { try { fn(c); } catch { } });
  }
  host.on('conversion', (m) => set(m.datos || {}));
  return {
    async start() { try { (await host.call('conversiones') || []).forEach(set); } catch { } },
    get: (id) => map.get(Number(id)),
    active: (id) => { const c = map.get(Number(id)); return !!c && ACTIVE.includes(c.estado); },
    on(fn) { subs.add(fn); return () => subs.delete(fn); },
    async convert(id, campeonId) {
      try { await host.call('convertir', { idPartida: Number(id), campeonId }); }
      catch (e) { toast(e.message); }
    },
    cancel: (id) => host.call('cancelarConversion', { idPartida: Number(id) }).catch(e => toast(e.message)),
    // Barra de progreso + texto + botón cancelar (o el error de la última vez).
    html(id) {
      const c = map.get(Number(id));
      if (!c) return '';
      if (ACTIVE.includes(c.estado)) {
        return `<span class="conv" data-conv="${c.id}"><span class="conv-bar"><span style="width:${Math.max(3, c.pct)}%"></span></span>
          <span class="conv-msg">${esc(c.mensaje || c.estado)}${c.enCola ? `, ${c.enCola} más en cola` : ''}</span>
          <button class="btn ghost sm" data-cancel="${c.id}">${ico('x', 14)}Cancelar</button></span>`;
      }
      if (c.estado === 'error') return `<span class="conv err" data-conv="${c.id}"><span class="conv-msg neg">${esc(c.mensaje)}</span><button class="btn ghost sm" data-log title="Abre el registro con los detalles técnicos">Ver detalles</button></span>`;
      return '';
    }
  };
})();

const UNAVAILABLE = ['incompatible', 'missingOrExpired', 'lost', 'unsupported', 'error'];
const POS = { TOP: 'Línea superior', JUNGLE: 'Jungla', MIDDLE: 'Línea central', BOTTOM: 'Tirador', UTILITY: 'Apoyo' };
const champOf = (p) => p.campeonId && !/^\d+$/.test(String(p.campeonId)) ? p.campeonId : (DD.champIdFromKey(p.campeonKey || p.campeonId) || p.campeonId || '');
const rivalOf = (p) => p.rivalId || (p.rivalKey ? DD.champIdFromKey(p.rivalKey) : '') || '';
const whenText = (iso) => {
  const date = iso ? new Date(iso) : null;
  return date && !isNaN(date) ? date.toLocaleDateString('es-ES', { day: 'numeric', month: 'short' }) + ', ' + date.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' }) : '';
};

async function exportFile(carpeta, archivo, nombre) {
  try {
    const dest = await host.call('exportar', { carpeta, archivo, nombre }, 0);
    if (dest) toast('Guardado en ' + dest, 4000);
  } catch (e) { toast(e.message); }
}

// ---------- Menús y ventanas pequeñas ----------
// Menú desplegable junto a un botón. items: [{ label, icon, action, danger, disabled }] o 'sep'.
function popMenu(anchor, items) {
  closeMenu();
  const m = document.createElement('div');
  m.className = 'pop-menu'; m.setAttribute('role', 'menu');
  m.innerHTML = items.map((it, i) => it === 'sep' ? '<div class="pm-sep"></div>' :
    `<button role="menuitem" data-i="${i}" class="${it.danger ? 'danger' : ''}" ${it.disabled ? 'disabled' : ''}>${it.icon ? ico(it.icon, 16) : '<span class="pm-noi"></span>'}<span>${esc(it.label)}</span></button>`).join('');
  (document.fullscreenElement || document.body).appendChild(m);   // también en pantalla completa
  const w = m.offsetWidth, h = m.offsetHeight;
  let left, top;
  if (anchor && anchor.x != null) {   // clic derecho: el menú sale donde está el ratón
    left = Math.min(anchor.x, innerWidth - w - 8); top = anchor.y + h > innerHeight - 8 ? Math.max(8, anchor.y - h) : anchor.y;
  } else {
    const r = anchor.getBoundingClientRect();
    left = r.right - w; top = r.bottom + 6;
    if (left < 8) left = Math.min(r.left, innerWidth - w - 8);
    if (top + h > innerHeight - 8) top = Math.max(8, r.top - h - 6);
  }
  m.style.left = left + 'px'; m.style.top = top + 'px';
  m.onclick = (e) => {
    const b = e.target.closest('[data-i]'); if (!b) return;
    e.stopPropagation(); closeMenu();
    const it = items[+b.dataset.i]; if (it && it.action) it.action();
  };
  setTimeout(() => { document.addEventListener('pointerdown', menuAway, true); document.addEventListener('keydown', menuKey, true); });
  (m.querySelector('button:not([disabled])') || m).focus();
}
function menuAway(e) { if (!e.target.closest('.pop-menu')) closeMenu(); }
function menuKey(e) { if (e.key === 'Escape') closeMenu(); }
function closeMenu() {
  document.querySelectorAll('.pop-menu').forEach(x => x.remove());
  document.removeEventListener('pointerdown', menuAway, true);
  document.removeEventListener('keydown', menuKey, true);
}

// Ventana para escribir un texto (renombrar, nueva carpeta) o elegir de una lista.
function askDialog({ title, label, value = '', placeholder = '', options = null, okText = 'Guardar' }) {
  return new Promise((resolve) => {
    const d = document.createElement('div');
    d.className = 'dlg-back';
    d.innerHTML = `<form class="dlg" role="dialog" aria-modal="true" aria-label="${esc(title)}">
      <h2>${esc(title)}</h2>
      ${options && options.length ? `<div class="dlg-opts">${options.map(o => `<button type="button" class="dlg-opt ${o === value ? 'on' : ''}" data-o="${esc(o)}">${ico('folder-open', 16)}${esc(o)}</button>`).join('')}</div>` : ''}
      <label class="dlg-l">${esc(label)}<input class="text" name="v" value="${esc(value)}" placeholder="${esc(placeholder)}" autocomplete="off" maxlength="80"></label>
      <div class="dlg-acts"><button type="button" class="btn ghost" data-x>Cancelar</button><button class="btn primary">${esc(okText)}</button></div>
    </form>`;
    document.body.appendChild(d);
    const input = d.querySelector('input');
    input.focus(); input.select();
    const done = (v) => { d.remove(); resolve(v); };
    d.querySelector('form').onsubmit = (e) => { e.preventDefault(); done(input.value.trim()); };
    d.querySelector('[data-x]').onclick = () => done(null);
    d.onclick = (e) => { if (e.target === d) done(null); const o = e.target.closest('[data-o]'); if (o) done(o.dataset.o); };
    d.onkeydown = (e) => { if (e.key === 'Escape') done(null); };
  });
}

// ---------- Datos de las partidas: nombre, favoritas, carpetas ----------
const matchTitle = (p) => p.titulo || `${DD.champName(champOf(p))}${rivalOf(p) ? ' vs ' + DD.champName(rivalOf(p)) : ''}`;
async function editMatch(carpeta, changes) {
  await host.call('editarPartida', Object.assign({ carpeta }, changes));
  Game.invalidate(carpeta);
}
async function renameMatch(p, after) {
  const v = await askDialog({ title: 'Cambiar el nombre', label: 'Nombre de la partida', value: p.titulo || '', placeholder: matchTitle(p) });
  if (v === null) return;
  try { await editMatch(p.carpeta, { titulo: v }); p.titulo = v; toast(v ? 'Nombre cambiado' : 'Nombre original recuperado'); if (after) after(); }
  catch (e) { toast(e.message); }
}
async function toggleFavorite(p, after) {
  try { await editMatch(p.carpeta, { favorito: !p.favorito }); p.favorito = !p.favorito; toast(p.favorito ? 'Añadida a favoritas' : 'Quitada de favoritas'); if (after) after(); }
  catch (e) { toast(e.message); }
}
async function moveMatch(p, collections, after) {
  const v = await askDialog({ title: 'Mover a una carpeta', label: 'O escribe una carpeta nueva', value: p.coleccion || '', options: collections, okText: 'Mover', placeholder: 'Por ejemplo: Ranked, Para revisar' });
  if (v === null) return;
  try { await editMatch(p.carpeta, { coleccion: v }); p.coleccion = v; toast(v ? `Movida a «${v}»` : 'Quitada de la carpeta'); if (after) after(); }
  catch (e) { toast(e.message); }
}

// ---------- Clips: abrir uno en el reproductor ----------
function openClip(carpeta, id) {
  store.set('abrirClip', { carpeta, id });
  location.hash = `#/partida/${encodeURIComponent(carpeta)}`;
  if (app.current === app.views.partida && app.game === carpeta) app.route();
}
async function exportClip(carpeta, clip, nombre) {
  try {
    const m = await Game.load(carpeta);
    if (!m.video) { toast('Esta partida ya no tiene vídeo'); return; }
    toast('Elige dónde guardar el clip');
    const desde = Math.max(0, m.sync.g2v(clip.ini)), hasta = Math.max(desde + 0.5, m.sync.g2v(clip.fin));
    const dest = await host.call('exportarClip', { carpeta, desde, hasta, nombre }, 0);
    if (dest) toast('Clip guardado en ' + dest, 4500);
  } catch (e) { toast('No se pudo guardar el clip: ' + e.message, 5000); }
}
host.on('exportacion', (msg) => { const p = (msg.datos || {}).pct; if (p != null && p < 100) toast(`Creando el clip… ${p} %`, 1500); });
host.on('clipGuardado', () => { toast('Clip guardado'); if (app.current === app.views.biblioteca && app.views.biblioteca.refresh) app.views.biblioteca.refresh(); });

// ---------- Biblioteca ----------
app.views.biblioteca = (() => {
  let data = null, hist = null, histError = null, clips = null, root = null, unsub = null;
  let view = store.get('libVista', 'todas');      // todas | favoritas | clips | historial | col:<nombre>
  let result = store.get('filtro', 'todas'), mode = store.get('filtroModo', ''), sort = store.get('orden', 'recientes'), q = '';

  const collections = () => [...new Set((data && data.partidas || []).map(p => p.coleccion).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'es'));
  function exportName(p) {
    const date = p.fecha ? new Date(p.fecha) : null;
    return `${matchTitle(p)}${date && !isNaN(date) ? ' ' + date.toISOString().slice(0, 10) : ''}`;
  }

  function card(p) {
    const win = p.resultado === 'Victoria', loss = p.resultado === 'Derrota';
    const champ = champOf(p);
    const busy = p.idPartida && conv.active(p.idPartida);
    return `<a class="card" href="#/partida/${encodeURIComponent(p.carpeta)}" data-card="${esc(p.carpeta)}">
      <span class="art">
        <img src="${esc(DD.splash(champ))}" alt="" loading="lazy" onerror="this.remove()">
        ${win || loss ? `<span class="badge-res ${win ? 'win' : 'loss'}">${esc(p.resultado)}</span>` : ''}
        <button class="fav ${p.favorito ? 'on' : ''}" data-fav="${esc(p.carpeta)}" title="${p.favorito ? 'Quitar de favoritas' : 'Añadir a favoritas'}">${ico('star', 16)}<span class="sr">Favorita</span></button>
        ${p.video ? '' : `<span class="badge-l">${busy ? 'Convirtiendo…' : p.videoBorrado ? 'Vídeo borrado' : 'Sin vídeo'}</span>`}
        <span class="badge-r num">${clock(p.duracion)}</span>
      </span>
      <span class="info">
        <span class="who">
          <span class="champ">${champIcon(champ, 'xs round')}<span class="ttl">${esc(matchTitle(p))}</span></span>
          ${meta([`<span class="num">${esc(p.kda || '—')}</span>`, esc(POS[p.posicion] || modo(p.modo)), esc(whenText(p.fecha)), p.coleccion ? `${ico('folder-open', 13)}${esc(p.coleccion)}` : ''])}
          ${p.idPartida ? conv.html(p.idPartida) : ''}
        </span>
        <button class="btn ghost icon sm more" data-more="${esc(p.carpeta)}" title="Más opciones">${ico('more-vertical', 17)}<span class="sr">Más opciones</span></button>
      </span>
    </a>`;
  }

  function clipCard(c) {
    const p = c.partida || {};
    const champ = champOf(p);
    const kind = { f8: 'Tecla', auto: 'Automático', manual: 'Manual' }[c.tipo] || 'Clip';
    return `<div class="card clip" data-clip="${esc(c.carpeta)}" data-id="${esc(c.id)}" tabindex="0" role="button" aria-label="Ver ${esc(c.titulo)}">
      <span class="art">
        <img src="${esc(DD.splash(champ))}" alt="" loading="lazy" onerror="this.remove()">
        <span class="badge-k">${ico('scissors', 13)}${esc(kind)}</span>
        <span class="play-o">${ico('play', 26)}</span>
        <span class="badge-r num">${clock(c.fin - c.ini)}</span>
      </span>
      <span class="info">
        <span class="who">
          <span class="champ"><span class="ttl">${esc(c.titulo)}</span></span>
          ${meta([esc(matchTitle(p)), `<span class="num">${clock(c.ini)}</span>`, esc(whenText(p.fecha))])}
        </span>
        <button class="btn ghost icon sm more" data-cmore="1" title="Más opciones">${ico('more-vertical', 17)}<span class="sr">Más opciones</span></button>
      </span>
    </div>`;
  }

  function histRow(g) {
    const champ = DD.champIdFromKey(g.campeonKey) || String(g.campeonKey || '');
    const win = g.resultado === 'Victoria', loss = g.resultado === 'Derrota';
    const gone = UNAVAILABLE.includes(g.replay);
    const busy = conv.active(g.idPartida);
    const actions = [];
    if (g.carpeta) actions.push(`<a class="btn outline" href="#/partida/${encodeURIComponent(g.carpeta)}">${g.video ? ico('play', 15) + 'Ver' : 'Ver datos'}</a>`);
    else actions.push(`<button class="btn outline" data-analyze="${g.idPartida}" data-champ="${esc(champ)}" title="Guarda el oro, las muertes, el mapa y los objetos de esta partida">Analizar</button>`);
    if (g.video) actions.push(`<button class="btn outline icon" data-export="${esc(g.carpeta)}" data-name="${esc(DD.champName(champ) + ' ' + (g.fecha || '').slice(0, 10))}" title="Guardar vídeo (MP4)">${ico('download', 17)}<span class="sr">Guardar vídeo</span></button>`);
    else if (gone) actions.push(`<span class="tag" title="LoL solo guarda los replays del parche actual: este ya no se puede ver">Replay caducado</span>`);
    else if (!busy) actions.push(`<button class="btn primary" data-convert="${g.idPartida}" data-champ="${esc(champ)}" title="Descarga el replay de LoL y lo graba en vídeo siguiendo a tu campeón">${ico('film', 16)}Convertir a vídeo</button>`);
    return `<div class="hrow" data-hist="${g.idPartida}">
      ${champIcon(champ, 'round')}
      <div class="h-main">
        <div class="h-title">${esc(DD.champName(champ))}${win || loss ? `<span class="res ${win ? 'win' : 'loss'}">${esc(g.resultado)}</span>` : ''}${g.video ? '<span class="tag ok">Vídeo</span>' : g.carpeta ? '<span class="tag">Datos guardados</span>' : ''}</div>
        ${meta([esc(modo(g.modo)), `<span class="num">${clock(g.duracion)}</span>`, esc(whenText(g.fecha))])}
        ${conv.html(g.idPartida)}
      </div>
      <div class="h-kda"><span class="num">${esc(g.kda || '—')}</span><small>${g.cs ? `<span class="num">${g.cs}</span> súbditos` : ''}</small></div>
      <div class="h-actions">${actions.join('')}</div>
    </div>`;
  }

  function sideHtml() {
    const ps = (data && data.partidas) || [];
    const n = (k) => k === 'todas' ? ps.length : k === 'favoritas' ? ps.filter(p => p.favorito).length : k === 'clips' ? (clips ? clips.length : '') : '';
    const item = (k, icon, label) => `<button class="side-i ${view === k ? 'on' : ''}" data-view="${esc(k)}">${ico(icon, 17)}<span class="side-l">${esc(label)}</span><span class="side-n num">${n(k)}</span></button>`;
    const cols = collections();
    return `
      <div class="side-g">${item('todas', 'library-big', 'Todas')}${item('favoritas', 'star', 'Favoritas')}${item('clips', 'scissors', 'Clips')}${item('historial', 'history', 'Historial de LoL')}</div>
      <div class="side-h">Carpetas</div>
      <div class="side-g">${cols.map(c => `<button class="side-i ${view === 'col:' + c ? 'on' : ''}" data-view="col:${esc(c)}">${ico('folder-open', 17)}<span class="side-l">${esc(c)}</span><span class="side-n num">${ps.filter(p => p.coleccion === c).length}</span></button>`).join('')}
        <button class="side-i add" data-newcol>${ico('plus', 17)}<span class="side-l">Nueva carpeta</span></button></div>
      <div class="side-foot">${data ? `<span class="num">${num(data.gb, 1)} GB</span> en uso<br><span class="dimmer" title="${esc(data.carpeta)}">${esc(data.carpeta)}</span>` : ''}</div>`;
  }

  function visibleMatches() {
    let ps = ((data && data.partidas) || []).slice();
    if (view === 'favoritas') ps = ps.filter(p => p.favorito);
    else if (view.startsWith('col:')) ps = ps.filter(p => p.coleccion === view.slice(4));
    if (result !== 'todas') ps = ps.filter(p => result === 'victorias' ? p.resultado === 'Victoria' : p.resultado === 'Derrota');
    if (mode) ps = ps.filter(p => p.modo === mode);
    if (q) ps = ps.filter(p => [matchTitle(p), DD.champName(champOf(p)), DD.champName(rivalOf(p)), p.coleccion].join(' ').toLowerCase().includes(q));
    const kda = (p) => { const [k, d, a] = String(p.kda || '0/0/0').split('/').map(x => parseFloat(x) || 0); return (k + a) / Math.max(1, d); };
    const cmp = { recientes: (a, b) => String(b.fecha).localeCompare(String(a.fecha)), antiguas: (a, b) => String(a.fecha).localeCompare(String(b.fecha)),
      largas: (a, b) => (b.duracion || 0) - (a.duracion || 0), kda: (a, b) => kda(b) - kda(a) }[sort];
    return ps.sort(cmp);
  }

  function titleOf() {
    if (view === 'todas') return 'Todas las partidas';
    if (view === 'favoritas') return 'Favoritas';
    if (view === 'clips') return 'Clips';
    if (view === 'historial') return 'Historial de LoL';
    return view.slice(4);
  }

  function render() {
    if (!root) return;
    $('#lib-side', root).innerHTML = sideHtml();
    $('#lib-title', root).textContent = titleOf();
    const isMatches = view !== 'clips' && view !== 'historial';
    $('#lib-filters', root).classList.toggle('hidden', !isMatches);
    $('#lib-refresh', root).classList.toggle('hidden', view !== 'historial');
    const body = $('#lib-body', root);
    const sub = $('#lib-sub', root);
    if (view === 'historial') { sub.textContent = 'Tus últimas 20 partidas en LoL. Analizar guarda sus datos; Convertir a vídeo descarga el replay y lo graba para verlo aquí.'; renderHist(body); return; }
    if (view === 'clips') { renderClips(body, sub); return; }
    if (!data) { body.innerHTML = ''; sub.textContent = 'Cargando…'; return; }
    const modes = [...new Set((data.partidas || []).map(p => p.modo).filter(Boolean))];
    const ms = $('#lib-mode', root);
    ms.innerHTML = `<option value="">Todos los modos</option>${modes.map(m => `<option value="${esc(m)}" ${m === mode ? 'selected' : ''}>${esc(modo(m))}</option>`).join('')}`;
    const list = visibleMatches();
    const total = (data.partidas || []).length;
    sub.textContent = total ? `${list.length === total ? total : `${list.length} de ${total}`} ${total === 1 ? 'partida' : 'partidas'}` : `Se guardarán en ${data.carpeta}`;
    if (list.length) { body.innerHTML = `<div class="cards">${list.map(card).join('')}</div>`; return; }
    if (!total) {
      body.innerHTML = `<div class="empty">
        <span class="e-ico">${ico('film', 26)}</span>
        <h2>Todavía no hay partidas</h2>
        <p>Deja el programa abierto, o en la bandeja, y juega: cada partida se graba sola y aparece aquí al terminar.</p>
        <p>También puedes traer tus últimas partidas desde el historial de LoL y convertir sus replays en vídeo.</p>
        <div class="e-acts"><button class="btn primary" data-view="historial">${ico('history', 16)}Ver el historial de LoL</button><a class="btn outline" href="#/ajustes">${ico('settings-2', 16)}Ajustes de grabación</a></div>
      </div>`;
      return;
    }
    body.innerHTML = view === 'favoritas' && !q && result === 'todas' && !mode
      ? `<div class="empty plain"><span class="e-ico">${ico('star', 24)}</span><p>Marca una partida con la estrella para tenerla aquí. Las favoritas nunca se borran al liberar espacio.</p></div>`
      : `<div class="empty plain"><p>Ninguna partida coincide con ${q ? `“${esc(q)}”` : 'los filtros'}.</p></div>`;
  }

  function renderHist(box) {
    if (histError) { box.innerHTML = `<div class="empty"><span class="e-ico">${ico('circle-alert', 26)}</span><h2>No se pudo leer el historial</h2><p>${esc(histError)}</p><div class="e-acts"><button class="btn" data-retry>${ico('refresh-cw', 16)}Volver a intentarlo</button></div></div>`; return; }
    if (!hist) { box.innerHTML = `<div class="empty plain"><span class="e-ico spin">${ico('loader-circle', 24)}</span><p>Leyendo tus últimas partidas del cliente de LoL…</p></div>`; return; }
    if (!hist.conectado) { box.innerHTML = `<div class="empty"><span class="e-ico">${ico('history', 26)}</span><h2>Abre el cliente de LoL</h2><p>El historial y los replays los da el cliente de League of Legends. Ábrelo, entra en tu cuenta y vuelve a cargar.</p><div class="e-acts"><button class="btn primary" data-retry>${ico('refresh-cw', 16)}Volver a cargar</button></div></div>`; return; }
    const games = (hist.partidas || []).filter(g => !q || DD.champName(DD.champIdFromKey(g.campeonKey) || '').toLowerCase().includes(q));
    box.innerHTML = games.length ? `<div class="hlist">${games.map(histRow).join('')}</div>` : `<div class="empty plain"><p>${q ? `Ninguna partida coincide con “${esc(q)}”.` : 'No hay partidas en tu historial.'}</p></div>`;
  }

  function renderClips(box, sub) {
    if (!clips) { sub.textContent = 'Cargando…'; box.innerHTML = ''; return; }
    const list = clips.filter(c => !q || [c.titulo, c.texto, matchTitle(c.partida || {})].join(' ').toLowerCase().includes(q))
      .sort((a, b) => String((b.partida || {}).fecha).localeCompare(String((a.partida || {}).fecha)) || a.ini - b.ini);
    sub.textContent = clips.length ? `${list.length} ${list.length === 1 ? 'clip' : 'clips'}. Con ${store.get('teclaClip', 'F8')} guardas los últimos segundos mientras juegas; al acabar se crean solos los de tus asesinatos, muertes y objetivos.` : '';
    box.innerHTML = list.length ? `<div class="cards">${list.map(clipCard).join('')}</div>` :
      `<div class="empty"><span class="e-ico">${ico('scissors', 26)}</span><h2>Todavía no hay clips</h2>
        <p>Mientras juegas, pulsa ${esc(store.get('teclaClip', 'F8'))} para guardar los últimos segundos. Al acabar, se crean solos los clips de tus asesinatos, tus muertes y los objetivos de tu equipo.</p>
        <p>También puedes marcar clips en el reproductor con el botón de las tijeras.</p></div>`;
  }

  async function loadHist() { hist = null; histError = null; render(); try { hist = await host.call('historial'); } catch (e) { histError = e.message; } render(); }
  async function loadClips() { try { clips = await host.call('clips'); } catch (e) { clips = []; toast(e.message); } render(); }
  function setView(v) {
    view = v; store.set('libVista', v); render();
    if (v === 'historial' && !hist) loadHist();
    if (v === 'clips') loadClips();
  }
  const findMatch = (carpeta) => ((data && data.partidas) || []).find(p => p.carpeta === carpeta);
  const findClip = (el) => clips && clips.find(c => c.carpeta === el.dataset.clip && c.id === el.dataset.id);

  function matchMenu(btn, p) {
    popMenu(btn, [
      { label: 'Abrir', icon: 'play', action: () => { location.hash = `#/partida/${encodeURIComponent(p.carpeta)}`; } },
      { label: 'Cambiar el nombre', icon: 'pen-line', action: () => renameMatch(p, render) },
      { label: p.favorito ? 'Quitar de favoritas' : 'Añadir a favoritas', icon: 'star', action: () => toggleFavorite(p, render) },
      { label: 'Mover a una carpeta', icon: 'folder-open', action: () => moveMatch(p, collections(), render) },
      'sep',
      p.video ? { label: 'Guardar vídeo (MP4)', icon: 'download', action: () => exportFile(p.carpeta, 'partida.mp4', exportName(p)) }
        : p.idPartida ? { label: 'Convertir a vídeo', icon: 'film', action: () => conv.convert(p.idPartida, champOf(p)), disabled: conv.active(p.idPartida) } : null,
      { label: 'Abrir en el explorador', icon: 'folder-open', action: () => host.call('abrirCarpeta', { carpeta: p.carpeta }).catch(e => toast(e.message)) },
      'sep',
      { label: 'Enviar a la papelera', icon: 'trash-2', danger: true, action: () => deleteMatch(p) }
    ].filter(Boolean));
  }
  function clipMenu(btn, c) {
    popMenu(btn, [
      { label: 'Abrir', icon: 'play', action: () => openClip(c.carpeta, c.id) },
      { label: 'Guardar como MP4', icon: 'download', action: () => exportClip(c.carpeta, c, `${c.titulo} ${matchTitle(c.partida || {})}`), disabled: !(c.partida || {}).video },
      'sep',
      { label: 'Borrar el clip', icon: 'trash-2', danger: true, action: () => deleteClip(c) }
    ]);
  }
  function histMenu(at, g) {
    const champ = DD.champIdFromKey(g.campeonKey) || String(g.campeonKey || '');
    const gone = UNAVAILABLE.includes(g.replay), busy = conv.active(g.idPartida);
    popMenu(at, [
      g.carpeta ? { label: 'Abrir', icon: 'play', action: () => { location.hash = `#/partida/${encodeURIComponent(g.carpeta)}`; } }
        : { label: 'Analizar y abrir', icon: 'play', action: async () => {
          try { const carpeta = await host.call('analizar', { idPartida: Number(g.idPartida), campeonId: champ }); location.hash = `#/partida/${encodeURIComponent(carpeta)}`; }
          catch (err) { toast(err.message); }
        } },
      !g.video && !gone ? { label: 'Convertir a vídeo', icon: 'film', disabled: busy, action: () => conv.convert(g.idPartida, champ) } : null,
      g.video ? { label: 'Guardar vídeo (MP4)', icon: 'download', action: () => exportFile(g.carpeta, 'partida.mp4', DD.champName(champ) + ' ' + (g.fecha || '').slice(0, 10)) } : null,
      g.carpeta ? { label: 'Abrir en el explorador', icon: 'folder-open', action: () => host.call('abrirCarpeta', { carpeta: g.carpeta }).catch(e => toast(e.message)) } : null,
      'sep',
      g.carpeta ? { label: 'Borrar lo guardado en el programa', icon: 'trash-2', danger: true, action: () => deleteMatch({ carpeta: g.carpeta }).then(() => loadHist()) } : null,
      !gone ? { label: 'Borrar el replay de LoL (.rofl)', icon: 'trash-2', danger: true, action: async () => {
        if (!confirm('¿Enviar a la papelera el replay que LoL guarda de esta partida? Lo que tengas guardado en el programa no se borra.')) return;
        try { await host.call('borrarReplayLol', { idPartida: Number(g.idPartida) }); toast('Replay de LoL enviado a la papelera'); loadHist(); }
        catch (err) { toast(err.message); }
      } } : null
    ].filter(Boolean).filter((x, i, a) => !(x === 'sep' && (i === a.length - 1 || i === 0))));
  }
  async function deleteMatch(p) {
    if (!confirm('¿Enviar esta partida (vídeo, datos y clips) a la papelera de reciclaje?')) return;
    try {
      await host.call('borrar', { carpeta: p.carpeta });
      if (app.game === p.carpeta) app.setGame(null);
      Game.invalidate(p.carpeta);
      data = await host.call('lista'); clips = null; render(); toast('Partida enviada a la papelera');
      if (view === 'clips') loadClips();
    } catch (err) { toast(err.message); }
  }
  async function deleteClip(c) {
    try {
      const m = await Game.load(c.carpeta);
      m.notas = m.notas.filter(n => n.id !== c.id);
      await host.call('guardarNotas', { carpeta: c.carpeta, notas: m.notas });
      Game.invalidate(c.carpeta);
      clips = clips.filter(x => x !== c); render(); toast('Clip borrado');
    } catch (e) { toast(e.message); }
  }

  return {
    async enter(r) {
      root = r;
      root.classList.add('lib-view');
      root.innerHTML = `
        <div class="lib">
          <aside class="lib-side" id="lib-side" aria-label="Secciones de la biblioteca"></aside>
          <section class="lib-main">
            <div class="page-head">
              <div><h1 id="lib-title"></h1><p class="page-sub" id="lib-sub"></p></div>
              <div class="toolbar">
                <label class="field">${ico('search', 16)}<span class="sr">Buscar</span><input id="lib-q" class="search" placeholder="Buscar" autocomplete="off"></label>
                <span id="lib-filters" class="toolbar">
                  <label class="sr" for="lib-res">Resultado</label>
                  <select id="lib-res" class="sel"><option value="todas">Todos los resultados</option><option value="victorias">Victorias</option><option value="derrotas">Derrotas</option></select>
                  <label class="sr" for="lib-mode">Modo</label><select id="lib-mode" class="sel"></select>
                  <label class="sr" for="lib-sort">Orden</label>
                  <select id="lib-sort" class="sel"><option value="recientes">Más recientes</option><option value="antiguas">Más antiguas</option><option value="largas">Más largas</option><option value="kda">Mejor KDA</option></select>
                </span>
                <button class="btn outline hidden" id="lib-refresh">${ico('refresh-cw', 16)}Actualizar</button>
                <button class="btn outline icon" id="lib-folder" title="Abrir la carpeta de las partidas">${ico('folder-open', 18)}<span class="sr">Abrir la carpeta</span></button>
              </div>
            </div>
            <div id="lib-body"></div>
          </section>
        </div>`;
      $('#lib-res', root).value = result; $('#lib-sort', root).value = sort;
      $('#lib-res', root).onchange = (e) => { result = e.target.value; store.set('filtro', result); render(); };
      $('#lib-mode', root).onchange = (e) => { mode = e.target.value; store.set('filtroModo', mode); render(); };
      $('#lib-sort', root).onchange = (e) => { sort = e.target.value; store.set('orden', sort); render(); };
      $('#lib-q', root).oninput = (e) => { q = e.target.value.trim().toLowerCase(); render(); };
      $('#lib-folder', root).onclick = () => host.call('abrirCarpeta').catch(e => toast(e.message));
      $('#lib-refresh', root).onclick = () => loadHist();
      root.onclick = async (e) => {
        const t = (sel) => e.target.closest(sel);
        const v = t('[data-view]');
        if (v) { e.preventDefault(); setView(v.dataset.view); return; }
        if (t('[data-newcol]')) {
          const name = await askDialog({ title: 'Nueva carpeta', label: 'Nombre de la carpeta', placeholder: 'Por ejemplo: Ranked, Para revisar', okText: 'Crear' });
          if (name) { toast(`Carpeta «${name}» creada: mueve partidas a ella desde su menú`); view = 'col:' + name; store.set('libVista', view); render(); }
          return;
        }
        if (t('[data-retry]')) { loadHist(); return; }
        const fav = t('[data-fav]'), more = t('[data-more]'), cmore = t('[data-cmore]'), clipEl = t('[data-clip]');
        const exp = t('[data-export]'), cv = t('[data-convert]'), an = t('[data-analyze]'), cancel = t('[data-cancel]');
        if (fav) { e.preventDefault(); const p = findMatch(fav.dataset.fav); if (p) toggleFavorite(p, render); return; }
        if (more) { e.preventDefault(); const p = findMatch(more.dataset.more); if (p) matchMenu(more, p); return; }
        if (cmore) { e.preventDefault(); e.stopPropagation(); const c = findClip(cmore.closest('[data-clip]')); if (c) clipMenu(cmore, c); return; }
        if (clipEl && !t('.conv')) { const c = findClip(clipEl); if (c) openClip(c.carpeta, c.id); return; }
        if (!(exp || cv || an || cancel)) return;
        e.preventDefault();
        if (exp) exportFile(exp.dataset.export, 'partida.mp4', exp.dataset.name);
        if (cancel) conv.cancel(cancel.dataset.cancel);
        if (cv) { cv.disabled = true; await conv.convert(cv.dataset.convert, cv.dataset.champ); }
        if (an) {
          an.disabled = true; an.textContent = 'Analizando…';
          try {
            const carpeta = await host.call('analizar', { idPartida: Number(an.dataset.analyze), campeonId: an.dataset.champ });
            location.hash = `#/partida/${encodeURIComponent(carpeta)}`;
          } catch (err) { toast(err.message); an.disabled = false; an.textContent = 'Analizar'; }
        }
      };
      root.onkeydown = (e) => { if (e.key === 'Enter' && e.target.matches('[data-clip]')) { const c = findClip(e.target); if (c) openClip(c.carpeta, c.id); } };
      // Clic derecho en una partida, un clip o una fila del historial: abrir, borrar y demás.
      root.oncontextmenu = (e) => {
        const at = { x: e.clientX, y: e.clientY };
        const card = e.target.closest('[data-card]'), clipEl = e.target.closest('[data-clip]'), row = e.target.closest('[data-hist]');
        if (card) { const p = findMatch(card.dataset.card); if (p) { e.preventDefault(); matchMenu(at, p); } return; }
        if (clipEl) { const c = findClip(clipEl); if (c) { e.preventDefault(); clipMenu(at, c); } return; }
        if (row && hist) { const g = (hist.partidas || []).find(x => String(x.idPartida) === row.dataset.hist); if (g) { e.preventDefault(); histMenu(at, g); } }
      };
      unsub = conv.on((c) => {
        if (!root) return;
        if (c.estado === 'lista' || c.estado === 'error' || c.estado === 'cancelada') { this.refresh && this.refresh(); return; }
        const bars = root.querySelectorAll(`[data-conv="${c.id}"]`);
        if (bars.length) bars.forEach(b => b.outerHTML = conv.html(c.id));
        else render();
      });
      this.refresh = async () => {
        data = await host.call('lista');
        if (hist) { try { hist = await host.call('historial'); } catch { } }
        if (clips || view === 'clips') { try { clips = await host.call('clips'); } catch { } }
        render();
      };
      render();
      data = await host.call('lista');
      if (view === 'historial') loadHist(); else render();
      if (view === 'clips') loadClips(); else host.call('clips').then(c => { clips = c; render(); }).catch(() => { });
      DD.init().then(() => { if (app.current === app.views.biblioteca) render(); });
    },
    leave() { this.refresh = null; if (unsub) unsub(); unsub = null; closeMenu(); if (root) { root.onclick = null; root.onkeydown = null; } root = null; }
  };
})();

function modo(m) {
  return { CLASSIC: 'Grieta del Invocador', ARAM: 'ARAM', CHERRY: 'Arena', URF: 'URF', ONEFORALL: 'Uno para todos', PRACTICETOOL: 'Herramienta de práctica', SWIFTPLAY: 'Partida rápida' }[m] || m || '';
}

host.on('guardada', () => {
  if (app.current === app.views.biblioteca && app.views.biblioteca.refresh) app.views.biblioteca.refresh().catch(() => { });
});

// ---------- Ajustes ----------
app.views.ajustes = {
  async enter(root) {
    const a = await host.call('ajustes');
    store.set('teclaClip', a.teclaClip || 'F8');
    const keys = ['F6', 'F7', 'F8', 'F9', 'F10', 'F11', 'F12'];
    root.innerHTML = `
      <div class="narrow">
      <div class="page-head" style="margin-bottom:28px"><h1>Ajustes</h1></div>
      <form class="settings" id="f">
        <section>
          <h2>Partidas</h2>
          <label class="k" for="carpeta">Carpeta</label>
          <div class="path-row"><input id="carpeta" class="text" value="${esc(a.carpeta)}"><button type="button" class="btn" id="elegir">${ico('folder-open', 16)}Elegir</button></div>
          <span class="k">Al empezar una partida</span>
          <div class="stack"><label class="check"><input type="checkbox" class="switch" id="automatica" ${a.automatica ? 'checked' : ''}> Grabarla automáticamente</label></div>
        </section>

        <section>
          <h2>Clips</h2>
          <label class="k" for="teclaClip">Tecla para guardar un clip</label>
          <select id="teclaClip">${keys.map(k => `<option value="${k}" ${a.teclaClip === k ? 'selected' : ''}>${k}</option>`).join('')}<option value="" ${!a.teclaClip ? 'selected' : ''}>Ninguna</option></select>
          <span class="help">Funciona también dentro del juego. Suena un aviso al guardar el clip.</span>
          <label class="k" for="segundosClip">Qué guarda la tecla</label>
          <select id="segundosClip">${[15, 30, 60].map(n => `<option value="${n}" ${a.segundosClip === n ? 'selected' : ''}>Los últimos ${n} segundos</option>`).join('')}</select>
          <span class="k">Clips automáticos al acabar</span>
          <div class="stack">
            <label class="check"><input type="checkbox" class="switch" id="clipAsesinatos" ${a.clipAsesinatos ? 'checked' : ''}> Tus asesinatos</label>
            <label class="check"><input type="checkbox" class="switch" id="clipMuertes" ${a.clipMuertes ? 'checked' : ''}> Tus muertes</label>
            <label class="check"><input type="checkbox" class="switch" id="clipObjetivos" ${a.clipObjetivos ? 'checked' : ''}> Dragones, barones y otros objetivos de tu equipo</label>
          </div>
        </section>

        <section>
          <h2>Vídeo</h2>
          <label class="k" for="queGrabar">Qué grabar</label>
          <select id="queGrabar">
            <option value="pantalla" ${a.queGrabar === 'pantalla' ? 'selected' : ''}>La pantalla donde está el juego (recomendado)</option>
            <option value="ventana" ${a.queGrabar === 'ventana' ? 'selected' : ''}>Solo la ventana del juego</option>
          </select>
          <span class="help">Solo la ventana no funciona si juegas en pantalla completa exclusiva.</span>
          <label class="k" for="codec">Formato de vídeo</label>
          <select id="codec">
            <option value="h264" ${a.codec !== 'hevc' ? 'selected' : ''}>H.264, funciona en cualquier PC (recomendado)</option>
            <option value="hevc" ${a.codec === 'hevc' ? 'selected' : ''}>HEVC (H.265), ocupa casi la mitad</option>
          </select>
          <span class="help">HEVC necesita una tarjeta gráfica que lo admita para grabar y para ver los vídeos en el programa.</span>
          <span class="k">Codificación</span>
          <div class="stack"><label class="check"><input type="checkbox" class="switch" id="hardware" ${a.hardware ? 'checked' : ''}> Usar la tarjeta gráfica (menos carga para el juego)</label></div>
          <label class="k" for="fps">Imágenes por segundo</label>
          <select id="fps"><option value="60" ${a.fps === 60 ? 'selected' : ''}>60</option><option value="30" ${a.fps === 30 ? 'selected' : ''}>30, ocupa menos</option></select>
          <label class="k" for="calidad">Calidad</label>
          <select id="calidad">
            <option value="6" ${a.calidad === 6 ? 'selected' : ''}>Normal, unos 45 MB por minuto</option>
            <option value="10" ${a.calidad === 10 ? 'selected' : ''}>Alta, unos 75 MB por minuto</option>
            <option value="16" ${a.calidad === 16 ? 'selected' : ''}>Muy alta, unos 120 MB por minuto</option>
          </select>
          <span class="k">Resolución</span>
          <div class="stack"><label class="check"><input type="checkbox" class="switch" id="limitar1080" ${a.limitar1080 ? 'checked' : ''}> Reducir a 1080p si tu pantalla es más grande</label></div>
          <span class="k">Sonido</span>
          <div class="stack">
            <label class="check"><input type="checkbox" class="switch" id="sonido" ${a.sonido ? 'checked' : ''}> Grabar el sonido</label>
            <label class="check"><input type="checkbox" class="switch" id="soloJuego" ${a.soloJuego ? 'checked' : ''}> Solo el del juego, sin Discord ni música</label>
            <label class="check"><input type="checkbox" class="switch" id="microfono" ${a.microfono ? 'checked' : ''}> Grabar también tu micrófono</label>
          </div>
        </section>

        <section>
          <h2>Espacio en disco</h2>
          <label class="k" for="limiteGB">Límite para las grabaciones</label>
          <div class="path-row"><input id="limiteGB" class="text num" type="number" min="0" max="10000" step="10" value="${a.limiteGB || 0}" style="max-width:140px"><span class="dim" style="align-self:center">GB (0 = sin límite)</span></div>
          <span class="k">Al pasar el límite</span>
          <div class="stack"><label class="check"><input type="checkbox" class="switch" id="borrarAntiguos" ${a.borrarAntiguos ? 'checked' : ''}> Borrar los vídeos más antiguos</label></div>
          <span class="help">Nunca se borran las partidas favoritas ni la que se está grabando. Se conservan los datos, las notas y los clips que hayas guardado como MP4.</span>
        </section>

        <section>
          <h2>Replays</h2>
          <label class="k" for="velocidadConversion">Convertir a vídeo</label>
          <select id="velocidadConversion">
            <option value="1" ${a.velocidadConversion !== 2 ? 'selected' : ''}>A velocidad normal, con sonido</option>
            <option value="2" ${a.velocidadConversion === 2 ? 'selected' : ''}>Al doble de rápido, sin sonido</option>
          </select>
          <span class="help">A velocidad normal tarda lo que dura la partida; al doble, la mitad. Mientras convierte, LoL abre el replay en una ventana: no la cierres.</span>
        </section>

        <section>
          <h2>Programa</h2>
          <span class="k">Al cerrar la ventana</span>
          <div class="stack"><label class="check"><input type="checkbox" class="switch" id="minimizarAlCerrar" ${a.minimizarAlCerrar ? 'checked' : ''}> Seguir en la bandeja para no perder partidas</label></div>
          <span class="k">Al encender el PC</span>
          <div class="stack"><label class="check"><input type="checkbox" class="switch" id="iniciarConWindows" ${a.iniciarConWindows ? 'checked' : ''}> Abrir con Windows, en la bandeja</label></div>
          <span></span>
          <div class="form-actions"><button class="btn primary" type="submit">Guardar cambios</button><button class="btn ghost" type="button" id="log">Ver registro de errores</button></div>
        </section>
      </form>
      <p class="footnote" style="margin-top:40px">Los iconos y nombres de campeones y objetos vienen de Data Dragon, el servicio público de Riot Games. Revisor no está respaldado por Riot Games.</p>
      </div>`;
    $('#elegir', root).onclick = async () => {
      try { const p = await host.call('elegirCarpeta'); if (p) $('#carpeta', root).value = p; } catch (e) { toast(e.message); }
    };
    $('#log', root).onclick = () => host.call('verLog').catch(e => toast(e.message));
    $('#f', root).onsubmit = async (e) => {
      e.preventDefault();
      const v = id => $('#' + id, root);
      const ajustes = {
        carpeta: v('carpeta').value.trim(), automatica: v('automatica').checked, queGrabar: v('queGrabar').value,
        fps: +v('fps').value, calidad: +v('calidad').value, limitar1080: v('limitar1080').checked,
        sonido: v('sonido').checked, soloJuego: v('soloJuego').checked, microfono: v('microfono').checked,
        minimizarAlCerrar: v('minimizarAlCerrar').checked, iniciarConWindows: v('iniciarConWindows').checked,
        velocidadConversion: +v('velocidadConversion').value,
        codec: v('codec').value, hardware: v('hardware').checked,
        limiteGB: Math.max(0, Math.round(+v('limiteGB').value || 0)), borrarAntiguos: v('borrarAntiguos').checked,
        teclaClip: v('teclaClip').value, segundosClip: +v('segundosClip').value,
        clipAsesinatos: v('clipAsesinatos').checked, clipMuertes: v('clipMuertes').checked, clipObjetivos: v('clipObjetivos').checked
      };
      store.set('teclaClip', ajustes.teclaClip || 'F8');
      try { await host.call('guardarAjustes', { ajustes }); toast('Cambios guardados'); }
      catch (err) { toast(err.message); }
    };
  }
};

window.addEventListener('hashchange', () => app.route());
document.addEventListener('click', (e) => {
  if (!e.target.closest('[data-log]')) return;
  e.preventDefault(); e.stopPropagation();
  host.call('verLog').catch(err => toast(err.message));
});
window.addEventListener('DOMContentLoaded', () => {
  recStatus.start();
  conv.start();
  DD.init();
  app.route();
});
