// ======================================================================
//  Camino a Master: lee tu rango y tus últimas clasificatorias del cliente
//  de LoL, calcula cuántas partidas te faltan según tu winrate y el LP que
//  ganas y pierdes, y te dice en qué mejorar comparando con referencias.
// ======================================================================
const Ranked = (() => {
  const TIERS = ['IRON', 'BRONZE', 'SILVER', 'GOLD', 'PLATINUM', 'EMERALD', 'DIAMOND', 'MASTER', 'GRANDMASTER', 'CHALLENGER'];
  const TIER_ES = { IRON: 'Hierro', BRONZE: 'Bronce', SILVER: 'Plata', GOLD: 'Oro', PLATINUM: 'Platino', EMERALD: 'Esmeralda', DIAMOND: 'Diamante', MASTER: 'Maestro', GRANDMASTER: 'Gran Maestro', CHALLENGER: 'Aspirante' };
  const TIER_COLOR = { IRON: '#8C8C99', BRONZE: '#B87A55', SILVER: '#A9B8C8', GOLD: '#E8B84A', PLATINUM: '#4FC7B8', EMERALD: '#34C77B', DIAMOND: '#6FA8FF', MASTER: '#C06BFF', GRANDMASTER: '#EF5350', CHALLENGER: '#F5D76E' };
  const DIV = { IV: 4, III: 3, II: 2, I: 1 };
  const MASTER_LP = 7 * 400;
  // LP totales desde Hierro IV 0 LP. Cada división son 100 LP; Maestro y superiores no tienen divisiones.
  function total(liga, division, lp) {
    const t = TIERS.indexOf(liga);
    if (t < 0) return null;
    if (t >= 7) return MASTER_LP + (lp || 0);
    return t * 400 + (4 - (DIV[division] || 4)) * 100 + (lp || 0);
  }
  const label = (q) => !q || !q.liga || q.liga === 'NONE' ? 'Sin clasificar' : `${TIER_ES[q.liga] || q.liga}${TIERS.indexOf(q.liga) < 7 ? ' ' + q.division : ''} · ${q.lp} LP`;
  // Partidas esperadas para ganar "need" LP con un winrate w, ganando g y perdiendo l por partida.
  function games(need, w, g, l) {
    const net = w * g - (1 - w) * l;
    return net <= 0 ? Infinity : Math.ceil(need / net);
  }
  const breakEven = (g, l) => l / (g + l);
  // LP que ganas y pierdes de verdad, a partir de lo que el programa apunta tras cada partida.
  function measured(snaps, cola) {
    const list = snaps.filter(s => s.cola === cola);
    const wins = [], losses = [];
    for (let i = 1; i < list.length; i++) {
      const a = list[i - 1], b = list[i];
      const dw = b.victorias - a.victorias, dl = b.derrotas - a.derrotas;
      if (dw + dl !== 1) continue;
      const d = total(b.liga, b.division, b.lp) - total(a.liga, a.division, a.lp);
      if (d == null || Math.abs(d) > 60) continue;   // ascensos o descensos raros: fuera
      if (dw === 1 && d > 0) wins.push(d);
      if (dl === 1 && d < 0) losses.push(-d);
    }
    const avg = (x) => x.length ? x.reduce((a, b) => a + b, 0) / x.length : null;
    return { win: avg(wins), loss: avg(losses), n: wins.length + losses.length };
  }
  return { TIERS, TIER_ES, TIER_COLOR, total, label, games, breakEven, measured, MASTER_LP };
})();

