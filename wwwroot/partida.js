'use strict';

// ======================================================================
//  Datos de una partida: lo que se apuntó durante la partida (datos.json)
//  + lo que da el cliente de LoL al terminar (cliente-*.json, opcional).
// ======================================================================
const Game = (() => {
  const cache = new Map();
  const LANE_END = 14 * 60, MID_END = 25 * 60;
  const MAP = { minX: -120, minY: -120, maxX: 14870, maxY: 14980 };

  async function load(carpeta) {
    if (cache.has(carpeta)) return cache.get(carpeta);
    const read = (f) => host.readJson(carpeta, f).catch(() => null);
    const [datos, notas, fin, partida, linea] = await Promise.all(
      [read('datos.json'), read('notas.json'), read('cliente-fin.json'), read('cliente-partida.json'), read('cliente-linea.json')]);
    if (!datos) throw new Error('No se encontraron los datos de esta partida.');
    await DD.init();
    const m = build(carpeta, datos, Array.isArray(notas) ? notas : [], fin, partida, linea);
    cache.set(carpeta, m);
    return m;
  }

  // ---- Partidas traídas del historial del cliente (sin grabar): se reconstruye todo con la línea de tiempo ----
  const POS_OF = (p) => {
    const lane = (p.timeline || {}).lane || '', role = (p.timeline || {}).role || '';
    if (lane === 'TOP') return 'TOP';
    if (lane === 'JUNGLE' || p.spell1Id === 11 || p.spell2Id === 11) return 'JUNGLE';
    if (lane === 'MIDDLE' || lane === 'MID') return 'MIDDLE';
    if (lane === 'BOTTOM' || lane === 'BOT') return /SUPPORT/.test(role) ? 'UTILITY' : 'BOTTOM';
    return '';
  };
  const DRAGON_TYPE = { FIRE_DRAGON: 'Fire', WATER_DRAGON: 'Water', EARTH_DRAGON: 'Earth', AIR_DRAGON: 'Air', HEXTECH_DRAGON: 'Hextech', CHEMTECH_DRAGON: 'Chemtech', ELDER_DRAGON: 'Elder' };
  const MONSTER = { BARON_NASHOR: 'BaronKill', RIFTHERALD: 'HeraldKill', HORDE: 'HordeKill', ATAKHAN: 'AtakhanKill' };
  const LANE = { TOP_LANE: 'L', MID_LANE: 'C', BOT_LANE: 'R' };

  function fromClient(d, partida, linea) {
    const ids = {};
    for (const x of partida.participantIdentities || []) ids[x.participantId] = x.player || {};
    const parts = (partida.participants || []).slice().sort((a, b) => a.participantId - b.participantId);
    const players = parts.map(p => {
      const who = ids[p.participantId] || {};
      const st = p.stats || {};
      const nombre = who.gameName || who.summonerName || ('Jugador ' + p.participantId);
      return {
        pid: p.participantId, nombre, riotId: who.gameName ? `${who.gameName}#${who.tagLine || ''}` : nombre, invocador: who.summonerName || '',
        campeonId: DD.champIdFromKey(p.championId) || String(p.championId), equipo: p.teamId === 200 ? 'CHAOS' : 'ORDER',
        posicion: POS_OF(p), yo: !!(d.yoPuuid && who.puuid === d.yoPuuid), bot: false,
        hechizos: [p.spell1Id, p.spell2Id], runaClave: st.perk0, runaPrincipal: st.perkPrimaryStyle, runaSecundaria: st.perkSubStyle
      };
    });
    if (!players.some(p => p.yo)) {
      const guess = players.find(p => d.campeonId && String(p.campeonId).toLowerCase() === String(d.campeonId).toLowerCase());
      if (guess) guess.yo = true;
    }
    const idx = {}; players.forEach((p, i) => idx[p.pid] = i);
    const nameOf = (pid) => idx[pid] != null ? players[idx[pid]].nombre : null;
    const teamName = (teamId) => { const p = players.find(x => x.equipo === (teamId === 200 ? 'CHAOS' : 'ORDER')); return p ? p.nombre : null; };
    const me = players.findIndex(p => p.yo);
    const dur = partida.gameDuration || d.duracion || 0;

    // Recorre los eventos en orden: KDA, objetos y habilidades de cada uno, y los eventos de la partida.
    const frames = ((linea && linea.frames) || []).slice().sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0));
    const kda = players.map(() => ({ k: 0, d: 0, a: 0 }));
    const bags = players.map(() => []);
    const hab = [0, 0, 0, 0];
    const eventos = [{ EventName: 'GameStart', EventTime: 0 }];
    if (dur > 70) eventos.push({ EventName: 'MinionsSpawning', EventTime: 65 });
    const buys = [], skills = [];
    let firstBlood = false;
    const snaps = [];
    const snapshot = (f) => {
      const g = (f.timestamp || 0) / 1000;
      const pf = f.participantFrames || {};
      snaps.push({
        g, yo: { lvl: me >= 0 && pf[players[me].pid] ? pf[players[me].pid].level : 0, hab: hab.slice() },
        p: players.map((p, i) => {
          const x = pf[p.pid] || {};
          return { k: kda[i].k, d: kda[i].d, a: kda[i].a, cs: (x.minionsKilled || 0) + (x.jungleMinionsKilled || 0), w: 0, lvl: x.level || 0, it: bags[i].slice(0, 7), m: false };
        })
      });
    };
    const remove = (i, id) => { const b = bags[i]; const k = b.indexOf(id); if (k >= 0) b.splice(k, 1); };
    for (const f of frames) {
      for (const e of (f.events || []).slice().sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0))) {
        const g = (e.timestamp || 0) / 1000;
        const i = idx[e.participantId];
        switch (e.type) {
          case 'CHAMPION_KILL': {
            const vi = idx[e.victimId], ki = idx[e.killerId];
            if (vi != null) kda[vi].d++;
            if (ki != null) kda[ki].k++;
            for (const a of e.assistingParticipantIds || []) if (idx[a] != null) kda[idx[a]].a++;
            eventos.push({
              EventName: 'ChampionKill', EventTime: g, VictimName: nameOf(e.victimId),
              KillerName: nameOf(e.killerId) || 'Minion', Assisters: (e.assistingParticipantIds || []).map(nameOf).filter(Boolean)
            });
            if (!firstBlood && ki != null) { firstBlood = true; eventos.push({ EventName: 'FirstBlood', EventTime: g, Recipient: nameOf(e.killerId) }); }
            break;
          }
          case 'CHAMPION_SPECIAL_KILL':
            if (e.killType === 'KILL_MULTI' && e.multiKillLength >= 2) eventos.push({ EventName: 'Multikill', EventTime: g, KillerName: nameOf(e.killerId), KillStreak: e.multiKillLength });
            if (e.killType === 'KILL_ACE') eventos.push({ EventName: 'Ace', EventTime: g, Acer: nameOf(e.killerId) });
            break;
          case 'ELITE_MONSTER_KILL': {
            const killer = nameOf(e.killerId) || teamName(e.killerTeamId);
            if (e.monsterType === 'DRAGON') eventos.push({ EventName: 'DragonKill', EventTime: g, KillerName: killer, DragonType: DRAGON_TYPE[e.monsterSubType] || '' });
            else if (MONSTER[e.monsterType]) eventos.push({ EventName: MONSTER[e.monsterType], EventTime: g, KillerName: killer });
            break;
          }
          case 'BUILDING_KILL': {
            const t = e.teamId === 200 ? 2 : 1, l = LANE[e.laneType] || 'C';
            if (e.buildingType === 'TOWER_BUILDING') eventos.push({ EventName: 'TurretKilled', EventTime: g, TurretKilled: `Turret_T${t}_${l}_${e.towerType || ''}` });
            else if (e.buildingType === 'INHIBITOR_BUILDING') eventos.push({ EventName: 'InhibKilled', EventTime: g, InhibKilled: `Barracks_T${t}_${l}1` });
            break;
          }
          case 'ITEM_PURCHASED':
            if (i != null) { bags[i].push(e.itemId); if (i === me && DD.itemGold(e.itemId) >= 900) buys.push({ id: e.itemId, g }); }
            break;
          case 'ITEM_SOLD': case 'ITEM_DESTROYED':
            if (i != null) remove(i, e.itemId);
            break;
          case 'ITEM_UNDO':
            if (i != null) {
              if (e.beforeId) { remove(i, e.beforeId); if (i === me) { const k = buys.map(b => b.id).lastIndexOf(e.beforeId); if (k >= 0) buys.splice(k, 1); } }
              if (e.afterId) bags[i].push(e.afterId);
            }
            break;
          case 'SKILL_LEVEL_UP':
            if (i === me && e.levelUpType !== 'EVOLVE' && e.skillSlot >= 1 && e.skillSlot <= 4) { hab[e.skillSlot - 1]++; skills.push(e.skillSlot - 1); }
            break;
        }
      }
      snapshot(f);
    }
    // Último momento: el resultado oficial de cada jugador (KDA, súbditos y objetos finales).
    snaps.push({
      g: Math.max(dur, snaps.length ? snaps[snaps.length - 1].g : 0), yo: { lvl: me >= 0 ? (parts[me].stats || {}).champLevel : 0, hab: hab.slice() },
      p: parts.map(p => {
        const st = p.stats || {};
        return {
          k: st.kills || 0, d: st.deaths || 0, a: st.assists || 0, cs: (st.totalMinionsKilled || 0) + (st.neutralMinionsKilled || 0), w: st.visionScore || 0,
          lvl: st.champLevel || 0, it: [st.item0, st.item1, st.item2, st.item3, st.item4, st.item5, st.item6].map(x => x || 0), m: false
        };
      })
    });
    const win = me >= 0 ? !!(parts[me].stats || {}).win : null;
    eventos.push({ EventName: 'GameEnd', EventTime: dur, Result: win == null ? '' : win ? 'Win' : 'Lose' });
    eventos.sort((a, b) => a.EventTime - b.EventTime);
    return { players, snaps, eventos, buys, skills, dur };
  }

  function build(carpeta, d, notas, fin, partida, linea) {
    let client = null;
    if ((!d.jugadores || !d.jugadores.length) && partida && Array.isArray(partida.participants)) {
      client = fromClient(d, partida, linea);
      d = Object.assign({}, d, { jugadores: client.players, instantaneas: client.snaps, eventos: client.eventos, duracion: client.dur });
      if (!d.resultado) { const w = client.eventos[client.eventos.length - 1].Result; d.resultado = w === 'Win' ? 'Victoria' : w === 'Lose' ? 'Derrota' : null; }
    }
    const players = (d.jugadores || []).map((p, i) => Object.assign({ i }, p));
    const me = players.find(p => p.yo) || players[0] || { equipo: 'ORDER', campeonId: d.campeonId };
    const myTeam = me.equipo || 'ORDER';
    const rival = me.posicion ? players.find(p => p.equipo !== myTeam && p.posicion === me.posicion) : null;
    const snaps = (d.instantaneas || []).slice().sort((a, b) => a.g - b.g);
    const dur = Math.max(d.duracion || 0, snaps.length ? snaps[snaps.length - 1].g : 0);
    const sync = makeSync(d.sync);
    const m = {
      carpeta, d, players, me, myTeam, rival, snaps, dur, sync, notas,
      video: d.video ? `https://videos.revisor/${encodeURIComponent(carpeta)}/${d.video}` : null,
      result: d.resultado, mode: d.modo,
      rate: 1 / (d.velocidadGrabacion || 1),   // vídeos de replays grabados a 2×: se ven a velocidad real
      buys: client ? client.buys : null, skills: client ? client.skills : null, fromClient: !!client
    };

    // Cliente de LoL: participantId -> jugador (por campeón, que no se repite en una partida).
    m.byPid = {};
    const sameChamp = (a, b) => String(a || '').toLowerCase() === String(b || '').toLowerCase();
    const parts = (partida && (partida.participants || partida.participantIdentities)) ? partida.participants || [] : [];
    for (const p of parts) {
      const cid = DD.champIdFromKey(p.championId);
      const pl = players.find(x => x.pid === p.participantId) ||
        players.find(x => x.pid == null && (sameChamp(x.campeonId, cid) || sameChamp(DD.champName(x.campeonId), DD.champName(cid))));
      if (pl) { m.byPid[p.participantId] = pl.i; pl.lcu = p.stats || {}; }
    }
    if (!parts.length && fin && Array.isArray(fin.teams)) {
      for (const t of fin.teams) for (const p of t.players || []) {
        const cid = DD.champIdFromKey(p.championId);
        const pl = players.find(x => sameChamp(x.campeonId, cid));
        if (pl && p.stats) pl.eog = p.stats;
      }
    }
    m.frames = linea && Array.isArray(linea.frames) ? linea.frames.map(f => ({ g: (f.timestamp || 0) / 1000, pf: f.participantFrames || {}, ev: f.events || [] })) : [];
    m.hasPositions = m.frames.length > 1 && Object.keys(m.byPid).length > 0;
    m.gold = buildGold(m);
    m.events = buildEvents(m);
    m.phases = buildPhases(m);
    return m;
  }

  // ---- Sincronización vídeo <-> reloj de la partida ----
  function makeSync(pairs) {
    const P = (pairs || []).filter(p => Array.isArray(p) && p.length === 2).sort((a, b) => a[1] - b[1]);
    const conv = (x, from, to) => {
      if (!P.length) return x;
      if (x <= P[0][from]) return P[0][to] - (P[0][from] - x);
      for (let i = 0; i < P.length - 1; i++) {
        const a = P[i], b = P[i + 1];
        if (x <= b[from]) {
          const span = b[from] - a[from];
          return span > 0 ? a[to] + (x - a[from]) / span * (b[to] - a[to]) : a[to];
        }
      }
      const last = P[P.length - 1];
      return last[to] + (x - last[from]);
    };
    return { g2v: g => conv(g, 1, 0), v2g: v => conv(v, 0, 1) };
  }

  function snapAt(m, g) {
    let s = m.snaps[0];
    for (const x of m.snaps) { if (x.g <= g) s = x; else break; }
    return s;
  }

  // ---- Nombres -> jugadores ----
  function findPlayer(m, name) {
    if (!name) return null;
    const n = String(name).toLowerCase();
    return m.players.find(p => [p.nombre, p.riotId, p.invocador, p.campeon].some(x => x && String(x).toLowerCase() === n) ||
      (p.riotId && p.riotId.toLowerCase().startsWith(n + '#'))) || null;
  }
  function who(m, name) {
    const p = findPlayer(m, name);
    if (p) return p.yo ? 'ti' : DD.champName(p.campeonId);
    const s = String(name || '');
    if (/^Turret/i.test(s)) return 'una torre';
    if (/Minion/i.test(s)) return 'los súbditos';
    if (/^SRU_|^Sru_|Baron|Dragon|Herald|Horde|Atakhan/i.test(s)) return 'un monstruo';
    return s || 'alguien';
  }
  function teamOfStructure(name) {
    const t = /_T(1|2)_/i.exec(name || '');
    return t ? (t[1] === '1' ? 'ORDER' : 'CHAOS') : null;
  }
  function laneOfStructure(name) {
    const l = /_(L|C|R)\d?_/i.exec(name || '') || /_T\d_(L|C|R)/i.exec(name || '');
    return l ? { L: 'superior', C: 'central', R: 'inferior' }[l[1].toUpperCase()] : '';
  }

  // ---- Zona del mapa a partir de unas coordenadas ----
  function zone(m, pos) {
    if (!pos) return '';
    const x = (pos.x - MAP.minX) / (MAP.maxX - MAP.minX), y = (pos.y - MAP.minY) / (MAP.maxY - MAP.minY);
    const blueSide = m.myTeam === 'ORDER';
    if (x < 0.17 && y < 0.17) return blueSide ? 'Tu base' : 'Base enemiga';
    if (x > 0.83 && y > 0.83) return blueSide ? 'Base enemiga' : 'Tu base';
    if (x < 0.12 || y > 0.88) return 'Línea superior';
    if (y < 0.12 || x > 0.88) return 'Línea inferior';
    if (Math.abs(x - y) < 0.07) return 'Línea central';
    if (Math.abs(x + y - 1) < 0.08) return y > x ? 'Río superior' : 'Río inferior';
    const ourHalf = (x + y < 1) === blueSide;
    return (ourHalf ? 'Jungla aliada' : 'Jungla enemiga') + (y > x ? ' superior' : ' inferior');
  }

  // ---- Eventos ----
  const DRAG = { Fire: 'infernal', Water: 'oceánico', Earth: 'de montaña', Air: 'de nubes', Hextech: 'hextech', Chemtech: 'quimtech', Elder: 'ancestral' };
  const KINDS = {
    muerte: ['Muerte', '#FF8A4C'], asesinato: ['Asesinato', '#5B9BFF'], asistencia: ['Asistencia', '#8DB8FF'],
    objetivo: ['Objetivo', '#E9B949'], objetivoRival: ['Objetivo', '#FF8A4C'], torre: ['Torre', '#38D1BF'], torreRival: ['Torre', '#FF8A4C'],
    pelea: ['Pelea', '#38D1BF'], otro: ['Partida', '#9AA7B4'], fase: ['Fase', '#9AA7B4'], fin: ['Final', '#38D1BF'], kill: ['Asesinato', '#7D8A97']
  };

  function killPosition(m, g, victim) {
    for (const f of m.frames) for (const e of f.ev) {
      if (e.type === 'CHAMPION_KILL' && Math.abs((e.timestamp || 0) / 1000 - g) < 4 && e.position) {
        if (!victim || m.byPid[e.victimId] === victim.i) return e.position;
      }
    }
    return null;
  }

  function buildEvents(m) {
    const out = [];
    const teamOf = (name) => { const p = findPlayer(m, name); return p ? p.equipo : null; };
    const forUs = (name) => teamOf(name) === m.myTeam;
    for (const e of m.d.eventos || []) {
      const g = e.EventTime || 0, n = e.EventName;
      let kind = null, label = '', place = '', mine = false;
      switch (n) {
        case 'GameStart': kind = 'otro'; label = 'Empieza la partida'; break;
        case 'MinionsSpawning': kind = 'otro'; label = 'Salen los súbditos'; break;
        case 'ChampionKill': {
          const killer = findPlayer(m, e.KillerName), victim = findPlayer(m, e.VictimName);
          const assisted = (e.Assisters || []).some(a => { const p = findPlayer(m, a); return p && p.yo; });
          if (victim && victim.yo) { kind = 'muerte'; label = `Te mata ${who(m, e.KillerName)}`; mine = true; }
          else if (killer && killer.yo) { kind = 'asesinato'; label = `Matas a ${who(m, e.VictimName)}`; mine = true; }
          else if (assisted) { kind = 'asistencia'; label = `Ayudas a matar a ${who(m, e.VictimName)}`; mine = true; }
          else { kind = 'kill'; label = `${cap(who(m, e.KillerName))} mata a ${who(m, e.VictimName)}`; }
          place = zone(m, killPosition(m, g, victim));
          break;
        }
        case 'FirstBlood': kind = 'otro'; label = `Primera sangre para ${who(m, e.Recipient)}`; mine = !!(findPlayer(m, e.Recipient) || {}).yo; break;
        case 'Multikill': {
          const p = findPlayer(m, e.KillerName);
          const word = { 2: 'Doble', 3: 'Triple', 4: 'Cuádruple', 5: 'Penta' }[e.KillStreak] || 'Multi';
          kind = p && p.yo ? 'asesinato' : 'kill'; label = `${word} asesinato de ${who(m, e.KillerName)}`; mine = !!(p && p.yo);
          break;
        }
        case 'Ace': kind = forUs(e.Acer) ? 'pelea' : 'muerte'; label = forUs(e.Acer) ? 'Aniquiláis al equipo rival' : 'El rival aniquila a tu equipo'; mine = true; break;
        case 'DragonKill': {
          const ours = forUs(e.KillerName);
          kind = ours ? 'objetivo' : 'objetivoRival';
          label = `Dragón ${DRAG[e.DragonType] || ''} para ${ours ? 'tu equipo' : 'el rival'}${e.Stolen === 'True' || e.Stolen === true ? ' (robado)' : ''}`;
          place = 'Río inferior'; mine = true; break;
        }
        case 'HeraldKill': case 'BaronKill': case 'HordeKill': case 'AtakhanKill': {
          const ours = forUs(e.KillerName);
          const what = { HeraldKill: 'Heraldo de la Grieta', BaronKill: 'Barón Nashor', HordeKill: 'Larvas del Vacío', AtakhanKill: 'Atakhan' }[n];
          kind = ours ? 'objetivo' : 'objetivoRival'; label = `${what} para ${ours ? 'tu equipo' : 'el rival'}`;
          place = n === 'BaronKill' || n === 'HeraldKill' || n === 'HordeKill' ? 'Río superior' : ''; mine = true; break;
        }
        case 'TurretKilled': case 'InhibKilled': {
          const struct = e.TurretKilled || e.InhibKilled || '';
          const owner = teamOfStructure(struct);
          const lost = owner === m.myTeam;
          const what = n === 'TurretKilled' ? 'torre' : 'inhibidor';
          kind = lost ? 'torreRival' : 'torre';
          label = lost ? `Cae tu ${what}` : `Derribáis un${what === 'torre' ? 'a' : ''} ${what}`;
          const lane = laneOfStructure(struct);
          place = lane ? 'Línea ' + lane : ''; mine = true; break;
        }
        case 'GameEnd': kind = 'fin'; label = e.Result === 'Win' ? 'Victoria' : e.Result === 'Lose' ? 'Derrota' : 'Fin de la partida'; mine = true; break;
        default: continue;
      }
      out.push({ g, kind, label, place, mine, color: KINDS[kind][1], kindLabel: KINDS[kind][0] });
    }
    // Marcas de fase, con su resumen.
    if (m.dur > LANE_END + 30) out.push({ g: LANE_END, kind: 'fase', label: 'Fin de la fase de líneas', place: '', mine: true, color: KINDS.fase[1], kindLabel: 'Fase' });
    if (m.dur > MID_END + 30) out.push({ g: MID_END, kind: 'fase', label: 'Fin del medio juego', place: '', mine: true, color: KINDS.fase[1], kindLabel: 'Fase' });
    out.sort((a, b) => a.g - b.g);
    out.forEach((e, i) => e.id = i);
    return out;
  }
  const cap = s => s ? s[0].toUpperCase() + s.slice(1) : s;

  // ---- Oro: del cliente (exacto, por minuto) o el valor de los objetos (cada 5 s) ----
  function itemsGold(items) { return (items || []).reduce((t, id) => t + DD.itemGold(id), 0); }
  function buildGold(m) {
    const series = [];
    let exact = false, label;
    const meI = m.me.i, rivI = m.rival ? m.rival.i : null;
    if (m.frames.length > 1 && m.byPid && Object.keys(m.byPid).length) {
      exact = true;
      for (const f of m.frames) {
        let mine = 0, other = 0, teamA = 0, teamB = 0;
        for (const pid in f.pf) {
          const idx = m.byPid[pid]; if (idx == null) continue;
          const gold = f.pf[pid].totalGold || 0;
          if (idx === meI) mine = gold;
          if (idx === rivI) other = gold;
          if (m.players[idx].equipo === m.myTeam) teamA += gold; else teamB += gold;
        }
        series.push({ g: f.g, diff: rivI != null ? mine - other : teamA - teamB, a: teamA, b: teamB });
      }
    } else if (DD.hasItems()) {
      for (const s of m.snaps) {
        const p = s.p || [];
        let teamA = 0, teamB = 0;
        p.forEach((x, idx) => { const v = itemsGold(x.it); if ((m.players[idx] || {}).equipo === m.myTeam) teamA += v; else teamB += v; });
        const diff = rivI != null && p[meI] && p[rivI] ? itemsGold(p[meI].it) - itemsGold(p[rivI].it) : teamA - teamB;
        series.push({ g: s.g, diff, a: teamA, b: teamB });
      }
    }
    label = (rivI != null ? `con ${DD.champName(m.rival.campeonId)}` : 'entre equipos');
    return { series, exact, label, vsRival: rivI != null };
  }
  function goldDiffAt(m, g) {
    let v = 0;
    for (const s of m.gold.series) { if (s.g <= g + 0.01) v = s.diff; else break; }
    return v;
  }

  // ---- Fases ----
  function buildPhases(m) {
    const defs = [['Fase de líneas', 0, LANE_END], ['Medio juego', LANE_END, MID_END], ['Final', MID_END, Infinity]];
    const out = [];
    for (const [name, a, b0] of defs) {
      const b = Math.min(b0, m.dur);
      if (b - a < 30) continue;
      const s0 = a === 0 ? null : snapAt(m, a), s1 = snapAt(m, b);
      const p0 = s0 && s0.p ? s0.p[m.me.i] : null, p1 = s1 && s1.p ? s1.p[m.me.i] : null;
      if (!p1) continue;
      const k = p1.k - (p0 ? p0.k : 0), dd = p1.d - (p0 ? p0.d : 0), as = p1.a - (p0 ? p0.a : 0);
      const cs = p1.cs - (p0 ? p0.cs : 0);
      let csDiff = null;
      if (m.rival) {
        const r0 = s0 && s0.p ? s0.p[m.rival.i] : null, r1 = s1.p[m.rival.i];
        if (r1) csDiff = (p1.cs - r1.cs) - (p0 && r0 ? p0.cs - r0.cs : 0);
      }
      out.push({ name, a, b, csMin: cs / Math.max(1, (b - a) / 60), k, d: dd, as, goldDiff: goldDiffAt(m, b), csDiff });
    }
    return out;
  }

  // Posiciones (del cliente, una por minuto) interpoladas al segundo g.
  function positionsAt(m, g) {
    if (!m.hasPositions) return [];
    let i = 0;
    while (i < m.frames.length - 2 && m.frames[i + 1].g <= g) i++;
    const f0 = m.frames[i], f1 = m.frames[Math.min(i + 1, m.frames.length - 1)];
    const t = f1.g > f0.g ? Math.min(1, Math.max(0, (g - f0.g) / (f1.g - f0.g))) : 0;
    const out = [];
    for (const pid in f0.pf) {
      const idx = m.byPid[pid]; if (idx == null) continue;
      const a = f0.pf[pid].position, b = (f1.pf[pid] || {}).position || a;
      if (!a) continue;
      const x = a.x + (b.x - a.x) * t, y = a.y + (b.y - a.y) * t;
      out.push({ idx, left: (x - MAP.minX) / (MAP.maxX - MAP.minX) * 100, top: 100 - (y - MAP.minY) / (MAP.maxY - MAP.minY) * 100 });
    }
    return out;
  }

  return { load, snapAt, positionsAt, itemsGold, invalidate: (c) => cache.delete(c) };
})();

