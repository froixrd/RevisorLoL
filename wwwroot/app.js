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
    splash: (id) => id ? `${BASE}/cdn/img/champion/splash/${champId(id)}_0.jpg` : '',
    champIdFromKey: (key) => champByKey ? champByKey[String(key)] : null,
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
      html = `<span class="dot" aria-hidden="true"></span><span class="time num" title="Grabando ${esc(DD.champName(st.campeonId) || st.campeon || '')}">${clock(st.tiempo)}</span>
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

// ---------- Biblioteca ----------
app.views.biblioteca = (() => {
  let data = null, hist = null, histError = null, filter = store.get('filtro', 'todas'), q = '', tab = store.get('libTab', 'guardadas');
  let root = null, unsub = null;

  function exportName(p) {
    const champ = DD.champName(champOf(p));
    const date = p.fecha ? new Date(p.fecha) : null;
    return `${champ}${rivalOf(p) ? ' vs ' + DD.champName(rivalOf(p)) : ''}${date && !isNaN(date) ? ' ' + date.toISOString().slice(0, 10) : ''}`;
  }

  function card(p) {
    const win = p.resultado === 'Victoria', loss = p.resultado === 'Derrota';
    const champ = champOf(p), riv = rivalOf(p);
    const busy = p.idPartida && conv.active(p.idPartida);
    const acts = [];
    if (p.video) acts.push(`<button class="btn ghost icon sm" data-export="${esc(p.carpeta)}" data-name="${esc(exportName(p))}" title="Guardar vídeo (MP4)">${ico('download', 17)}<span class="sr">Guardar vídeo</span></button>`);
    else if (p.idPartida && !busy) acts.push(`<button class="btn ghost icon sm" data-convert="${p.idPartida}" data-champ="${esc(champ)}" title="Convertir el replay en vídeo">${ico('film', 17)}<span class="sr">Convertir a vídeo</span></button>`);
    acts.push(`<button class="btn ghost icon sm" data-open="${esc(p.carpeta)}" title="Abrir la carpeta">${ico('folder-open', 17)}<span class="sr">Abrir la carpeta</span></button>`);
    acts.push(`<button class="btn ghost icon sm danger" data-del="${esc(p.carpeta)}" title="Enviar a la papelera">${ico('trash-2', 17)}<span class="sr">Borrar</span></button>`);
    return `<a class="card" href="#/partida/${encodeURIComponent(p.carpeta)}">
      <span class="art">
        <img src="${esc(DD.splash(champ))}" alt="" loading="lazy" onerror="this.remove()">
        ${p.video ? '' : `<span class="badge-l">${busy ? 'Convirtiendo…' : 'Sin vídeo'}</span>`}
        <span class="badge-r">${clock(p.duracion)}</span>
      </span>
      <span class="info">
        <span class="who">
          <span class="champ">${esc(DD.champName(champ))}${riv ? ` <span class="vs">vs ${esc(DD.champName(riv))}</span>` : ''}</span>
          <span class="line">${win || loss ? `<span class="res ${win ? 'win' : 'loss'}">${esc(p.resultado)}</span>` : ''}<span class="num">${esc(p.kda || '—')}</span>${p.cs ? `<span class="dim"><span class="num">${esc(p.cs)}</span> súbditos</span>` : ''}</span>
          ${meta([esc(POS[p.posicion] || modo(p.modo)), esc(whenText(p.fecha))])}
          ${p.idPartida ? conv.html(p.idPartida) : ''}
        </span>
        <span class="acts">${acts.join('')}</span>
      </span>
    </a>`;
  }

  function histRow(g) {
    const champ = DD.champIdFromKey(g.campeonKey) || String(g.campeonKey || '');
    const win = g.resultado === 'Victoria', loss = g.resultado === 'Derrota';
    const gone = UNAVAILABLE.includes(g.replay);
    const busy = conv.active(g.idPartida);
    const actions = [];
    if (g.carpeta) actions.push(`<a class="btn" href="#/partida/${encodeURIComponent(g.carpeta)}">${g.video ? ico('play', 15) + 'Ver' : 'Ver datos'}</a>`);
    else actions.push(`<button class="btn" data-analyze="${g.idPartida}" data-champ="${esc(champ)}" title="Guarda el oro, las muertes, el mapa y los objetos de esta partida">Analizar</button>`);
    if (g.video) actions.push(`<button class="btn icon" data-export="${esc(g.carpeta)}" data-name="${esc(DD.champName(champ) + ' ' + (g.fecha || '').slice(0, 10))}" title="Guardar vídeo (MP4)">${ico('download', 17)}<span class="sr">Guardar vídeo</span></button>`);
    else if (gone) actions.push(`<span class="tag" title="LoL solo guarda los replays del parche actual: este ya no se puede ver">Replay caducado</span>`);
    else if (!busy) actions.push(`<button class="btn primary" data-convert="${g.idPartida}" data-champ="${esc(champ)}" title="Descarga el replay de LoL y lo graba en vídeo siguiendo a tu campeón">${ico('film', 16)}Convertir a vídeo</button>`);
    return `<div class="hrow">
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

  function renderSaved() {
    const list = (data.partidas || []).filter(p =>
      (filter === 'todas' || (filter === 'victorias' ? p.resultado === 'Victoria' : p.resultado === 'Derrota')) &&
      (!q || DD.champName(champOf(p)).toLowerCase().includes(q) || DD.champName(rivalOf(p)).toLowerCase().includes(q)));
    const n = (data.partidas || []).length;
    $('#lib-count', root).textContent = n ? `${n} ${n === 1 ? 'partida' : 'partidas'}, ${num(data.gb, 1)} GB en ${data.carpeta}` : `Se guardarán en ${data.carpeta}`;
    const c = $('#lib-n', root); if (c) c.textContent = (data.partidas || []).length || '';
    $('#lib-cards', root).innerHTML = list.length ? list.map(card).join('') :
      (data.partidas || []).length ? `<div class="empty plain"><p>Ninguna partida coincide con ${q ? `“${esc(q)}”` : 'el filtro'}.</p></div>` :
      `<div class="empty">
        <span class="e-ico">${ico('film', 26)}</span>
        <h2>Todavía no hay partidas</h2>
        <p>Deja el programa abierto, o en la bandeja, y juega: cada partida se graba sola y aparece aquí al terminar.</p>
        <p>También puedes traer tus últimas partidas desde el historial de LoL y convertir sus replays en vídeo.</p>
        <div class="e-acts"><button class="btn primary" data-gotab="historial">${ico('history', 16)}Ver el historial de LoL</button><a class="btn ghost" href="#/ajustes">${ico('settings-2', 16)}Ajustes de grabación</a></div>
      </div>`;
    root.querySelectorAll('[data-filter]').forEach(b => b.classList.toggle('on', b.dataset.filter === filter));
  }

  function renderHist() {
    const box = $('#lib-hist', root);
    if (histError) { box.innerHTML = `<div class="empty"><span class="e-ico">${ico('circle-alert', 26)}</span><h2>No se pudo leer el historial</h2><p>${esc(histError)}</p><div class="e-acts"><button class="btn" data-retry>${ico('refresh-cw', 16)}Volver a intentarlo</button></div></div>`; return; }
    if (!hist) { box.innerHTML = `<div class="empty plain"><span class="e-ico spin">${ico('loader-circle', 24)}</span><p>Leyendo tus últimas partidas del cliente de LoL…</p></div>`; return; }
    if (!hist.conectado) {
      box.innerHTML = `<div class="empty"><span class="e-ico">${ico('history', 26)}</span><h2>Abre el cliente de LoL</h2><p>El historial y los replays los da el cliente de League of Legends. Ábrelo, entra en tu cuenta y vuelve a cargar.</p><div class="e-acts"><button class="btn primary" data-retry>${ico('refresh-cw', 16)}Volver a cargar</button></div></div>`;
      return;
    }
    const games = (hist.partidas || []).filter(g => !q || DD.champName(DD.champIdFromKey(g.campeonKey) || '').toLowerCase().includes(q));
    box.innerHTML = games.length ? `<div class="hlist">${games.map(histRow).join('')}</div>` : `<div class="empty plain"><p>${q ? `Ninguna partida coincide con “${esc(q)}”.` : 'No hay partidas en tu historial.'}</p></div>`;
  }

  function render() {
    if (!root) return;
    root.querySelectorAll('[data-libtab]').forEach(b => { b.classList.toggle('on', b.dataset.libtab === tab); b.setAttribute('aria-selected', b.dataset.libtab === tab); });
    $('#lib-saved', root).classList.toggle('hidden', tab !== 'guardadas');
    $('#lib-hist', root).classList.toggle('hidden', tab !== 'historial');
    $('#lib-filters', root).classList.toggle('hidden', tab !== 'guardadas');
    $('#lib-folder', root).classList.toggle('hidden', tab !== 'guardadas');
    $('#lib-refresh', root).classList.toggle('hidden', tab !== 'historial');
    $('#lib-count', root).classList.toggle('hidden', tab !== 'guardadas');
    $('#lib-hint', root).classList.toggle('hidden', tab !== 'historial');
    if (tab === 'guardadas') { if (data) renderSaved(); }
    else renderHist();
  }

  async function loadHist() {
    hist = null; histError = null; render();
    try { hist = await host.call('historial'); } catch (e) { histError = e.message; }
    render();
  }

  return {
    async enter(r) {
      root = r;
      root.innerHTML = `
        <div class="page-head">
          <div class="title-tabs" role="tablist" aria-label="Partidas">
            <button role="tab" data-libtab="guardadas">Tus partidas<span class="count" id="lib-n"></span></button><button role="tab" data-libtab="historial">Historial de LoL</button>
          </div>
          <div class="toolbar">
            <div class="seg" role="group" aria-label="Filtrar" id="lib-filters">
              <button data-filter="todas">Todas</button><button data-filter="victorias">Victorias</button><button data-filter="derrotas">Derrotas</button>
            </div>
            <label class="field">${ico('search', 16)}<span class="sr">Buscar campeón</span><input id="lib-q" class="search" placeholder="Buscar campeón" autocomplete="off"></label>
            <button class="btn icon" id="lib-folder" title="Abrir la carpeta de las partidas">${ico('folder-open', 18)}<span class="sr">Abrir la carpeta</span></button>
            <button class="btn hidden" id="lib-refresh">${ico('refresh-cw', 16)}Actualizar</button>
          </div>
        </div>
        <p class="page-sub" id="lib-count">Cargando…</p>
        <p class="page-sub hidden" id="lib-hint">Tus últimas 20 partidas en LoL. Analizar guarda sus datos; Convertir a vídeo descarga el replay y lo graba para verlo aquí.</p>
        <div id="lib-saved"><div class="cards" id="lib-cards"></div></div>
        <div id="lib-hist" class="hidden"></div>`;
      root.querySelectorAll('[data-filter]').forEach(b => b.onclick = () => { filter = b.dataset.filter; store.set('filtro', filter); render(); });
      root.querySelectorAll('[data-libtab]').forEach(b => b.onclick = () => {
        tab = b.dataset.libtab; store.set('libTab', tab); render();
        if (tab === 'historial' && !hist) loadHist();
      });
      $('#lib-q', root).oninput = (e) => { q = e.target.value.trim().toLowerCase(); render(); };
      $('#lib-folder', root).onclick = () => host.call('abrirCarpeta').catch(e => toast(e.message));
      $('#lib-refresh', root).onclick = () => loadHist();
      root.onclick = async (e) => {
        const t = (sel) => e.target.closest(sel);
        const open = t('[data-open]'), del = t('[data-del]'), exp = t('[data-export]'), cv = t('[data-convert]'), an = t('[data-analyze]'), cancel = t('[data-cancel]'), go = t('[data-gotab]');
        if (t('[data-retry]')) { loadHist(); return; }
        if (go) { e.preventDefault(); tab = go.dataset.gotab; store.set('libTab', tab); render(); if (!hist) loadHist(); return; }
        if (!(open || del || exp || cv || an || cancel)) return;
        e.preventDefault();
        if (open) host.call('abrirCarpeta', { carpeta: open.dataset.open }).catch(err => toast(err.message));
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
        if (del) {
          if (!confirm('¿Enviar esta partida (vídeo y datos) a la papelera de reciclaje?')) return;
          try {
            await host.call('borrar', { carpeta: del.dataset.del });
            if (app.game === del.dataset.del) app.setGame(null);
            Game.invalidate(del.dataset.del);
            data = await host.call('lista'); render(); toast('Partida enviada a la papelera'); if (hist) loadHist();
          } catch (err) { toast(err.message); }
        }
      };
      unsub = conv.on((c) => {
        if (!root) return;
        if (c.estado === 'lista' || c.estado === 'error' || c.estado === 'cancelada') { this.refresh && this.refresh(); return; }
        // Solo se repinta la barra de progreso, para no parpadear.
        const bars = root.querySelectorAll(`[data-conv="${c.id}"]`);
        if (bars.length) bars.forEach(b => b.outerHTML = conv.html(c.id));
        else render();
      });
      this.refresh = async () => {
        data = await host.call('lista');
        if (hist) { try { hist = await host.call('historial'); } catch { } }
        render();
      };
      render();
      data = await host.call('lista');
      if (tab === 'historial') loadHist(); else render();
      DD.init().then(() => { if (app.current === app.views.biblioteca) render(); });
    },
    leave() { this.refresh = null; if (unsub) unsub(); unsub = null; if (root) root.onclick = null; root = null; }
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
          <h2>Vídeo</h2>
          <label class="k" for="queGrabar">Qué grabar</label>
          <select id="queGrabar">
            <option value="pantalla" ${a.queGrabar === 'pantalla' ? 'selected' : ''}>La pantalla donde está el juego (recomendado)</option>
            <option value="ventana" ${a.queGrabar === 'ventana' ? 'selected' : ''}>Solo la ventana del juego</option>
          </select>
          <span class="help">Solo la ventana no funciona si juegas en pantalla completa exclusiva.</span>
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
        velocidadConversion: +v('velocidadConversion').value
      };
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