app.views.perfil = (() => {
  let root = null, data = null;
  let cola = store.get('perfilCola', 'RANKED_SOLO_5x5');
  const POSN = { TOP: 'Superior', JUNGLE: 'Jungla', MIDDLE: 'Medio', BOTTOM: 'Tirador', UTILITY: 'Apoyo' };
  // Referencias orientativas de jugadores de Maestro, por posición.
  const REF = {
    cs: { TOP: 7.5, MIDDLE: 8, BOTTOM: 8, JUNGLE: 6, UTILITY: null },
    vision: { TOP: 0.8, MIDDLE: 0.9, BOTTOM: 0.8, JUNGLE: 1.1, UTILITY: 2.2 },
    deaths: { TOP: 4.5, MIDDLE: 4.5, BOTTOM: 4.5, JUNGLE: 5, UTILITY: 5.5 }
  };

  function analyse(games) {
    const ranked = games.filter(g => g.cola === (cola === 'RANKED_SOLO_5x5' ? 420 : 440) && g.duracion >= 300);
    const n = ranked.length;
    if (!n) return null;
    const sum = (f) => ranked.reduce((a, g) => a + f(g), 0);
    const wins = sum(g => g.victoria ? 1 : 0);
    const mins = sum(g => g.duracion) / 60;
    const pos = {};
    ranked.forEach(g => { if (g.posicion) pos[g.posicion] = (pos[g.posicion] || 0) + 1; });
    const main = Object.entries(pos).sort((a, b) => b[1] - a[1])[0];
    const champs = {};
    ranked.forEach(g => {
      const c = champs[g.campeonKey] || (champs[g.campeonKey] = { key: g.campeonKey, n: 0, w: 0, k: 0, d: 0, a: 0 });
      c.n++; c.w += g.victoria ? 1 : 0; c.k += g.k; c.d += g.d; c.a += g.a;
    });
    const pool = Object.values(champs).sort((a, b) => b.n - a.n);
    // Lo mismo, solo en tu posición principal (para recomendarte campeones de esa posición).
    const champsMain = {};
    ranked.filter(g => main && g.posicion === main[0]).forEach(g => {
      const c = champsMain[g.campeonKey] || (champsMain[g.campeonKey] = { key: g.campeonKey, n: 0, w: 0 });
      c.n++; c.w += g.victoria ? 1 : 0;
    });
    const top3 = pool.slice(0, 3).reduce((a, c) => a + c.n, 0) / n;
    // Rachas: ¿cómo te va justo después de perder dos seguidas en la misma sesión?
    const byTime = ranked.slice().sort((a, b) => a.fecha - b.fecha);
    let afterTwo = 0, afterTwoW = 0;
    for (let i = 2; i < byTime.length; i++) {
      const a = byTime[i - 2], b = byTime[i - 1], c = byTime[i];
      if (!a.victoria && !b.victoria && c.fecha - b.fecha < 2 * 3600e3) { afterTwo++; afterTwoW += c.victoria ? 1 : 0; }
    }
    const days = Math.max(1, (Date.now() - Math.min(...ranked.map(g => g.fecha))) / 86400e3);
    const recent14 = ranked.filter(g => Date.now() - g.fecha < 14 * 86400e3).length;
    return {
      n, wins, wr: wins / n, kda: (sum(g => g.k) + sum(g => g.a)) / Math.max(1, sum(g => g.d)),
      deaths: sum(g => g.d) / n, csMin: sum(g => g.cs) / mins, visMin: sum(g => g.vision) / mins,
      main: main ? main[0] : '', mainShare: main ? main[1] / n : 0, pool, poolMain: Object.values(champsMain), distinct: pool.length, top3,
      afterTwo, afterTwoWr: afterTwo ? afterTwoW / afterTwo : null,
      perDay: recent14 ? recent14 / 14 : n / days, avgMin: mins / n
    };
  }

  function advice(st, q, need, g, l) {
    const out = [];
    const be = Ranked.breakEven(g, l);
    if (q && q.provisional) out.push({ p: 0, t: 'Termina las partidas de clasificación', d: `Te quedan ${q.provisionalesRestantes}. Hasta entonces el rango no es definitivo.` });
    if (!st) return out;
    const pos = st.main;
    if (st.wr < be) out.push({ p: 1, t: `Necesitas ganar más del ${Math.round(be * 100)}% para subir`, d: `Ahora ganas el ${Math.round(st.wr * 100)}% en tus últimas ${st.n} partidas: con ese ritmo el LP no sube. Lo que más mueve el winrate está en los puntos de abajo.` });
    if (REF.deaths[pos] && st.deaths > REF.deaths[pos] + 0.5) out.push({ p: 2, t: `Muere menos: ${num(st.deaths, 1)} muertes por partida`, d: `En Maestro, en ${POSN[pos] || 'tu posición'}, se ronda ${num(REF.deaths[pos], 1)}. Cada muerte regala oro y tiempo; revisa en tus vídeos las muertes de antes del minuto 15.` });
    if (REF.cs[pos] && st.csMin < REF.cs[pos] - 0.5) out.push({ p: 3, t: `Farmea más: ${num(st.csMin, 1)} súbditos por minuto`, d: `La referencia en Maestro es ${num(REF.cs[pos], 1)} o más. Practica el último golpe y no dejes oleadas sin recoger entre peleas.` });
    if (REF.vision[pos] && st.visMin < REF.vision[pos] - 0.2) out.push({ p: 4, t: `Más visión: ${num(st.visMin, 2)} de puntuación por minuto`, d: `En Maestro, en ${POSN[pos] || 'tu posición'}, se ronda ${num(REF.vision[pos], 1)}. Compra guardas de control y cambia el amuleto según la fase.` });
    if (st.distinct >= 8 && st.top3 < 0.6) out.push({ p: 5, t: `Reduce tu lista de campeones: has jugado ${st.distinct} distintos`, d: `Tus 3 más jugados son solo el ${Math.round(st.top3 * 100)}% de tus partidas. Céntrate en 2 o 3 para jugar siempre con ventaja de experiencia.` });
    const best = st.poolMain.filter(c => c.n >= 4).sort((a, b) => b.w / b.n - a.w / a.n)[0];
    if (best && best.w / best.n >= st.wr + 0.08) out.push({ p: 6, t: `Juega más ${DD.champName(DD.champIdFromKey(best.key))}`, d: `En ${POSN[pos] || 'tu posición'} ganas el ${Math.round(best.w / best.n * 100)}% con él en ${best.n} partidas, más que tu media.` });
    if (st.mainShare < 0.6 && st.n >= 10) out.push({ p: 7, t: 'Juega siempre en la misma posición', d: `Solo el ${Math.round(st.mainShare * 100)}% de tus partidas son de ${POSN[pos] || 'tu posición principal'}. Elige posición principal y secundaria y evita el relleno.` });
    if (st.afterTwo >= 4 && st.afterTwoWr != null && st.afterTwoWr < st.wr - 0.08) out.push({ p: 8, t: 'Para después de perder dos seguidas', d: `Después de dos derrotas seguidas solo ganas el ${Math.round(st.afterTwoWr * 100)}% (${st.afterTwo} partidas). Descansa un rato antes de la siguiente.` });
    if (st.kda >= 3 && st.wr < be) out.push({ p: 9, t: 'Convierte tus ventajas en objetivos', d: `Tu KDA es bueno (${num(st.kda, 1)}) pero no ganas lo suficiente: después de ganar una pelea, ve a por torres, dragones y Barón.` });
    if (!out.length || out.every(x => x.p === 0)) out.push({ p: 10, t: 'Vas por buen camino', d: 'Tus números están cerca de los de Maestro. Mantén el ritmo y revisa tus derrotas en vídeo para encontrar el siguiente paso.' });
    return out.sort((a, b) => a.p - b.p);
  }

  function stat(label, value, ref, good, help) {
    return `<div class="pf-stat ${good == null ? '' : good ? 'ok' : 'bad'}" title="${esc(help || '')}"><span>${label}</span><b class="num">${value}</b>${ref ? `<small>${ref}</small>` : ''}</div>`;
  }

  function render() {
    if (!root) return;
    if (!data || !data.cliente) {
      root.innerHTML = `<div class="empty"><span class="e-ico">${ico('crown', 26)}</span><h2>Abre el cliente de LoL</h2><p>Para analizar tu perfil, el programa lee tu rango y tus últimas partidas del cliente de League of Legends.</p><div class="e-acts"><button class="btn primary" id="pf-retry">${ico('rotate-cw', 16)}Volver a intentarlo</button></div></div>`;
      return;
    }
    const q = (data.colas || []).find(x => x.cola === cola);
    const st = analyse(data.partidas || []);
    const m = Ranked.measured(data.lp || [], cola);
    let g = store.get('pfGana', null), l = store.get('pfPierde', null);
    const auto = g == null || l == null;
    if (auto) { g = m.n >= 4 && m.win ? Math.round(m.win) : 25; l = m.n >= 4 && m.loss ? Math.round(m.loss) : 25; }
    const now = q && q.liga && q.liga !== 'NONE' ? Ranked.total(q.liga, q.division, q.lp) : null;
    const need = now == null ? null : Math.max(0, Ranked.MASTER_LP - now);
    const wr = st ? st.wr : (q && q.victorias + q.derrotas ? q.victorias / (q.victorias + q.derrotas) : 0.5);
    const seasonWr = q && q.victorias + q.derrotas ? q.victorias / (q.victorias + q.derrotas) : null;
    const scen = [...new Set([Math.round(wr * 100), 52, 55, 60])].sort((a, b) => a - b);
    const perDay = st ? st.perDay : 0;
    const days = (n) => !isFinite(n) || !perDay ? '' : ` · unos ${Math.max(1, Math.round(n / perDay))} días a tu ritmo`;
    const s = data.invocador || {};
    const color = q ? Ranked.TIER_COLOR[q.liga] || 'var(--fog)' : 'var(--fog)';
    const pctMaster = now == null ? 0 : Math.min(100, now / Ranked.MASTER_LP * 100);
    const tips = advice(st, q, need, g, l);
    root.innerHTML = `<div class="pf">
      <div class="page-head">
        <div><h1>Camino a Maestro (Master)</h1><p class="page-sub">Tu rango, cuántas partidas te faltan y en qué mejorar</p></div>
        <div class="toolbar"><span class="seg" role="group" aria-label="Cola"><button data-cola="RANKED_SOLO_5x5" class="${cola === 'RANKED_SOLO_5x5' ? 'on' : ''}">Solo/Dúo</button><button data-cola="RANKED_FLEX_SR" class="${cola === 'RANKED_FLEX_SR' ? 'on' : ''}">Flexible</button></span>
          <button class="btn outline" id="pf-retry">${ico('rotate-cw', 16)}Actualizar</button></div>
      </div>
      <section class="pf-hero">
        <img class="pf-icon" src="${esc(DD.profileIcon(s.icono))}" alt="" onerror="this.style.visibility='hidden'">
        <div class="pf-who"><b>${esc(s.nombre || 'Invocador')}${s.tag ? `<span>#${esc(s.tag)}</span>` : ''}</b><small>Nivel ${s.nivel || '—'}</small></div>
        <div class="pf-rank" style="--tier:${color}"><span class="pf-tier">${esc(Ranked.label(q))}</span>
          <small>${q && q.victorias + q.derrotas ? `${q.victorias} V · ${q.derrotas} D · ${Math.round(seasonWr * 100)}% esta temporada` : 'Sin partidas clasificatorias esta temporada'}</small></div>
      </section>

      ${now != null && now >= Ranked.MASTER_LP ? `<section class="pf-card"><h2>Ya eres ${esc(Ranked.TIER_ES[q.liga])}</h2><p class="dim">Desde aquí no hay divisiones: subes a Gran Maestro y Retador según el LP del resto de jugadores de tu región.</p></section>` : `
      <section class="pf-card">
        <div class="pf-ladder" aria-label="Progreso hasta Maestro">
          ${Ranked.TIERS.slice(0, 8).map((t, i) => `<span style="left:${i / 7 * 100}%" class="${now != null && now >= i * 400 ? 'on' : ''}"><i style="background:${Ranked.TIER_COLOR[t]}"></i>${Ranked.TIER_ES[t]}</span>`).join('')}
          <div class="pf-track"><div class="pf-fill" style="width:${pctMaster}%"></div><div class="pf-you" style="left:${pctMaster}%"></div></div>
        </div>
        ${need == null ? '<p class="dim">Juega tus partidas de clasificación para ver cuánto te falta.</p>' : `
        <div class="pf-need"><div><span>Te faltan</span><b class="num">${num(need)} LP</b><small>para Maestro · ${num(Math.ceil(need / 100))} divisiones</small></div>
          <div class="pf-lp"><span>LP por partida ${auto ? (m.n >= 4 ? `<em>(medido en tus últimas ${m.n})</em>` : '<em>(estimado)</em>') : '<em>(a mano)</em>'}</span>
            <label>Ganas <input type="number" id="pf-g" min="5" max="50" value="${g}"></label><label>Pierdes <input type="number" id="pf-l" min="5" max="50" value="${l}"></label>
            ${auto ? '' : '<button class="btn ghost sm" id="pf-auto">Automático</button>'}</div></div>
        <table class="pf-scen"><thead><tr><th>Si ganas el</th><th>Partidas para Maestro</th></tr></thead><tbody>
          ${scen.map(p => { const n = Ranked.games(need, p / 100, g, l); return `<tr class="${p === Math.round(wr * 100) ? 'cur' : ''}"><td class="num">${p}%${p === Math.round(wr * 100) ? ' <span class="dim">(el tuyo ahora)</span>' : ''}</td><td>${isFinite(n) ? `<b class="num">≈ ${num(n)}</b><span class="dim">${days(n)}</span>` : '<span class="neg">No subes: pierdes más LP del que ganas</span>'}</td></tr>`; }).join('')}
        </tbody></table>
        <p class="pf-note">Para no bajar necesitas ganar al menos el ${Math.round(Ranked.breakEven(g, l) * 100)}%. El LP de cada partida depende de tu MMR oculto: si ganas más de lo que pierdes, tu MMR está por encima de tu rango. El programa apunta tu LP después de cada partida para medirlo; hasta tener 4 se usa ±25.</p>`}
      </section>`}

      <div class="pf-cols">
        <section class="pf-card">
          <h2>Qué hacer para subir</h2>
          <ol class="pf-tips">${tips.map(x => `<li><b>${esc(x.t)}</b><span>${esc(x.d)}</span></li>`).join('')}</ol>
        </section>
        <section class="pf-card">
          <h2>Tus últimas ${st ? st.n : 0} clasificatorias${st && st.main ? ` · sobre todo ${esc(POSN[st.main] || '')}` : ''}</h2>
          ${st ? `<div class="pf-stats">
            ${stat('Winrate', Math.round(st.wr * 100) + '%', `mínimo ${Math.round(Ranked.breakEven(g, l) * 100)}%`, st.wr >= Ranked.breakEven(g, l))}
            ${stat('KDA', num(st.kda, 1), 'Maestro ≈ 3', st.kda >= 3)}
            ${stat('Muertes', num(st.deaths, 1), REF.deaths[st.main] ? `Maestro ≈ ${num(REF.deaths[st.main], 1)}` : '', REF.deaths[st.main] ? st.deaths <= REF.deaths[st.main] + 0.5 : null)}
            ${stat('CS/min', num(st.csMin, 1), REF.cs[st.main] ? `Maestro ≈ ${num(REF.cs[st.main], 1)}` : '', REF.cs[st.main] ? st.csMin >= REF.cs[st.main] - 0.5 : null)}
            ${stat('Visión/min', num(st.visMin, 2), REF.vision[st.main] ? `Maestro ≈ ${num(REF.vision[st.main], 1)}` : '', REF.vision[st.main] ? st.visMin >= REF.vision[st.main] - 0.2 : null)}
            ${stat('Campeones', st.distinct, `top 3: ${Math.round(st.top3 * 100)}%`, st.distinct < 8 || st.top3 >= 0.6)}
          </div>
          <h3>Tus campeones</h3>
          <div class="pf-pool">${st.pool.slice(0, 6).map(c => { const id = DD.champIdFromKey(c.key); return `<div class="pf-ch">${champIcon(id)}<span><b>${esc(DD.champName(id))}</b><small class="num">${c.n} partidas · ${Math.round(c.w / c.n * 100)}% · ${num((c.k + c.a) / Math.max(1, c.d), 1)} KDA</small></span><span class="pf-wr"><span style="width:${Math.round(c.w / c.n * 100)}%;background:${c.w / c.n >= 0.5 ? 'var(--ally)' : 'var(--enemy)'}"></span></span></div>`; }).join('')}</div>`
          : '<p class="dim">No hay partidas clasificatorias recientes de esta cola en tu historial.</p>'}
          <p class="pf-note">Las referencias de Maestro son orientativas.</p>
        </section>
      </div>
    </div>`;
  }

  async function load() {
    if (!root) return;
    try { data = await host.call('perfil', null, 30000); } catch (e) { data = null; toast(e.message); }
    await DD.init();
    render();
  }

  return {
    async enter(r) {
      root = r;
      root.innerHTML = '<p class="dim" style="padding:28px 40px">Leyendo tu perfil del cliente de LoL…</p>';
      root.onclick = (e) => {
        if (e.target.closest('#pf-retry')) { root.innerHTML = '<p class="dim" style="padding:28px 40px">Leyendo tu perfil…</p>'; load(); return; }
        const c = e.target.closest('[data-cola]');
        if (c) { cola = c.dataset.cola; store.set('perfilCola', cola); render(); return; }
        if (e.target.closest('#pf-auto')) { store.set('pfGana', null); store.set('pfPierde', null); render(); }
      };
      root.onchange = (e) => {
        if (e.target.id === 'pf-g' || e.target.id === 'pf-l') {
          const g = Math.min(50, Math.max(5, +$('#pf-g', root).value || 25)), l = Math.min(50, Math.max(5, +$('#pf-l', root).value || 25));
          store.set('pfGana', g); store.set('pfPierde', l); setTimeout(render, 0);   // fuera del evento: el campo se está cerrando
        }
      };
      await load();
    },
    leave() { root = null; }
  };
})();