// ---- Piezas de interfaz compartidas por "Ver partida" y "Estadísticas" ----
function matchHeader(m) {
  const last = Game.snapAt(m, m.dur);
  const p = last && last.p ? last.p[m.me.i] : null;
  const pos = { TOP: 'Línea superior', JUNGLE: 'Jungla', MIDDLE: 'Línea central', BOTTOM: 'Tirador', UTILITY: 'Apoyo' }[m.me.posicion] || '';
  const res = m.result === 'Victoria' ? '<span class="pill win">Victoria</span>' : m.result === 'Derrota' ? '<span class="pill loss">Derrota</span>' : '';
  const date = m.d.creado ? new Date(m.d.creado).toLocaleString('es-ES', { dateStyle: 'medium', timeStyle: 'short' }) : '';
  return `<section class="panel match-head">
    <div class="vs">${champIcon(m.me.campeonId, 'lg round blue')}${m.rival ? '<span class="dim">vs</span>' + champIcon(m.rival.campeonId, 'lg round red') : ''}</div>
    <div class="who"><h1>${esc(DD.champName(m.me.campeonId))}${m.rival ? ' vs ' + esc(DD.champName(m.rival.campeonId)) : ''}</h1>
      <span class="dim">${esc([pos, modo(m.mode), clock(m.dur), date].filter(Boolean).join(' · '))}</span></div>
    ${res}
    ${p ? `<div class="kpis">
      <div class="kpi"><span class="k">K / D / A</span><span class="v">${p.k} / ${p.d} / ${p.a}</span></div>
      <div class="kpi"><span class="k">Súbditos</span><span class="v">${p.cs}</span></div>
      <div class="kpi"><span class="k">Súbditos/min</span><span class="v">${num(p.cs / Math.max(1, m.dur / 60), 1)}</span></div>
      <div class="kpi"><span class="k">Nivel</span><span class="v">${p.lvl}</span></div></div>` : ''}
  </section>`;
}

