// ======================================================================
//  Picks: en la selección de campeón lee lo que ha elegido cada equipo y
//  recomienda campeones para tu posición, por composición: lo que le falta
//  a tu equipo, con quién combinan y qué castiga al rival.
//  Sin selección activa, se puede probar eligiendo los campeones a mano.
// ======================================================================
const Picks = (() => {
  const POS = [['top', 'Superior', 'T'], ['jungle', 'Jungla', 'J'], ['middle', 'Medio', 'M'], ['bottom', 'Tirador', 'B'], ['utility', 'Apoyo', 'S']];
  const posLetter = (p) => (POS.find(x => x[0] === p) || [])[2] || '';
  const posName = (p) => (POS.find(x => x[0] === p) || [])[1] || '';

  // Rasgos de un campeón: de la tabla propia o, si no está, de sus etiquetas de Riot.
  function traits(id) {
    const c = DD.champ(id);
    const row = CHAMP_TRAITS[id];
    const t = { id, name: DD.champName(id), ranged: c ? c.range > 300 : false };
    if (row) {
      const [pos, fl] = row.split(';');
      t.pos = pos.split('');
      for (const ch of fl) t[ch] = true;
    } else {
      const tags = (c && c.tags) || [];
      t.pos = [];
      if (tags.includes('Marksman')) t.pos.push('B');
      if (tags.includes('Support')) { t.pos.push('S'); t.P = true; }
      if (tags.includes('Mage') || tags.includes('Assassin')) t.pos.push('M');
      if (tags.includes('Fighter') || tags.includes('Tank')) t.pos.push('T', 'J');
      if (tags.includes('Tank')) { t.F = true; t.C = true; }
      if (tags.includes('Assassin')) t.D = true;
      if (tags.includes('Mage')) t.K = true;
      if (c && c.info && c.info.magic > c.info.attack) t.A = true;
    }
    return t;
  }
  const isAD = (t) => !t.A && !t.M;
  const names = (list) => list.map(t => t.name).slice(0, 3).join(', ');

  function recommend(st) {
    const me = posLetter(st.pos);
    const allies = st.allies.filter(Boolean).map(traits);
    const enemies = st.enemies.filter(Boolean).map(traits);
    const taken = new Set([...st.allies, ...st.enemies, ...st.bans].filter(Boolean));
    const owned = st.onlyOwned && st.owned && st.owned.length ? new Set(st.owned) : null;
    const has = (list, f) => list.filter(t => t[f]);
    const allyAD = allies.filter(isAD).length, allyAP = allies.filter(t => t.A).length;
    const enemyAD = enemies.filter(isAD).length, enemyAP = enemies.filter(t => t.A).length;
    const eDive = has(enemies, 'D'), ePoke = has(enemies, 'K'), eFront = has(enemies, 'F');
    const eSquishyRanged = enemies.filter(t => t.ranged && !t.D && !t.F && !t.E);
    const aEngage = has(allies, 'E'), aWombo = has(allies, 'W');
    const aCarry = allies.filter(t => t.L && t.ranged);
    // Rival de línea: el rival que juega habitualmente en tu posición.
    const laner = me ? enemies.find(t => t.pos[0] === me) : null;

    const out = [];
    for (const c of DD.allChamps()) {
      if (taken.has(c.id)) continue;
      if (owned && !owned.has(c.key)) continue;
      const t = traits(c.id);
      if (me && !t.pos.includes(me)) continue;
      let s = 50;
      const why = [];
      const add = (n, txt) => { s += n; if (txt) why.push({ n, txt }); };
      if (me && t.pos[0] !== me) add(-6);   // no es su posición principal
      // Lo que le falta a tu equipo
      if (allies.length >= 2) {
        if (t.A && allyAD - allyAP >= 2) add(16, 'Da daño mágico: tu equipo va casi todo con daño físico');
        else if (isAD(t) && allyAP - allyAD >= 2) add(16, 'Da daño físico: tu equipo va casi todo con daño mágico');
        else if (t.M && Math.abs(allyAD - allyAP) >= 2) add(8, 'Su daño mixto equilibra el de tu equipo');
      }
      if (allies.length && t.F) { if (!has(allies, 'F').length) add(14, 'Pone la primera línea que le falta a tu equipo'); else if (has(allies, 'F').length >= 2) add(-4); }
      if (allies.length && t.E && !aEngage.length) add(12, 'Inicia las peleas: a tu equipo le falta quien entre');
      if (allies.length && t.C && has(allies, 'C').length <= 1) add(6, 'Añade control de masas');
      // Sinergias
      if (t.W && aEngage.length) add(8, `Remata los inicios de ${names(aEngage)} con daño en área`);
      if (t.E && aWombo.length) add(8, `Abre peleas para el daño en área de ${names(aWombo)}`);
      if (t.P && aCarry.length) add(8, `Protege a ${names(aCarry)}, que gana la partida al final`);
      if (t.D && has(allies, 'C').length >= 2) add(5, 'Aprovecha el control de tu equipo para entrar');
      // Contra el rival
      if (eDive.length >= 2 && (t.P || t.F || t.C)) add(10, `Aguanta y frena a sus asesinos y divers: ${names(eDive)}`);
      if (ePoke.length >= 2 && (t.E || t.D)) add(10, `Les entra a sus personajes de poke: ${names(ePoke)}`);
      if (ePoke.length >= 2 && t.H) add(4, 'Se cura del poke rival');
      if (eFront.length >= 2 && t.X) add(12, `Destroza tanques: ${names(eFront)}`);
      if (eSquishyRanged.length >= 2 && (t.D || t.E)) add(8, `Caza a sus carrys sin movilidad: ${names(eSquishyRanged)}`);
      if (enemies.length >= 3 && t.F && enemyAD >= enemies.length - 1) add(6, 'Su equipo es casi todo daño físico: con armadura aguantas mucho');
      if (enemies.length >= 3 && t.F && enemyAP >= enemies.length - 1) add(6, 'Su equipo es casi todo daño mágico: con resistencia mágica aguantas mucho');
      if (laner && (me === 'T' || me === 'M')) {
        if (t.ranged && !laner.ranged) add(6, `En línea castigas a ${laner.name} desde lejos`);
        if (laner.D && (t.F || t.C)) add(5, `Aguanta las entradas de ${laner.name} en línea`);
        if (laner.L && t.D) add(5, `Presiona pronto a ${laner.name}, que escala al final`);
      }
      // Tú con ese campeón
      const pts = st.mastery ? st.mastery[c.key] || 0 : 0;
      if (pts >= 1000) add(Math.min(12, Math.max(0, (Math.log10(pts) - 3) * 5)), `Lo dominas: ${num(Math.round(pts / 1000))} mil puntos de maestría`);
      // Escala suave: cuanto más encaja, más cuesta subir (50 puntos de base ≈ 51, 110 ≈ 79, 150 ≈ 88).
      out.push({ id: c.id, t, raw: s, score: Math.max(1, Math.min(99, Math.round(99 * (1 - Math.exp(-Math.max(0, s) / 70))))), why: why.filter(w => w.n > 0).sort((a, b) => b.n - a.n), pts });
    }
    out.sort((a, b) => b.raw - a.raw || b.pts - a.pts || a.t.name.localeCompare(b.t.name));
    return out;
  }

  const TAG = { F: 'Primera línea', E: 'Inicia', C: 'Control', P: 'Protege', K: 'Poke', D: 'Asesino o diver', H: 'Se cura', X: 'Anti tanques', W: 'Daño en área', L: 'Escala' };
  const tagsOf = (t) => [t.A ? 'Daño mágico' : t.M ? 'Daño mixto' : 'Daño físico', ...Object.keys(TAG).filter(k => t[k]).map(k => TAG[k])];
  return { POS, posName, posLetter, traits, recommend, tagsOf };
})();