function goldChart(m, cls = '') {
  const S = m.gold.series;
  if (S.length < 2) return '<p class="dim">No hay datos de oro de esta partida.</p>';
  const W = 1000, H = 200, X0 = 20, X1 = 980, Y0 = 16, Y1 = 184, mid = (Y0 + Y1) / 2;
  const max = Math.max(500, ...S.map(s => Math.abs(s.diff)));
  const top = Math.ceil(max / 500) * 500;
  const x = g => X0 + (g / Math.max(1, m.dur)) * (X1 - X0);
  const y = v => mid - v / top * (mid - Y0);
  const pts = S.map(s => `${x(s.g).toFixed(1)},${y(s.diff).toFixed(1)}`).join(' ');
  const bands = [[0, 840, 'Fase de líneas'], [840, 1500, 'Medio juego'], [1500, m.dur, 'Final']]
    .filter(b => b[0] < m.dur).map((b, i) => `<rect x="${x(b[0])}" y="${Y0}" width="${Math.max(0, x(Math.min(b[1], m.dur)) - x(b[0]))}" height="${Y1 - Y0}" fill="${i % 2 ? '#151B23' : '#18202A'}"/>
      <text x="${x(b[0]) + 8}" y="${Y0 + 16}" fill="#9AA7B4" font-size="13">${b[2]}</text>`).join('');
  const lastV = S[S.length - 1].diff;
  return `<svg class="${cls}" viewBox="0 0 ${W} ${H}" style="width:100%;height:auto" role="img" aria-label="Diferencia de oro: termina en ${lastV >= 0 ? '+' : ''}${num(lastV)}">
    ${bands}
    <line x1="${X0}" y1="${mid}" x2="${X1}" y2="${mid}" stroke="#3A4654" stroke-dasharray="4 4"/>
    <polyline fill="none" stroke="#38D1BF" stroke-width="2.5" stroke-linejoin="round" points="${pts}"/>
    <line class="gold-head" x1="${X0}" y1="${Y0}" x2="${X0}" y2="${Y1}" stroke="#E6EDF3" stroke-width="1.5"/>
    <text x="${X1 - 4}" y="${Y0 + 16}" fill="#9AA7B4" font-size="12" text-anchor="end">+${num(top)}</text>
    <text x="${X1 - 4}" y="${Y1 - 4}" fill="#9AA7B4" font-size="12" text-anchor="end">−${num(top)}</text>
  </svg>`;
}

// ======================================================================
//  Vista "Ver partida": vídeo + eventos + mapa + notas
// ======================================================================
app.views.partida = (() => {
  let m = null, root = null, video = null, timer = null, keyHandler = null, unsub = null;
  let tab = 'eventos', evFilter = store.get('evFiltro', 'mias'), clipIn = null, clipEnd = null, drawing = null, curEvent = -1;
  const SPEEDS = [0.25, 0.5, 1, 2, 5];

  const gNow = () => video && m.video ? Math.max(0, m.sync.v2g(video.currentTime)) : 0;
  function seekG(g, play) {
    if (!video || !m.video) return;
    const v = Math.max(0, m.sync.g2v(g));
    video.currentTime = isFinite(video.duration) ? Math.min(v, Math.max(0, video.duration - 0.1)) : v;
    hideOverlay();
    if (play) video.play().catch(() => { });
    update();
  }

  async function saveNotes() {
    try { await host.call('guardarNotas', { carpeta: m.carpeta, notas: m.notas }); }
    catch (e) { toast('No se pudo guardar la nota: ' + e.message); }
  }

  function renderEvents() {
    const list = $('#ev-list', root);
    const evs = m.events.filter(e => evFilter === 'todos' || e.mine);
    list.innerHTML = evs.length ? evs.map(e => `<button class="ev" data-ev="${e.id}">
        <span class="t">${clock(e.g)}</span>
        <span class="b"><span class="l"><span class="chip" style="background:${e.color}22;color:${e.color}">${esc(e.kindLabel)}</span><span>${esc(e.label)}</span></span>
        ${e.place ? `<span class="p">${esc(e.place)}</span>` : ''}</span></button>`).join('')
      : '<p class="dim" style="padding:8px">No hay eventos.</p>';
    root.querySelectorAll('[data-evf]').forEach(b => b.classList.toggle('on', b.dataset.evf === evFilter));
    curEvent = -1;
  }

  function renderNotes(editing) {
    const box = $('#notes', root);
    const sorted = m.notas.slice().sort((a, b) => a.ini - b.ini);
    box.innerHTML = (editing ? `<div class="note-editor">
        <span class="mono" style="color:var(--accent)">${clock(editing.ini)}${editing.fin != null ? ' – ' + clock(editing.fin) : ''}</span>
        ${editing.dibujo ? `<img src="${editing.dibujo}" alt="Dibujo" style="max-width:100%;border-radius:6px">` : ''}
        <label class="dimmer" for="note-text">Texto de la nota</label>
        <textarea id="note-text" placeholder="¿Qué pasó aquí? ¿Qué harías distinto?">${esc(editing.texto || '')}</textarea>
        <div style="display:flex;gap:8px"><button class="btn primary" id="note-save">Guardar nota</button><button class="btn" id="note-cancel">Cancelar</button></div>
      </div>` : `<div style="padding:8px 10px"><button class="btn" id="note-new" style="width:100%">+ Nota en ${clock(gNow())}</button></div>`) +
      (sorted.length ? sorted.map(n => `<div style="padding:0 6px 6px"><button class="note" data-note="${esc(n.id)}">
          <span class="meta"><span>${clock(n.ini)}${n.fin != null ? ' – ' + clock(n.fin) + ' · clip' : ''}${n.dibujo ? ' · dibujo' : ''}</span><span class="dimmer" data-delnote="${esc(n.id)}" role="button" tabindex="0">Borrar</span></span>
          ${n.texto ? `<span>${esc(n.texto)}</span>` : ''}
          ${n.dibujo ? `<img src="${n.dibujo}" alt="Dibujo de la nota">` : ''}
        </button></div>`).join('') : (editing ? '' : '<p class="dim" style="padding:4px 12px">Todavía no hay notas. Pausa en un momento importante y añade una, o marca un clip.</p>'));
    if (editing) {
      const ta = $('#note-text', root); ta.focus();
      $('#note-save', root).onclick = async () => {
        editing.texto = ta.value.trim();
        if (!m.notas.includes(editing)) m.notas.push(editing);
        await saveNotes(); renderNotes(); renderScrub();
      };
      $('#note-cancel', root).onclick = () => renderNotes();
    } else {
      $('#note-new', root).onclick = () => { if (video) video.pause(); renderNotes({ id: 'n' + Date.now(), ini: Math.round(gNow()), texto: '' }); };
    }
  }

  function openTab(t) {
    tab = t;
    root.querySelectorAll('[data-tab]').forEach(b => { b.classList.toggle('on', b.dataset.tab === t); b.setAttribute('aria-selected', b.dataset.tab === t); });
    $('#tab-eventos', root).classList.toggle('hidden', t !== 'eventos');
    $('#tab-notas', root).classList.toggle('hidden', t !== 'notas');
  }

  function renderScrub() {
    const marks = m.events.filter(e => e.mine && e.kind !== 'otro' && e.kind !== 'fase')
      .map(e => `<span class="mark" style="left:${(e.g / m.dur * 100).toFixed(2)}%;background:${e.color}" title="${clock(e.g)} ${esc(e.label)}"></span>`).join('');
    const clips = m.notas.filter(n => n.fin != null).map(n => `<span class="clip" style="left:${(n.ini / m.dur * 100).toFixed(2)}%;width:${((n.fin - n.ini) / m.dur * 100).toFixed(2)}%"></span>`).join('');
    $('#scrub-marks', root).innerHTML = clips + marks;
  }

  function renderMap(g) {
    const box = $('#map-champs', root);
    if (!box) return;
    const pos = Game.positionsAt(m, g);
    const snap = Game.snapAt(m, g);
    box.innerHTML = pos.map(p => {
      const pl = m.players[p.idx];
      const dead = snap && snap.p && snap.p[p.idx] && snap.p[p.idx].m;
      const color = pl.equipo === m.myTeam ? 'var(--blue)' : 'var(--red)';
      return `<span class="champ ${pl.yo ? 'me' : ''} ${dead ? 'dead' : ''}" style="left:${p.left.toFixed(2)}%;top:${p.top.toFixed(2)}%;border-color:${color}" title="${esc(DD.champName(pl.campeonId))}">
        <img src="${esc(DD.champImg(pl.campeonId))}" alt="${esc(DD.champName(pl.campeonId))}" onerror="this.replaceWith(document.createTextNode('${esc(String(pl.campeonId).slice(0, 2))}'))"></span>`;
    }).join('');
    $('#map-time', root).textContent = clock(g);
  }

  function update() {
    if (!root || !m) return;
    const g = gNow();
    const pct = Math.min(100, g / Math.max(1, m.dur) * 100);
    $('#scrub-fill', root).style.width = pct + '%';
    $('#scrub-head', root).style.left = pct + '%';
    $('#clock', root).textContent = clock(g);
    const head = root.querySelector('.gold-head');
    if (head) { const x = 20 + (g / Math.max(1, m.dur)) * 960; head.setAttribute('x1', x); head.setAttribute('x2', x); }
    // Evento actual (el último que ya ha pasado) resaltado en la lista.
    let cur = -1;
    for (const e of m.events) { if (e.g <= g + 0.5) cur = e.id; else break; }
    if (cur !== curEvent) {
      curEvent = cur;
      root.querySelectorAll('.ev.cur').forEach(x => x.classList.remove('cur'));
      const el = root.querySelector(`[data-ev="${cur}"]`);
      if (el) el.classList.add('cur');
      const e = m.events.find(x => x.id === cur);
      $('#badge', root).textContent = e ? `${clock(e.g)} · ${e.label}` : '';
      $('#badge', root).classList.toggle('hidden', !e);
    }
    renderMap(g);
    if (clipEnd != null && g >= clipEnd) { video.pause(); clipEnd = null; }
    if (!$('#note-new', root)) return;
    $('#note-new', root).textContent = `+ Nota en ${clock(g)}`;
  }

  // Sin vídeo: si es una partida de LoL con replay, se ofrece convertirla.
  function noVideo() {
    const id = m.d.idPartida;
    if (!id) return `<div class="noplay"><h2>Esta partida no tiene vídeo</h2><p>${esc(m.d.errorVideo || 'No se grabó el vídeo, pero sí los datos de la partida.')}</p></div>`;
    const busy = conv.active(id);
    return `<div class="noplay" id="noplay"><h2>${busy ? 'Convirtiendo el replay en vídeo' : 'Esta partida todavía no tiene vídeo'}</h2>
      <p>${busy ? 'LoL abrirá el replay y el programa lo grabará siguiendo a tu campeón. Puedes seguir mirando los datos mientras tanto.' :
        esc(m.d.errorVideo || 'Ya tienes sus datos. Si LoL aún guarda el replay, puedes convertirlo en vídeo y verlo aquí con todo sincronizado.')}</p>
      ${busy ? conv.html(id) : `<button class="btn primary" id="btn-convert">Convertir a vídeo</button>${conv.html(id)}`}</div>`;
  }

  // ---- Dibujo sobre el vídeo ----
  function hideOverlay() { const o = $('#overlay', root); if (o) o.classList.add('hidden'); }
  function startDrawing() {
    if (!video) return;
    video.pause();
    const c = $('#canvas', root);
    c.classList.remove('hidden');
    const r = c.getBoundingClientRect();
    c.width = Math.round(r.width * devicePixelRatio); c.height = Math.round(r.height * devicePixelRatio);
    const ctx = c.getContext('2d');
    ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.lineWidth = 6 * devicePixelRatio; ctx.strokeStyle = '#38D1BF';
    drawing = { ctx, down: false };
    c.classList.remove('hidden'); c.classList.add('drawing');
    $('#drawbar', root).classList.remove('hidden');
    $('#btn-draw', root).classList.add('on');
    const pt = (ev) => { const b = c.getBoundingClientRect(); return [(ev.clientX - b.left) * devicePixelRatio, (ev.clientY - b.top) * devicePixelRatio]; };
    c.onpointerdown = (ev) => { drawing.down = true; c.setPointerCapture(ev.pointerId); const [x, y] = pt(ev); ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + 0.1, y); ctx.stroke(); };
    c.onpointermove = (ev) => { if (!drawing.down) return; const [x, y] = pt(ev); ctx.lineTo(x, y); ctx.stroke(); };
    c.onpointerup = () => { drawing.down = false; };
  }
  function stopDrawing() {
    const c = $('#canvas', root);
    c.getContext('2d').clearRect(0, 0, c.width, c.height);
    c.classList.add('hidden'); c.classList.remove('drawing');
    $('#drawbar', root).classList.add('hidden');
    $('#btn-draw', root).classList.remove('on');
    drawing = null;
  }

  return {
    async enter(r, carpeta) {
      root = r;
      if (!carpeta) { root.innerHTML = '<div class="panel empty"><h2>Elige una partida</h2><p>Ve a la <a href="#/biblioteca">biblioteca</a> y abre una.</p></div>'; return; }
      root.innerHTML = '<p class="dim">Cargando la partida…</p>';
      m = await Game.load(carpeta);
      const speed = store.get('velocidad', 1);
      root.innerHTML = `${matchHeader(m)}
      <div class="row">
        <div class="col-main">
          <section class="panel player">
            <div class="stage" id="stage">
              ${m.video ? `<video id="video" src="${esc(m.video)}" preload="auto"></video>` : noVideo()}
              <img id="overlay" class="overlay-img hidden" alt="">
              <canvas id="canvas" class="hidden" aria-label="Zona de dibujo"></canvas>
              <span id="badge" class="badge hidden"></span>
              <div id="drawbar" class="drawbar hidden">
                <button class="btn icon" data-color="#38D1BF" title="Turquesa" aria-label="Color turquesa"><span class="dot" style="background:#38D1BF"></span></button>
                <button class="btn icon" data-color="#FFFFFF" title="Blanco" aria-label="Color blanco"><span class="dot" style="background:#fff"></span></button>
                <button class="btn icon" data-color="#FF5A5A" title="Rojo" aria-label="Color rojo"><span class="dot" style="background:#FF5A5A"></span></button>
                <button class="btn" id="draw-clear">Borrar</button><button class="btn primary" id="draw-save">Guardar</button><button class="btn" id="draw-cancel">Cancelar</button>
              </div>
            </div>
            <div class="controls">
              <div class="scrub" id="scrub" aria-label="Línea de tiempo" role="slider" tabindex="0" aria-valuemin="0" aria-valuemax="${Math.round(m.dur)}">
                <span class="track"></span><span class="fill" id="scrub-fill"></span><span id="scrub-marks"></span><span class="head" id="scrub-head"></span>
              </div>
              <div class="ctrl-row">
                <div class="group">
                  <button class="btn icon" id="btn-play" aria-label="Reproducir">▶</button>
                  <span class="clock"><span id="clock">00:00</span> <span class="dimmer">/ ${clock(m.dur)}</span></span>
                  <button class="btn icon" id="btn-mute" aria-label="Silenciar">🔊</button>
                  <input class="vol" id="vol" type="range" min="0" max="1" step="0.05" value="${store.get('volumen', 0.8)}" aria-label="Volumen">
                </div>
                <div class="seg" role="group" aria-label="Velocidad">${SPEEDS.map(s => `<button data-speed="${s}" class="${s === speed ? 'on' : ''}">${String(s).replace('.', ',')}×</button>`).join('')}</div>
                <div class="group">
                  <button class="btn" id="btn-clip" title="Marca el inicio y luego el final de un clip">Clip</button>
                  <button class="btn" id="btn-draw" title="Pausa y dibuja sobre el vídeo">Dibujar</button>
                  <button class="btn" id="btn-save" title="Guardar una copia del vídeo (MP4) donde quieras">Guardar vídeo</button>
                  ${m.d.idPartida ? '<button class="btn" id="btn-rofl" title="Guardar una copia del replay de LoL (.rofl)">Guardar replay</button>' : ''}
                  <button class="btn icon" id="btn-full" aria-label="Pantalla completa" title="Pantalla completa">⛶</button>
                </div>
              </div>
            </div>
          </section>
          <section class="panel pad">
            <div class="section-head"><h2>Diferencia de oro ${esc(m.gold.label)}</h2><span class="dim">${m.gold.exact ? 'Oro total' : 'Valor de los objetos'} · por encima de la línea vas por delante</span></div>
            ${goldChart(m)}
          </section>
          <section class="panel pad">
            <div class="section-head"><h2>Tus fases</h2><span class="dim">Haz clic para ir al final de cada fase</span></div>
            <div class="tbl-wrap"><table class="t">
              <thead><tr><th scope="col">Fase</th><th scope="col">Tiempo</th><th scope="col" class="r">Súbd./min</th><th scope="col" class="r">K / D / A</th><th scope="col" class="r">Dif. oro</th>${m.rival ? '<th scope="col" class="r">Dif. súbd.</th>' : ''}</tr></thead>
              <tbody>${m.phases.map(p => `<tr data-g="${p.b}" style="cursor:pointer"><th scope="row">${p.name}</th><td class="mono">${clock(p.a)}–${clock(p.b)}</td><td class="r">${num(p.csMin, 1)}</td><td class="r">${p.k} / ${p.d} / ${p.as}</td>
                <td class="r ${p.goldDiff >= 0 ? 'pos' : 'neg'}">${p.goldDiff >= 0 ? '+' : '−'}${num(Math.abs(p.goldDiff))}</td>${m.rival ? `<td class="r ${p.csDiff >= 0 ? 'pos' : 'neg'}">${p.csDiff == null ? '—' : (p.csDiff >= 0 ? '+' : '−') + Math.abs(p.csDiff)}</td>` : ''}</tr>`).join('')}</tbody>
            </table></div>
          </section>
        </div>
        <aside class="col-side">
          <section class="panel pad">
            <div class="section-head"><h2>Mapa</h2><span class="dim">Posiciones a las <span class="mono" id="map-time">00:00</span></span></div>
            <div class="minimap"><img class="map" src="${esc(DD.mapImg())}" alt="Mapa de la Grieta del Invocador" onerror="this.remove()"><div id="map-champs"></div>
              ${m.hasPositions ? '' : '<span class="msg">Las posiciones las da el cliente de LoL al acabar la partida; esta vez no llegaron.</span>'}</div>
            <div class="legend"><span><span class="dot" style="background:var(--blue)"></span>Tu equipo</span><span><span class="dot" style="background:var(--red)"></span>Rivales</span><span>Posición aproximada (el juego la da una vez por minuto)</span></div>
          </section>
          <section class="panel">
            <div class="tablist" role="tablist" aria-label="Panel">
              <button role="tab" data-tab="eventos">Eventos</button><button role="tab" data-tab="notas">Notas</button>
            </div>
            <div id="tab-eventos">
              <div class="filters" role="group" aria-label="Qué eventos"><button data-evf="mias">Míos y objetivos</button><button data-evf="todos">Todos</button></div>
              <div class="list" id="ev-list"></div>
            </div>
            <div id="tab-notas" class="hidden"><div class="list" id="notes"></div></div>
          </section>
        </aside>
      </div>`;

      video = $('#video', root);
      renderEvents(); renderNotes(); renderScrub(); openTab(tab);

      const wireNoVideo = () => {
        const b = $('#btn-convert', root);
        if (b) b.onclick = async () => { b.disabled = true; await conv.convert(m.d.idPartida, m.me.campeonId); };
      };
      wireNoVideo();
      $('#stage', root).addEventListener('click', (e) => { const c = e.target.closest('[data-cancel]'); if (c) conv.cancel(c.dataset.cancel); });
      unsub = conv.on((c) => {
        if (!root || !m || c.id !== Number(m.d.idPartida)) return;
        if (c.estado === 'lista') { app.route(); return; }   // ya hay vídeo: se recarga la vista
        const box = $('#noplay', root);
        if (box) { box.outerHTML = noVideo(); wireNoVideo(); }
      });
      const saveBtn = $('#btn-save', root), roflBtn = $('#btn-rofl', root);
      const name = `${DD.champName(m.me.campeonId)}${m.rival ? ' vs ' + DD.champName(m.rival.campeonId) : ''}${m.d.creado ? ' ' + String(m.d.creado).slice(0, 10) : ''}`;
      if (saveBtn) { saveBtn.disabled = !m.video; saveBtn.onclick = () => exportFile(m.carpeta, 'partida.mp4', name); }
      if (roflBtn) roflBtn.onclick = () => exportFile(m.carpeta, 'partida.rofl', name);

      root.querySelectorAll('[data-tab]').forEach(b => b.onclick = () => openTab(b.dataset.tab));
      root.querySelectorAll('[data-evf]').forEach(b => b.onclick = () => { evFilter = b.dataset.evf; store.set('evFiltro', evFilter); renderEvents(); update(); });
      $('#ev-list', root).onclick = (e) => { const b = e.target.closest('[data-ev]'); if (b) { const ev = m.events[+b.dataset.ev]; seekG(Math.max(0, ev.g - 5), true); } };
      root.querySelectorAll('tr[data-g]').forEach(tr => tr.onclick = () => seekG(+tr.dataset.g, false));
      $('#notes', root).onclick = async (e) => {
        const del = e.target.closest('[data-delnote]');
        if (del) {
          e.stopPropagation();
          if (!confirm('¿Borrar esta nota?')) return;
          m.notas = m.notas.filter(n => n.id !== del.dataset.delnote);
          await saveNotes(); renderNotes(); renderScrub(); return;
        }
        const b = e.target.closest('[data-note]');
        if (!b) return;
        const n = m.notas.find(x => x.id === b.dataset.note);
        if (!n) return;
        if (n.fin != null) { seekG(n.ini, true); clipEnd = n.fin; }
        else {
          seekG(n.ini, false); video && video.pause();
          if (n.dibujo) { const o = $('#overlay', root); o.src = n.dibujo; o.classList.remove('hidden'); }
        }
      };

      if (!video) return;
      video.playbackRate = speed * m.rate;
      video.volume = store.get('volumen', 0.8);
      const playBtn = $('#btn-play', root);
      const sync = () => { playBtn.textContent = video.paused ? '▶' : '❚❚'; playBtn.setAttribute('aria-label', video.paused ? 'Reproducir' : 'Pausar'); };
      video.addEventListener('play', () => { hideOverlay(); sync(); });
      video.addEventListener('pause', sync);
      video.addEventListener('timeupdate', update);
      video.addEventListener('seeked', update);
      video.addEventListener('loadedmetadata', () => {
        const last = store.get('pos:' + m.carpeta, null);
        if (last != null && last > 5) video.currentTime = last;
        update();
      });
      video.addEventListener('error', () => {
        $('#stage', root).insertAdjacentHTML('beforeend', '<div class="noplay" style="background:#000"><h2>No se puede reproducir el vídeo</h2><p>Puede que el archivo esté incompleto o lo hayas movido de carpeta.</p></div>');
      });
      playBtn.onclick = () => video.paused ? video.play().catch(() => { }) : video.pause();
      $('#stage', root).onclick = (e) => { if (!drawing && e.target === video) playBtn.click(); };
      $('#vol', root).oninput = (e) => { video.volume = +e.target.value; video.muted = false; store.set('volumen', video.volume); };
      $('#btn-mute', root).onclick = () => { video.muted = !video.muted; $('#btn-mute', root).textContent = video.muted ? '🔇' : '🔊'; };
      root.querySelectorAll('[data-speed]').forEach(b => b.onclick = () => {
        video.playbackRate = +b.dataset.speed * m.rate; store.set('velocidad', +b.dataset.speed);
        root.querySelectorAll('[data-speed]').forEach(x => x.classList.toggle('on', x === b));
      });
      $('#btn-full', root).onclick = () => { const s = $('#stage', root); document.fullscreenElement ? document.exitFullscreen() : s.requestFullscreen().catch(() => { }); };

      // Barra de tiempo: clic o arrastrar.
      const scrub = $('#scrub', root);
      const toG = (ev) => { const b = scrub.getBoundingClientRect(); return Math.min(1, Math.max(0, (ev.clientX - b.left) / b.width)) * m.dur; };
      let dragging = false;
      scrub.onpointerdown = (ev) => { dragging = true; scrub.setPointerCapture(ev.pointerId); seekG(toG(ev)); };
      scrub.onpointermove = (ev) => { if (dragging) seekG(toG(ev)); };
      scrub.onpointerup = () => { dragging = false; };
      scrub.onkeydown = (ev) => {
        if (ev.key === 'ArrowLeft') { seekG(gNow() - 5); ev.preventDefault(); }
        if (ev.key === 'ArrowRight') { seekG(gNow() + 5); ev.preventDefault(); }
      };

      $('#btn-clip', root).onclick = () => {
        const b = $('#btn-clip', root);
        if (clipIn == null) { clipIn = Math.round(gNow()); b.textContent = `Fin del clip (desde ${clock(clipIn)})`; b.classList.add('on'); }
        else {
          const end = Math.round(gNow());
          const ini = Math.min(clipIn, end), fin = Math.max(clipIn, end);
          clipIn = null; b.textContent = 'Clip'; b.classList.remove('on');
          if (fin - ini < 1) return;
          video.pause(); openTab('notas'); renderNotes({ id: 'n' + Date.now(), ini, fin, texto: '' });
        }
      };
      $('#btn-draw', root).onclick = () => drawing ? stopDrawing() : startDrawing();
      root.querySelectorAll('[data-color]').forEach(b => b.onclick = () => { if (drawing) drawing.ctx.strokeStyle = b.dataset.color; });
      $('#draw-clear', root).onclick = () => { const c = $('#canvas', root); c.getContext('2d').clearRect(0, 0, c.width, c.height); };
      $('#draw-cancel', root).onclick = stopDrawing;
      $('#draw-save', root).onclick = () => {
        const url = $('#canvas', root).toDataURL('image/png');
        stopDrawing(); openTab('notas');
        renderNotes({ id: 'n' + Date.now(), ini: Math.round(gNow()), texto: '', dibujo: url });
      };

      keyHandler = (ev) => {
        if (/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement && document.activeElement.tagName)) return;
        if (ev.code === 'Space') { ev.preventDefault(); playBtn.click(); }
        else if (ev.key === 'ArrowLeft' && document.activeElement !== scrub) seekG(gNow() - 5);
        else if (ev.key === 'ArrowRight' && document.activeElement !== scrub) seekG(gNow() + 5);
      };
      document.addEventListener('keydown', keyHandler);
      timer = setInterval(() => { if (video && !video.paused) store.set('pos:' + m.carpeta, video.currentTime); }, 5000);
      update();
    },
    leave() {
      if (video) { try { store.set('pos:' + m.carpeta, video.currentTime); video.pause(); video.removeAttribute('src'); video.load(); } catch { } }
      if (keyHandler) document.removeEventListener('keydown', keyHandler);
      if (unsub) unsub();
      clearInterval(timer);
      video = null; root = null; keyHandler = null; drawing = null; clipIn = null; clipEnd = null; unsub = null;
    }
  };
})();