app.views.picks = (() => {
  let root = null, timer = null, live = null, last = null;
  let manual = store.get('pkManual', { pos: 'middle', allies: [null, null, null, null, null], enemies: [null, null, null, null, null], bans: [], me: 2 });
  let onlyOwned = store.get('pkSoloMios', true);
  let account = { owned: null, mastery: null };

  function state() {
    if (live) return live;
    return { pos: manual.pos, allies: manual.allies.map((x, i) => i === manual.me ? null : x), enemies: manual.enemies, bans: manual.bans,
      slotsA: manual.allies.map((id, i) => ({ id, yo: i === manual.me, pos: i === manual.me ? manual.pos : '' })),
      slotsE: manual.enemies.map(id => ({ id })), owned: account.owned, mastery: account.mastery };
  }

  function fromClient(d) {
    const id = (k) => k ? DD.champIdFromKey(k) : null;
    const allies = (d.aliados || []).map(a => ({ id: id(a.campeonId), yo: a.yo, pos: a.posicion, intent: a.intencion, picking: a.eligiendo }));
    const me = allies.find(a => a.yo);
    return {
      live: true, turn: d.miTurno, stage: d.etapa,
      pos: d.miPosicion || (me && me.pos) || manual.pos,
      allies: allies.filter(a => !a.yo).map(a => a.id),
      enemies: (d.rivales || []).map(r => id(r.campeonId)),
      bans: (d.baneos || []).map(id).filter(Boolean),
      slotsA: allies, slotsE: (d.rivales || []).map(r => ({ id: id(r.campeonId), picking: r.eligiendo })),
      owned: d.disponibles || account.owned, mastery: d.maestria || account.mastery, myPick: me ? me.id : null
    };
  }

  function slot(s, side, i) {
    const editable = !live;
    const label = s.id ? DD.champName(s.id) : (side === 'a' && s.yo ? 'Tú' : 'Sin elegir');
    return `<${editable ? 'button' : 'div'} class="pk-slot ${s.yo ? 'me' : ''} ${s.id ? '' : 'vacio'} ${s.picking ? 'picking' : ''}" ${editable ? `data-slot="${side}${i}"` : ''}>
      ${s.id ? champIcon(s.id) : `<span class="ico pk-ph">${editable ? ico('plus', 16) : ''}</span>`}
      <span class="pk-sn"><b>${esc(label)}</b><small>${s.yo ? (s.id ? `Tú · ${esc(Picks.posName(s.pos) || 'sin posición')}` : esc(Picks.posName(s.pos) || 'Sin posición')) : s.pos ? esc(Picks.posName(s.pos)) : s.intent ? 'Quiere este' : s.picking ? 'Eligiendo…' : ''}</small></span>
      ${s.intent ? '<span class="pk-int" title="Lo tiene marcado, aún no lo ha fijado">intención</span>' : ''}
    </${editable ? 'button' : 'div'}>`;
  }

  function render() {
    if (!root) return;
    const st = state();
    const recs = Picks.recommend({ ...st, onlyOwned }).slice(0, 8);
    const best = recs.length ? recs[0].score : 1;
    const sub = live ? (live.turn ? 'Selección de campeón: te toca elegir' : 'Selección de campeón en curso: se actualiza sola')
      : 'No estás en una selección de campeón. Elige campeones a mano para probar, o entra en una partida y se rellena sola.';
    root.innerHTML = `<div class="pk">
      <div class="page-head">
        <div><h1>Picks</h1><p class="page-sub">${live ? '<span class="pk-live"></span>' : ''}${esc(sub)}</p></div>
        <div class="toolbar">
          <span class="seg" role="group" aria-label="Tu posición">${Picks.POS.map(([k, n]) => `<button data-pos="${k}" class="${st.pos === k ? 'on' : ''}" ${live && live.pos ? 'disabled' : ''}>${n}</button>`).join('')}</span>
          <label class="pk-own"><input type="checkbox" id="pk-own" ${onlyOwned ? 'checked' : ''} ${st.owned && st.owned.length ? '' : 'disabled'}> Solo los que tengo</label>
          ${live ? '' : `<button class="btn outline" id="pk-clear">${ico('eraser', 16)}Vaciar</button>`}
        </div>
      </div>
      <div class="pk-grid">
        <section class="pk-team ally" aria-label="Tu equipo"><h2>Tu equipo</h2>${st.slotsA.map((s, i) => slot(s, 'a', i)).join('')}</section>
        <section class="pk-recs" aria-label="Recomendados">
          <h2>Recomendados${st.pos ? ' para ' + esc(Picks.posName(st.pos).toLowerCase()) : ''}</h2>
          ${recs.length ? recs.map((r, i) => `<article class="pk-rec ${i === 0 ? 'top' : ''}">
              <span class="pk-n num">${i + 1}</span>${champIcon(r.id, 'lg')}
              <div class="pk-rb"><div class="pk-rh"><b>${esc(r.t.name)}</b>${r.pts >= 1000 ? `<span class="pk-m" title="Tu maestría">${ico('star', 12)}${num(Math.round(r.pts / 1000))} mil</span>` : ''}</div>
                <ul>${(r.why.length ? r.why.slice(0, 3) : [{ txt: 'Encaja con lo elegido hasta ahora' }]).map(w => `<li>${esc(w.txt)}</li>`).join('')}</ul>
                <span class="pk-tags">${Picks.tagsOf(r.t).slice(0, 4).map(x => `<span>${esc(x)}</span>`).join('')}</span></div>
              <span class="pk-score" title="Encaje con la partida"><b class="num">${r.score}</b><span class="pk-bar"><span style="width:${Math.round(r.score / Math.max(best, 1) * 100)}%"></span></span></span>
            </article>`).join('') : `<p class="pk-none">${st.owned && onlyOwned ? 'Ningún campeón tuyo encaja en esta posición con lo elegido. Quita «Solo los que tengo».' : 'No hay campeones para esta posición.'}</p>`}
          <p class="pk-note">Recomendaciones por composición de equipos (qué le falta al tuyo, con quién combina y qué castiga al rival) y tu maestría. No son estadísticas de victorias.</p>
        </section>
        <section class="pk-team enemy" aria-label="Rivales"><h2>Rivales</h2>${st.slotsE.map((s, i) => slot(s, 'e', i)).join('')}
          ${st.bans.length ? `<h3>Baneados</h3><div class="pk-bans">${st.bans.map(b => champIcon(b, 'sm')).join('')}</div>` : ''}
          ${live ? '' : `<button class="btn ghost sm" id="pk-ban">${ico('plus', 14)}Añadir baneo</button>`}</section>
      </div></div>`;
  }

  function pickChampion(title) {
    return new Promise((resolve) => {
      const d = document.createElement('div');
      d.className = 'dlg-back';
      const all = DD.allChamps().sort((a, b) => a.name.localeCompare(b.name));
      d.innerHTML = `<div class="dlg pk-dlg" role="dialog" aria-modal="true" aria-label="${esc(title)}">
        <h2>${esc(title)}</h2>
        <label class="field">${ico('search', 16)}<span class="sr">Buscar campeón</span><input class="search" id="pk-q" placeholder="Buscar campeón" autocomplete="off"></label>
        <div class="pk-all" id="pk-all">${all.map(c => `<button data-c="${esc(c.id)}" title="${esc(c.name)}">${champIcon(c.id)}<span>${esc(c.name)}</span></button>`).join('')}</div>
        <div class="dlg-acts"><button class="btn ghost" data-x="clear">Quitar</button><button class="btn" data-x="cancel">Cancelar</button></div></div>`;
      document.body.appendChild(d);
      const q = d.querySelector('#pk-q'); q.focus();
      q.oninput = () => { const v = q.value.trim().toLowerCase(); d.querySelectorAll('[data-c]').forEach(b => b.hidden = v && !b.title.toLowerCase().includes(v)); };
      q.onkeydown = (e) => { if (e.key === 'Enter') { const b = d.querySelector('[data-c]:not([hidden])'); if (b) { d.remove(); resolve(b.dataset.c); } } };
      const close = (v) => { d.remove(); document.removeEventListener('keydown', esc_); resolve(v); };
      const esc_ = (e) => { if (e.key === 'Escape') close(undefined); };
      document.addEventListener('keydown', esc_);
      d.onclick = (e) => {
        const c = e.target.closest('[data-c]'); if (c) return close(c.dataset.c);
        const x = e.target.closest('[data-x]'); if (x) return close(x.dataset.x === 'clear' ? null : undefined);
        if (e.target === d) close(undefined);
      };
    });
  }

  async function poll() {
    let d = null;
    try { d = await host.call('seleccion'); } catch { }
    if (!root) return;
    if (d && d.cliente) account = { owned: d.disponibles || account.owned, mastery: d.maestria || account.mastery };
    const next = d && d.fase === 'ChampSelect' && d.aliados ? fromClient(d) : null;
    const key = JSON.stringify(next) + JSON.stringify(account.owned ? account.owned.length : 0);
    if (key !== last) { last = key; live = next; render(); }
  }

  return {
    async enter(r) {
      root = r;
      root.innerHTML = '<p class="dim" style="padding:28px 40px">Cargando campeones…</p>';
      await DD.init();
      if (!DD.allChamps().length) { root.innerHTML = `<div class="empty"><span class="e-ico">${ico('circle-alert', 26)}</span><h2>No se pudieron cargar los campeones</h2><p>Hace falta internet para descargar la lista de campeones de Riot.</p></div>`; return; }
      render();
      root.onclick = async (e) => {
        const t = (s) => e.target.closest(s);
        const p = t('[data-pos]');
        if (p) { manual.pos = p.dataset.pos; store.set('pkManual', manual); render(); return; }
        if (t('#pk-clear')) { manual = { pos: manual.pos, allies: [null, null, null, null, null], enemies: [null, null, null, null, null], bans: [], me: manual.me }; store.set('pkManual', manual); render(); return; }
        if (t('#pk-ban')) { const c = await pickChampion('Añadir un baneo'); if (c) { manual.bans = [...new Set([...manual.bans, c])].slice(0, 10); store.set('pkManual', manual); render(); } return; }
        const s = t('[data-slot]');
        if (s && !live) {
          const side = s.dataset.slot[0], i = +s.dataset.slot.slice(1);
          if (side === 'a' && i === manual.me) { toast('Este hueco eres tú: elige tu posición arriba y mira las recomendaciones'); return; }
          const c = await pickChampion(side === 'a' ? 'Campeón de tu equipo' : 'Campeón rival');
          if (c === undefined) return;
          (side === 'a' ? manual.allies : manual.enemies)[i] = c;
          store.set('pkManual', manual); render();
        }
      };
      root.onchange = (e) => { if (e.target.id === 'pk-own') { onlyOwned = e.target.checked; store.set('pkSoloMios', onlyOwned); render(); } };
      await poll();
      timer = setInterval(poll, 2000);
    },
    leave() { clearInterval(timer); timer = null; root = null; live = null; last = null; }
  };
})();

// Aviso cuando empieza una selección de campeón y no estás en Picks.
(() => {
  let was = false;
  setInterval(async () => {
    if (app.current === app.views.picks) { was = true; return; }
    let d = null;
    try { d = await host.call('seleccion'); } catch { return; }
    const now = !!(d && d.fase === 'ChampSelect');
    const nav = document.querySelector('[data-nav="picks"]');
    if (nav) nav.classList.toggle('live', now);
    if (now && !was) toast('Selección de campeón: abre Picks para ver qué elegir', 5000);
    was = now;
  }, 5000);
})();