// ======================================================================
//  Vista "Estadísticas"
// ======================================================================
app.views.estadisticas = (() => {
  function playerRow(m, p, last) {
    const s = last && last.p ? last.p[p.i] : null;
    const items = finalItems(m, p);
    const st = p.lcu || {};
    const eog = p.eog || {};
    const dmg = st.totalDamageDealtToChampions ?? eog.TOTAL_DAMAGE_DEALT_TO_CHAMPIONS;
    const gold = st.goldEarned ?? eog.GOLD_EARNED;
    const vision = st.visionScore ?? eog.VISION_SCORE ?? (s ? s.w : null);
    return `<tr class="${p.yo ? 'me' : ''}">
      <th scope="row"><span class="player-cell">${champIcon(p.campeonId)}
        <span style="display:flex;flex-direction:column;gap:2px">${(p.hechizos || []).filter(Boolean).map(h => icon(DD.spellImg(h), DD.spellName(h), 'sm')).join('')}</span>
        ${p.runaClave ? icon(DD.runeImg(p.runaClave), DD.runeName(p.runaClave), 'sm round') : ''}
        <span class="names"><span>${esc(DD.champName(p.campeonId))}${p.yo ? ' · tú' : ''}</span><small>${esc(p.riotId || p.nombre || '')}</small></span></span></th>
      <td class="r">${s ? s.lvl : '—'}</td>
      <td class="r">${s ? `${s.k} / ${s.d} / ${s.a}` : '—'}</td>
      <td class="r">${s ? s.cs : '—'}</td>
      <td><span class="items">${items.map(id => itemIcon(id)).join('')}</span></td>
      <td class="r">${dmg != null ? kfmt(dmg) : '—'}</td>
      <td class="r">${gold != null ? kfmt(gold) : '—'}</td>
      <td class="r">${vision != null ? num(vision) : '—'}</td>
    </tr>`;
  }
  function finalItems(m, p) {
    const fin = m.d.final && Array.isArray(m.d.final.allPlayers) ? m.d.final.allPlayers[p.i] : null;
    if (fin && Array.isArray(fin.items)) {
      const slots = Array(7).fill(0);
      for (const it of fin.items) if (it.slot >= 0 && it.slot < 7) slots[it.slot] = it.itemID;
      return slots;
    }
    const last = Game.snapAt(m, m.dur);
    return last && last.p && last.p[p.i] ? last.p[p.i].it : [];
  }
  function table(m, team, title, color, last) {
    const ps = m.players.filter(p => p.equipo === team);
    return `<h3 style="color:${color};margin:6px 0 8px">${title}</h3>
      <div class="tbl-wrap"><table class="t"><thead><tr><th scope="col" style="width:30%">Campeón</th><th scope="col" class="r">Nivel</th><th scope="col" class="r">K / D / A</th><th scope="col" class="r">Súbditos</th><th scope="col">Objetos</th><th scope="col" class="r">Daño</th><th scope="col" class="r">Oro</th><th scope="col" class="r">Visión</th></tr></thead>
      <tbody>${ps.map(p => playerRow(m, p, last)).join('')}</tbody></table></div>`;
  }

  function skillOrder(m) {
    if (m.skills) return m.skills.slice(0, 18);
    const order = [];
    let prev = [0, 0, 0, 0];
    for (const s of m.snaps) {
      const h = s.yo && s.yo.hab ? s.yo.hab : null;
      if (!h) continue;
      for (let i = 0; i < 4; i++) for (let k = prev[i]; k < h[i]; k++) order.push(i);
      prev = h.slice();
    }
    return order.slice(0, 18);
  }

  function purchases(m) {
    if (m.buys) return m.buys;
    const out = [];
    let prev = [];
    for (const s of m.snaps) {
      const cur = s.p && s.p[m.me.i] ? s.p[m.me.i].it.filter(Boolean) : [];
      const bag = prev.slice();
      for (const id of cur) {
        const i = bag.indexOf(id);
        if (i >= 0) bag.splice(i, 1);
        else if (DD.itemGold(id) >= 900) out.push({ id, g: s.g });
      }
      prev = cur;
    }
    return out;
  }

  return {
    async enter(root, carpeta) {
      if (!carpeta) { root.innerHTML = '<div class="panel empty"><h2>Elige una partida</h2><p>Ve a la <a href="#/biblioteca">biblioteca</a> y abre una.</p></div>'; return; }
      root.innerHTML = '<p class="dim">Cargando…</p>';
      const m = await Game.load(carpeta);
      const last = Game.snapAt(m, m.dur);
      const me = last && last.p ? last.p[m.me.i] : null;
      const teamKills = last && last.p ? last.p.reduce((t, x, i) => t + ((m.players[i] || {}).equipo === m.myTeam ? x.k : 0), 0) : 0;
      const st = m.me.lcu || {}, eog = m.me.eog || {};
      const dmg = st.totalDamageDealtToChampions ?? eog.TOTAL_DAMAGE_DEALT_TO_CHAMPIONS;
      const gold = st.goldEarned ?? eog.GOLD_EARNED;
      const vision = st.visionScore ?? eog.VISION_SCORE ?? (me ? me.w : null);
      const mins = Math.max(1, m.dur / 60);
      const dmgAll = m.players.map(p => ({ p, v: (p.lcu || {}).totalDamageDealtToChampions ?? (p.eog || {}).TOTAL_DAMAGE_DEALT_TO_CHAMPIONS })).filter(x => x.v != null);
      const maxDmg = Math.max(1, ...dmgAll.map(x => x.v));
      const order = skillOrder(m);
      const abil = await DD.abilities(m.me.campeonId);
      const buys = purchases(m);
      const exactGold = m.gold.exact && m.gold.series.length > 1;

      root.innerHTML = `${matchHeader(m)}
        <div class="stat-cards">
          <div class="panel stat"><span class="k">Daño a campeones</span><span class="v">${dmg != null ? num(dmg) : '—'}</span><span class="s">${dmg != null ? num(dmg / mins) + ' por minuto' : 'Llega del cliente al acabar'}</span></div>
          <div class="panel stat"><span class="k">Oro</span><span class="v">${gold != null ? num(gold) : '—'}</span><span class="s">${gold != null ? num(gold / mins) + ' por minuto' : 'Llega del cliente al acabar'}</span></div>
          <div class="panel stat"><span class="k">Participación en asesinatos</span><span class="v">${me && teamKills ? num((me.k + me.a) / teamKills * 100) + ' %' : '—'}</span><span class="s">${me ? `${me.k + me.a} de ${teamKills}` : ''}</span></div>
          <div class="panel stat"><span class="k">Visión</span><span class="v">${vision != null ? num(vision, 0) : '—'}</span><span class="s">${vision != null ? num(vision / mins, 1) + ' por minuto' : ''}</span></div>
          <div class="panel stat"><span class="k">Súbditos</span><span class="v">${me ? me.cs : '—'}</span><span class="s">${me ? num(me.cs / mins, 1) + ' por minuto' : ''}</span></div>
        </div>
        <div class="row">
          <div class="col-main">
            ${exactGold ? `<section class="panel pad"><div class="section-head"><h2>Oro de cada equipo</h2><span class="dim">Tu equipo ${kfmt(m.gold.series[m.gold.series.length - 1].a)} · Rivales ${kfmt(m.gold.series[m.gold.series.length - 1].b)}</span></div>${teamGoldChart(m)}</section>` : ''}
            <section class="panel pad">
              <h2 style="margin-bottom:6px">Marcador</h2>
              ${table(m, m.myTeam, 'Tu equipo' + (m.result ? ' · ' + m.result : ''), 'var(--blue)', last)}
              ${table(m, m.myTeam === 'ORDER' ? 'CHAOS' : 'ORDER', 'Rivales', 'var(--red)', last)}
            </section>
          </div>
          <aside class="col-side">
            ${dmgAll.length ? `<section class="panel pad"><h2 style="margin-bottom:12px">Daño a campeones</h2><div class="bars">${dmgAll.sort((a, b) => b.v - a.v).map(x => `
              <div class="bar"><span class="n">${esc(DD.champName(x.p.campeonId))}${x.p.yo ? ' (tú)' : ''}</span><span class="track"><span style="width:${(x.v / maxDmg * 100).toFixed(1)}%;background:${x.p.equipo === m.myTeam ? 'var(--blue)' : 'var(--red)'}"></span></span><span class="v">${kfmt(x.v)}</span></div>`).join('')}</div></section>` : ''}
            <section class="panel pad"><h2 style="margin-bottom:12px">Orden de habilidades</h2>
              ${order.length ? `<div class="skills">${order.map((k, i) => `<span class="skill">${i + 1}${abil && abil[k] ? `<img class="ico" src="${esc(abil[k].img)}" alt="${'QWER'[k]}: ${esc(abil[k].name)}" title="${'QWER'[k]}: ${esc(abil[k].name)}" style="box-shadow:0 0 0 2px ${['#38D1BF', '#5B9BFF', '#E9B949', '#E6EDF3'][k]}">` : `<b class="k-${'qwer'[k]}">${'QWER'[k]}</b>`}</span>`).join('')}</div>` : '<p class="dim">Sin datos.</p>'}
            </section>
            <section class="panel pad"><h2 style="margin-bottom:12px">Objetos comprados</h2>
              ${buys.length ? `<div class="buys">${buys.map(b => `<div class="buy">${itemIcon(b.id, '')}<span class="n">${esc(DD.itemName(b.id))}</span><span class="mono dim">${clock(b.g)}</span></div>`).join('')}</div>` : '<p class="dim">Sin datos.</p>'}
            </section>
          </aside>
        </div>`;
    }
  };

  function teamGoldChart(m) {
    const S = m.gold.series;
    const W = 1000, H = 200, X0 = 20, X1 = 980, Y0 = 14, Y1 = 180;
    const top = Math.max(1, ...S.map(s => Math.max(s.a, s.b)));
    const x = g => X0 + g / Math.max(1, m.dur) * (X1 - X0);
    const y = v => Y1 - v / top * (Y1 - Y0);
    const line = (k, c) => `<polyline fill="none" stroke="${c}" stroke-width="2.5" stroke-linejoin="round" points="${S.map(s => `${x(s.g).toFixed(1)},${y(s[k]).toFixed(1)}`).join(' ')}"/>`;
    return `<svg viewBox="0 0 ${W} ${H}" style="width:100%;height:auto" role="img" aria-label="Oro de cada equipo a lo largo de la partida">
      <line x1="${X0}" y1="${Y1}" x2="${X1}" y2="${Y1}" stroke="#2E3946"/>${line('b', '#FF8A4C')}${line('a', '#5B9BFF')}
      <text x="${X0}" y="${H - 4}" fill="#7D8A97" font-size="12">0:00</text><text x="${X1}" y="${H - 4}" fill="#7D8A97" font-size="12" text-anchor="end">${clock(m.dur)}</text></svg>`;
  }
})();
