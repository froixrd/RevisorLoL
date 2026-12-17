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
    const [datos, notas, fin, partida, linea, resumen] = await Promise.all(
      [read('datos.json'), read('notas.json'), read('cliente-fin.json'), read('cliente-partida.json'), read('cliente-linea.json'), read('resumen.json')]);
    if (!datos) throw new Error('No se encontraron los datos de esta partida.');
    await DD.init();
    const m = build(carpeta, datos, Array.isArray(notas) ? notas : [], fin, partida, linea);
    m.summary = Object.assign({ carpeta }, resumen || {});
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
    // Inventario de cada jugador por huecos, como en el juego: objetos en el primer hueco libre (0-5),
    // el abalorio en el 6 y las pociones y guardianes de control acumulados en un solo hueco.
    const bags = players.map(() => Array(7).fill(0));
    const stacks = players.map(() => ({}));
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
          return { k: kda[i].k, d: kda[i].d, a: kda[i].a, cs: (x.minionsKilled || 0) + (x.jungleMinionsKilled || 0), w: 0, lvl: x.level || 0, it: bags[i].slice(), m: false };
        })
      });
    };
    const remove = (i, id) => {
      const b = bags[i];
      const k = b.lastIndexOf(id);
      if (k < 0) return;
      if ((stacks[i][id] || 1) > 1) { stacks[i][id]--; return; }
      delete stacks[i][id]; b[k] = 0;
    };
    const add = (i, id) => {
      const b = bags[i];
      if (DD.isTrinket(id)) { b[6] = id; return; }
      if (DD.itemStacks(id) > 1 && b.includes(id)) { stacks[i][id] = (stacks[i][id] || 1) + 1; return; }
      let k = b.indexOf(0);
      if (k < 0 || k > 5) return;   // inventario lleno
      b[k] = id;
    };
    // En el mismo instante, primero se quitan los componentes (y lo vendido) y luego entra lo comprado:
    // así el objeto nuevo ocupa el hueco que dejan sus componentes, como en el juego.
    const ORDER = { ITEM_UNDO: 0, ITEM_SOLD: 1, ITEM_DESTROYED: 1, ITEM_PURCHASED: 2 };
    const evOrder = (a, b) => ((a.timestamp || 0) - (b.timestamp || 0)) || (((ORDER[a.type] ?? 3) - (ORDER[b.type] ?? 3)));
    for (const f of frames) {
      // Componentes gastados al construir un objeto: aunque el cliente los apunte un instante después,
      // se quitan antes de colocar el objeto nuevo.
      const evs = (f.events || []).map(e => Object.assign({}, e));
      for (const pu of evs) {
        if (pu.type !== 'ITEM_PURCHASED') continue;
        const parts = DD.itemParts(pu.itemId);
        if (!parts.size) continue;
        for (const de of evs)
          if (de.type === 'ITEM_DESTROYED' && de.participantId === pu.participantId && parts.has(de.itemId) &&
              Math.abs((de.timestamp || 0) - (pu.timestamp || 0)) <= 1000) de.timestamp = pu.timestamp;
      }
      for (const e of evs.sort(evOrder)) {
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
            if (i != null) { add(i, e.itemId); if (i === me && DD.itemGold(e.itemId) >= 900) buys.push({ id: e.itemId, g }); }
            break;
          case 'ITEM_SOLD': case 'ITEM_DESTROYED':
            if (i != null) remove(i, e.itemId);
            break;
          case 'ITEM_UNDO':
            if (i != null) {
              if (e.beforeId) { remove(i, e.beforeId); if (i === me) { const k = buys.map(b => b.id).lastIndexOf(e.beforeId); if (k >= 0) buys.splice(k, 1); } }
              if (e.afterId) add(i, e.afterId);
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
    m.fights = buildFights(m);
    m.segments = buildSegments(m);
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
    muerte: ['Muerte', 'var(--enemy)'], asesinato: ['Asesinato', 'var(--ally)'], asistencia: ['Asistencia', 'var(--ally-soft)'],
    objetivo: ['Objetivo', 'var(--gold)'], objetivoRival: ['Objetivo', 'var(--enemy)'], torre: ['Torre', 'var(--ally)'], torreRival: ['Torre', 'var(--enemy)'],
    pelea: ['Pelea', 'var(--accent-hi)'], otro: ['Partida', 'var(--fog)'], fase: ['Fase', 'var(--fog-2)'], fin: ['Final', 'var(--chalk)'], kill: ['Asesinato', 'var(--fog-2)']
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
      let kind = null, label = '', place = '', mine = false, extra = {};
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
          extra = { ck: true, ki: killer ? killer.i : null, vi: victim ? victim.i : null,
            as: (e.Assisters || []).map(a => findPlayer(m, a)).filter(Boolean).map(p => p.i),
            team: victim ? (victim.equipo === m.myTeam ? 'enemy' : 'ally') : (killer && killer.equipo === m.myTeam ? 'ally' : 'enemy') };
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
          place = 'Río inferior'; mine = true;
          extra = { team: ours ? 'ally' : 'enemy', obj: 'dragon', dtype: e.DragonType || '' }; break;
        }
        case 'HeraldKill': case 'BaronKill': case 'HordeKill': case 'AtakhanKill': {
          const ours = forUs(e.KillerName);
          const what = { HeraldKill: 'Heraldo de la Grieta', BaronKill: 'Barón Nashor', HordeKill: 'Larvas del Vacío', AtakhanKill: 'Atakhan' }[n];
          kind = ours ? 'objetivo' : 'objetivoRival'; label = `${what} para ${ours ? 'tu equipo' : 'el rival'}`;
          place = n === 'BaronKill' || n === 'HeraldKill' || n === 'HordeKill' ? 'Río superior' : ''; mine = true;
          extra = { team: ours ? 'ally' : 'enemy', obj: { HeraldKill: 'herald', BaronKill: 'baron', HordeKill: 'grubs', AtakhanKill: 'atakhan' }[n], what }; break;
        }
        case 'TurretKilled': case 'InhibKilled': {
          const struct = e.TurretKilled || e.InhibKilled || '';
          const owner = teamOfStructure(struct);
          const lost = owner === m.myTeam;
          const what = n === 'TurretKilled' ? 'torre' : 'inhibidor';
          kind = lost ? 'torreRival' : 'torre';
          label = lost ? `Cae tu ${what}` : `Derribáis un${what === 'torre' ? 'a' : ''} ${what}`;
          const lane = laneOfStructure(struct);
          place = lane ? 'Línea ' + lane : ''; mine = true;
          extra = { team: lost ? 'enemy' : 'ally', obj: n === 'TurretKilled' ? 'tower' : 'inhib', lane }; break;
        }
        case 'GameEnd': kind = 'fin'; label = e.Result === 'Win' ? 'Victoria' : e.Result === 'Lose' ? 'Derrota' : 'Fin de la partida'; mine = true; break;
        default: continue;
      }
      out.push(Object.assign({ g, kind, label, place, mine, color: KINDS[kind][1], kindLabel: KINDS[kind][0] }, extra));
    }
    // Marcas de fase, con su resumen.
    if (m.dur > LANE_END + 30) out.push({ g: LANE_END, kind: 'fase', label: 'Fin de la fase de líneas', place: '', mine: true, color: KINDS.fase[1], kindLabel: 'Fase' });
    if (m.dur > MID_END + 30) out.push({ g: MID_END, kind: 'fase', label: 'Fin del medio juego', place: '', mine: true, color: KINDS.fase[1], kindLabel: 'Fase' });
    out.sort((a, b) => a.g - b.g);
    out.forEach((e, i) => e.id = i);
    return out;
  }
  const cap = s => s ? s[0].toUpperCase() + s.slice(1) : s;

  // Objetos por huecos: 0-5 y el abalorio en el 6. Las partidas antiguas guardaban solo la lista.
  function slotItems(arr) {
    arr = (arr || []).map(x => +x || 0);
    if (arr.length === 7) {
      // Ya va por huecos; por si acaso, el abalorio siempre al final.
      const t = arr.findIndex((id, k) => k < 6 && id && DD.isTrinket(id));
      if (t >= 0 && !arr[6]) { arr[6] = arr[t]; arr[t] = 0; }
      return arr;
    }
    const out = Array(7).fill(0), rest = [];
    for (const id of arr) { if (!id) continue; if (!out[6] && DD.isTrinket(id)) out[6] = id; else rest.push(id); }
    rest.slice(0, 6).forEach((id, k) => out[k] = id);
    return out;
  }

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


  // ---- Peleas: muertes de campeones seguidas (menos de 15 s entre una y otra) ----
  function buildFights(m) {
    const kills = m.events.filter(e => e.ck);
    const groups = [];
    for (const k of kills) {
      const last = groups[groups.length - 1];
      if (last && k.g - last[last.length - 1].g <= 15) last.push(k); else groups.push([k]);
    }
    const meI = m.me.i;
    const out = [];
    for (const gk of groups) {
      if (gk.length < 2) continue;
      const a = gk[0].g, b = gk[gk.length - 1].g;
      const ally = new Set(), enemy = new Set();
      let won = 0, lost = 0, mk = 0, md = 0, ma = 0;
      for (const k of gk) {
        for (const i of [k.ki, k.vi, ...(k.as || [])]) {
          if (i == null || !m.players[i]) continue;
          (m.players[i].equipo === m.myTeam ? ally : enemy).add(i);
        }
        if (k.team === 'ally') won++; else lost++;
        if (k.ki === meI) mk++;
        if (k.vi === meI) md++;
        if ((k.as || []).includes(meI)) ma++;
      }
      const obj = m.events.find(e => e.obj && e.obj !== 'tower' && e.obj !== 'inhib' && e.g >= a - 10 && e.g <= b + 30);
      const big = gk.length >= 4 || ally.size + enemy.size >= 6;
      const res = won > lost ? 'ganada' : won < lost ? 'perdida' : 'igualada';
      out.push({
        a, b, kills: gk, won, lost, me: { k: mk, d: md, a: ma }, mine: mk + md + ma > 0,
        ally: [...ally], enemy: [...enemy], obj, res,
        label: `${big ? 'Pelea de equipo' : 'Escaramuza'} ${res}`, team: won > lost ? 'ally' : won < lost ? 'enemy' : null
      });
    }
    return out;
  }

  // ---- Fases para la línea de tiempo: oleadas en la fase de líneas y, después, lo que pasa ----
  const waveAt = (n) => 65 + 30 * (n - 1);
  function buildSegments(m) {
    const segs = [];
    const myDeaths = m.events.filter(e => e.ck && e.vi === m.me.i).map(e => e.g);
    const myKills = m.events.filter(e => e.ck && (e.ki === m.me.i || (e.as || []).includes(m.me.i))).map(e => e.g);
    const laneEnd = Math.min(LANE_END, m.dur);
    if (laneEnd > 65) segs.push({ a: 0, b: 65, label: '', kind: 'start' });
    for (let n = 1; waveAt(n) < laneEnd; n++) {
      const a = waveAt(n), b = Math.min(waveAt(n + 1), laneEnd);
      const died = myDeaths.some(g => g >= a && g < b), killed = myKills.some(g => g >= a && g < b);
      segs.push({ a, b, label: 'O' + n, title: `Oleada ${n}`, kind: 'wave', wave: n, died, killed });
    }
    if (m.dur <= LANE_END) return segs;
    // Después de la fase de líneas: un tramo por cada momento importante.
    const moments = [];
    for (const f of m.fights) if (f.b >= LANE_END) moments.push({ g: f.b, prio: f.obj ? 3 : 2, fight: f });
    for (const e of m.events) {
      if (e.g < LANE_END) continue;
      if (e.obj && e.obj !== 'tower' && e.obj !== 'inhib') moments.push({ g: e.g, prio: 3, ev: e });
      else if (e.obj) moments.push({ g: e.g, prio: 1, ev: e });
      else if (e.ck && e.vi === m.me.i) moments.push({ g: e.g, prio: 2, death: e });
    }
    moments.sort((x, y) => x.g - y.g);
    const groups = [];
    for (const mo of moments) {
      const last = groups[groups.length - 1];
      if (last && mo.g - last.end <= 25) { last.items.push(mo); last.end = Math.max(last.end, mo.g); }
      else groups.push({ items: [mo], end: mo.g });
    }
    let start = LANE_END;
    for (const gr of groups) {
      const best = gr.items.slice().sort((x, y) => y.prio - x.prio)[0];
      let label, team = null, kind;
      if (best.ev && best.prio === 3) {
        const short = { dragon: 'Dragón', baron: 'Barón', herald: 'Heraldo', grubs: 'Larvas', atakhan: 'Atakhan' }[best.ev.obj] || 'Objetivo';
        team = best.ev.team; label = `${short} ${team === 'ally' ? 'para ti' : 'rival'}`; kind = 'obj';
      } else if (best.fight) {
        const f = best.fight; team = f.team; label = f.label.replace('Escaramuza', 'Pelea').replace(' de equipo', ''); kind = 'fight';
        if (f.obj) label = `Pelea y ${({ dragon: 'dragón', baron: 'barón', herald: 'heraldo', grubs: 'larvas', atakhan: 'Atakhan' })[f.obj.obj] || 'objetivo'}`;
      } else if (best.death) {
        team = 'enemy'; label = `Mueres${best.death.place ? ' en ' + best.death.place.toLowerCase() : ''}`; kind = 'death';
      } else {
        const towers = gr.items.filter(x => x.ev && (x.ev.obj === 'tower' || x.ev.obj === 'inhib'));
        const ours = towers.filter(x => x.ev.team === 'ally').length, theirs = towers.length - ours;
        team = ours >= theirs ? 'ally' : 'enemy';
        const lane = (towers[0] && towers[0].ev.lane) || '';
        label = ours >= theirs ? `Asedio${lane ? ' ' + lane : ''}` : `Pierdes torre${lane ? ' ' + lane : ''}`; kind = 'siege';
      }
      const end = Math.min(m.dur, gr.end + 4);
      if (end - start < 4) { start = end; continue; }
      segs.push({ a: start, b: end, label, title: label, kind, team, items: gr.items });
      start = end;
    }
    if (m.dur - start > 4) segs.push({ a: start, b: m.dur, label: m.result || '', title: 'Hasta el final', kind: 'end', team: m.result === 'Victoria' ? 'ally' : m.result === 'Derrota' ? 'enemy' : null });
    return segs;
  }

  // Objetivos de cada equipo conseguidos hasta el segundo g.
  function objectivesAt(m, g) {
    const r = { ally: { drakes: [], grubs: 0, herald: 0, baron: 0, towers: 0, inhib: 0, kills: 0 }, enemy: { drakes: [], grubs: 0, herald: 0, baron: 0, towers: 0, inhib: 0, kills: 0 } };
    for (const e of m.events) {
      if (e.g > g + 0.01) break;
      if (e.ck) { r[e.team].kills++; continue; }
      if (!e.obj || !e.team) continue;
      const t = r[e.team];
      if (e.obj === 'dragon') t.drakes.push(e.dtype); else if (e.obj === 'grubs') t.grubs++;
      else if (e.obj === 'herald') t.herald++; else if (e.obj === 'baron') t.baron++;
      else if (e.obj === 'tower') t.towers++; else if (e.obj === 'inhib') t.inhib++;
    }
    return r;
  }

  // Oro de un jugador en el segundo g (exacto con la línea de tiempo del cliente; si no, valor de sus objetos).
  function goldOfAt(m, i, g) {
    if (m.frames.length > 1 && m.byPid) {
      const pid = Object.keys(m.byPid).find(k => m.byPid[k] === i);
      if (pid != null) {
        let k = 0;
        while (k < m.frames.length - 2 && m.frames[k + 1].g <= g) k++;
        const f0 = m.frames[k], f1 = m.frames[Math.min(k + 1, m.frames.length - 1)];
        const a = (f0.pf[pid] || {}).totalGold, b = (f1.pf[pid] || {}).totalGold;
        if (a != null) {
          const t = f1.g > f0.g ? Math.min(1, Math.max(0, (g - f0.g) / (f1.g - f0.g))) : 0;
          return a + ((b != null ? b : a) - a) * t;
        }
      }
    }
    const s = snapAt(m, g);
    return s && s.p && s.p[i] ? itemsGold(s.p[i].it) : null;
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

  return { load, snapAt, positionsAt, itemsGold, slotItems, goldAt: goldDiffAt, objectivesAt, goldOfAt, invalidate: (c) => cache.delete(c) };
})();

// ---- Piezas de interfaz compartidas por "Ver partida" y "Estadísticas" ----
function matchHeader(m) {
  const last = Game.snapAt(m, m.dur);
  const p = last && last.p ? last.p[m.me.i] : null;
  const pos = { TOP: 'Línea superior', JUNGLE: 'Jungla', MIDDLE: 'Línea central', BOTTOM: 'Tirador', UTILITY: 'Apoyo' }[m.me.posicion] || '';
  const date = m.d.creado ? new Date(m.d.creado).toLocaleString('es-ES', { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
  const win = m.result === 'Victoria', loss = m.result === 'Derrota';
  return `<header class="match-head">
    <div class="mh-champs">${champIcon(m.me.campeonId, 'lg blue')}${m.rival ? champIcon(m.rival.campeonId, 'lg red') : ''}</div>
    <div class="mh-title"><h1>${esc(DD.champName(m.me.campeonId))}${m.rival ? ` <span class="vs">vs</span> ${esc(DD.champName(m.rival.campeonId))}` : ''}</h1>
      ${meta([esc(pos), esc(modo(m.mode)), `<span class="num">${clock(m.dur)}</span>`, esc(date)])}</div>
    <dl class="kpis">
      ${win || loss ? `<div><dt>Resultado</dt><dd class="res ${win ? 'win' : 'loss'}">${esc(m.result)}</dd></div>` : ''}
      ${p ? `<div><dt>K / D / A</dt><dd>${p.k} / ${p.d} / ${p.a}</dd></div>
      <div><dt>Súbditos</dt><dd>${p.cs}</dd></div>
      <div><dt>Por minuto</dt><dd>${num(p.cs / Math.max(1, m.dur / 60), 1)}</dd></div>
      <div><dt>Nivel</dt><dd>${p.lvl}</dd></div>` : ''}
    </dl>
  </header>`;
}

// La barra de tiempo es la curva de la partida: diferencia de oro (azul arriba, coral abajo).
function curveSvg(m) {
  const W = 1000, H = 58, mid = H / 2;
  const base = `<line x1="0" y1="${mid}" x2="${W}" y2="${mid}" stroke="rgba(255,255,255,.16)" stroke-width="1" vector-effect="non-scaling-stroke"/>`;
  const S = m.gold.series;
  if (S.length < 2) return `<svg class="area" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true">${base}</svg>`;
  const max = Math.max(500, ...S.map(x => Math.abs(x.diff)));
  const X = g => Math.min(W, Math.max(0, g / Math.max(1, m.dur) * W)), Y = v => mid - v / max * (mid - 2);
  const pts = S.map(x => [X(x.g), Y(x.diff)]);
  if (pts[0][0] > 0) pts.unshift([0, mid]);
  if (pts[pts.length - 1][0] < W) pts.push([W, pts[pts.length - 1][1]]);
  const line = pts.map(q => q[0].toFixed(1) + ',' + q[1].toFixed(1)).join(' L');
  const area = `M0,${mid} L${line} L${W},${mid} Z`;
  return `<svg class="area" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true">
    <defs><clipPath id="cu-up"><rect x="0" y="0" width="${W}" height="${mid}"/></clipPath><clipPath id="cu-dn"><rect x="0" y="${mid}" width="${W}" height="${mid}"/></clipPath></defs>
    <path d="${area}" style="fill:var(--ally);fill-opacity:.24" clip-path="url(#cu-up)"/>
    <path d="${area}" style="fill:var(--enemy);fill-opacity:.22" clip-path="url(#cu-dn)"/>
    <path d="M${line}" fill="none" style="stroke:var(--ally)" stroke-width="1.6" vector-effect="non-scaling-stroke" clip-path="url(#cu-up)"/>
    <path d="M${line}" fill="none" style="stroke:var(--enemy)" stroke-width="1.6" vector-effect="non-scaling-stroke" clip-path="url(#cu-dn)"/>
    ${base}
  </svg>`;
}

// ======================================================================
//  Vista "Ver partida": vídeo + eventos + mapa + notas
// ======================================================================
app.views.partida = (() => {
  let m = null, root = null, video = null, timer = null, keyHandler = null, unsub = null, vg = 0, onResize = null;
  let tab = store.get('pvTab', 'eventos'), evFilter = store.get('evFiltro2', 'todos'), follow = store.get('seguir', true);
  let clipIn = null, clipEnd = null, drawing = null, curItem = -1, lastInfoKey = '', items = [];
  const SPEEDS = [0.25, 0.5, 1, 2, 5], LANE_END = 14 * 60;
  const POSN = { TOP: 'Línea superior', JUNGLE: 'Jungla', MIDDLE: 'Línea central', BOTTOM: 'Tirador', UTILITY: 'Apoyo' };
  const DRAKE_COLOR = { Fire: '#FF7A45', Water: '#4FC3F7', Earth: '#C49A6C', Air: '#B8D8F0', Hextech: '#5EC8D8', Chemtech: '#9BD84E', Elder: '#E5C060' };
  const pct = (g) => (Math.min(m.dur, Math.max(0, g)) / Math.max(1, m.dur) * 100).toFixed(3) + '%';
  const teamColor = (t) => t === 'ally' ? 'var(--ally)' : t === 'enemy' ? 'var(--enemy)' : 'var(--fog)';
  const champ = (i, cls = 'sm') => i == null || !m.players[i] ? '' : champIcon(m.players[i].campeonId, cls + (m.players[i].equipo === m.myTeam ? '' : ' en'));

  // Sin vídeo, la línea de tiempo mueve igualmente el mapa, los eventos y el marcador.
  const gNow = () => video && m.video ? Math.max(0, m.sync.v2g(video.currentTime)) : vg;
  function seekG(g, play) {
    if (!video || !m.video) { vg = Math.min(m.dur, Math.max(0, g)); update(); return; }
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

  // ---------- Lista de eventos (agrupada por fase, con peleas) ----------
  function buildItems() {
    const out = [];
    const inFight = new Set();
    for (const f of m.fights) for (const k of f.kills) inFight.add(k);
    for (const f of m.fights) out.push({ g: f.a, type: 'fight', f, cat: 'peleas', mine: true });
    for (const e of m.events) {
      if (inFight.has(e) || e.kind === 'fase') continue;
      let cat = 'otros';
      if (e.ck && e.vi === m.me.i) cat = 'muertes';
      else if (e.ck && (e.ki === m.me.i || (e.as || []).includes(m.me.i))) cat = 'asesinatos';
      else if (e.obj) cat = 'objetivos';
      else if (e.kind === 'asesinato' || e.kind === 'muerte') cat = e.kind === 'muerte' ? 'muertes' : 'asesinatos';
      out.push({ g: e.g, type: 'ev', e, cat, mine: e.mine });
    }
    out.sort((a, b) => a.g - b.g);
    out.forEach((x, i) => x.id = i);
    return out;
  }
  const FILTERS = [['todos', 'Todos'], ['muertes', 'Muertes'], ['asesinatos', 'Asesinatos'], ['objetivos', 'Objetivos'], ['peleas', 'Peleas']];
  const passes = (x) => evFilter === 'todos' ? true : x.cat === evFilter;
  function itemHtml(x) {
    if (x.type === 'fight') {
      const f = x.f;
      return `<button class="ev fight" data-it="${x.id}">
        <span class="t num">${clock(f.a)}</span><span class="bar" style="background:var(--accent-hi)"></span>
        <span class="b"><span class="l"><b>${esc(f.label)}</b> <span class="num ${f.won >= f.lost ? 'pos' : 'neg'}">${f.won}–${f.lost}</span>
          ${f.mine ? `<span class="kda num">tú <span class="pos">${f.me.k}</span>/<span class="neg">${f.me.d}</span>/${f.me.a}</span>` : '<span class="dimmer">sin ti</span>'}</span>
          <span class="vs">${f.ally.map(i => champ(i)).join('')}<span class="dimmer">vs</span>${f.enemy.map(i => champ(i)).join('')}</span>
          ${f.obj ? `<span class="p" style="color:${teamColor(f.obj.team)}">${esc(f.obj.label)}</span>` : ''}</span></button>`;
    }
    const e = x.e;
    const icons = e.ck ? `${champ(e.ki)}${e.ki != null && e.vi != null ? '<span class="dimmer">›</span>' : ''}${champ(e.vi)}` : '';
    return `<button class="ev ${x.mine ? '' : 'other'}" data-it="${x.id}" title="${esc(e.kindLabel)}">
      <span class="t num">${clock(e.g)}</span><span class="bar" style="background:${e.color}"></span>
      <span class="b"><span class="l">${esc(e.label)}</span>${e.place ? `<span class="p">${esc(e.place)}</span>` : ''}</span>
      <span class="who">${icons}</span></button>`;
  }
  function renderEvents() {
    const list = $('#ev-list', root);
    const counts = {};
    for (const x of items) counts[x.cat] = (counts[x.cat] || 0) + 1;
    $('#ev-filters', root).innerHTML = FILTERS.map(([k, n]) =>
      `<button data-evf="${k}" class="${evFilter === k ? 'on' : ''}">${k === 'todos' ? '' : `<span class="sq cat-${k}"></span>`}${n}${k === 'todos' ? '' : ` <span class="num dimmer">${counts[k] || 0}</span>`}</button>`).join('');
    const groups = [
      ['Fase de líneas', 0, LANE_END, (() => { const n = Math.max(1, Math.ceil((Math.min(LANE_END, m.dur) - 65) / 30)); return `oleadas 1–${n}`; })()],
      ['Medio juego', LANE_END, 25 * 60, '14:00–25:00'], ['Final', 25 * 60, Infinity, 'desde 25:00']];
    let html = '';
    for (const [name, a, b, sub] of groups) {
      if (a >= m.dur) continue;
      const its = items.filter(x => x.g >= a && x.g < b && passes(x));
      html += `<div class="ev-group"><div class="ev-gh"><b>${name}</b><span class="dimmer">${sub}</span></div>${its.length ? its.map(itemHtml).join('') : '<p class="ev-none">Nada en esta fase.</p>'}</div>`;
    }
    list.innerHTML = html;
    curItem = -1;
  }

  // ---------- Marcador de la partida en el momento actual ----------
  function renderInfo(force) {
    const box = $('#info', root);
    if (!box || box.closest('.hidden')) return;
    const g = gNow();
    const snap = Game.snapAt(m, g);
    const key = (snap ? snap.g : -1) + ':' + Math.floor(g / 5);
    if (!force && key === lastInfoKey) return;
    lastInfoKey = key;
    const obj = Game.objectivesAt(m, g);
    const team = (t) => {
      const ps = m.players.filter(p => (p.equipo === m.myTeam) === (t === 'ally'));
      const o = obj[t];
      return `<div class="gi-team ${t}">
        <div class="gi-h"><span class="tb" style="background:${teamColor(t)}"></span><b>${t === 'ally' ? 'Tu equipo' : 'Rivales'}</b>
          <span class="drakes">${[0, 1, 2, 3].map(k => `<span class="dk" style="${o.drakes[k] ? `background:${DRAKE_COLOR[o.drakes[k]] || 'var(--gold)'};border-color:transparent` : ''}"></span>`).join('')}</span>
          <span class="dimmer">larvas <b class="num">${o.grubs}</b></span><span class="dimmer">torres <b class="num">${o.towers}</b></span></div>
        ${ps.map(p => {
          const s = snap && snap.p ? snap.p[p.i] : null;
          const opp = p.posicion ? m.players.find(x => x.equipo !== p.equipo && x.posicion === p.posicion) : null;
          const gm = Game.goldOfAt(m, p.i, g), go = opp ? Game.goldOfAt(m, opp.i, g) : null;
          const diff = gm != null && go != null ? Math.round((gm - go) / 50) * 50 : null;
          const items = s ? Game.slotItems(s.it) : Array(7).fill(0);
          return `<div class="gi-row ${p.yo ? 'me' : ''}">
            <span class="gi-champ">${champIcon(p.campeonId)}<span class="lvl num">${s ? s.lvl : ''}</span></span>
            <span class="gi-sp">${(p.hechizos || []).filter(Boolean).slice(0, 2).map(h => icon(DD.spellImg(h), DD.spellName(h), 'xs')).join('')}</span>
            <span class="gi-name"><b>${esc(p.nombre || DD.champName(p.campeonId))}</b><small>${esc(DD.champName(p.campeonId))}${POSN[p.posicion] ? ', ' + POSN[p.posicion].toLowerCase() : ''}</small></span>
            <span class="gi-items">${items.map(id => id ? itemIcon(id, 'xs') : '<span class="slot"></span>').join('')}</span>
            <span class="gi-kda"><b class="num">${s ? `${s.k}/<span class="neg">${s.d}</span>/${s.a}` : '—'}</b>
              <small class="num ${diff == null ? '' : diff > 0 ? 'pos' : diff < 0 ? 'neg' : ''}">${diff == null ? '' : diff === 0 ? 'igualado' : `${num(Math.abs(diff))} ${diff > 0 ? 'por delante' : 'por detrás'}`}</small></span>
          </div>`;
        }).join('')}
      </div>`;
    };
    box.innerHTML = `<p class="gi-note">A las <b class="num">${clock(g)}</b>${m.gold.exact ? '' : '. El oro es el valor de los objetos'}.</p>${team('ally')}${team('enemy')}
      <div class="gi-phases"><div class="ev-gh"><b>Tus fases</b><span class="dimmer">clic para ir al final</span></div>
      <table class="t sm"><thead><tr><th scope="col">Fase</th><th scope="col" class="r">Súbd./min</th><th scope="col" class="r">K/D/A</th><th scope="col" class="r">Dif. oro</th></tr></thead>
      <tbody>${m.phases.map(p => `<tr data-g="${p.b}"><th scope="row">${p.name}</th><td class="r num">${num(p.csMin, 1)}</td><td class="r num">${p.k}/${p.d}/${p.as}</td>
        <td class="r num ${p.goldDiff >= 0 ? 'pos' : 'neg'}">${p.goldDiff >= 0 ? '+' : '−'}${num(Math.abs(p.goldDiff))}</td></tr>`).join('')}</tbody></table></div>`;
  }

  function renderNotes(editing) {
    const box = $('#notes', root);
    const sorted = m.notas.slice().sort((a, b) => a.ini - b.ini);
    box.innerHTML = (editing ? `<div class="note-editor">
        <span class="num">${clock(editing.ini)}${editing.fin != null ? ' – ' + clock(editing.fin) : ''}</span>
        ${editing.dibujo ? `<img src="${editing.dibujo}" alt="Dibujo" style="max-width:100%;border-radius:6px">` : ''}
        <label class="sr" for="note-text">Texto de la nota</label>
        <textarea id="note-text" placeholder="¿Qué pasó aquí? ¿Qué harías distinto?">${esc(editing.texto || '')}</textarea>
        <div style="display:flex;gap:8px"><button class="btn primary" id="note-save">Guardar nota</button><button class="btn ghost" id="note-cancel">Cancelar</button></div>
      </div>` : `<button class="btn note-new" id="note-new">${ico('plus', 16)}Nota en <span class="num" id="note-new-t">${clock(gNow())}</span></button>`) +
      (sorted.length ? sorted.map(n => {
        const isClip = n.fin != null;
        const kind = isClip ? ({ f8: 'Tecla', auto: 'Automático' }[n.tipo] || 'Clip') : n.dibujo ? 'Dibujo' : 'Nota';
        return `<button class="note ${isClip ? 'is-clip' : ''}" data-note="${esc(n.id)}">
          <span class="meta"><span><span class="kind ${isClip ? 'clip' : ''}">${isClip ? ico('scissors', 12) : ''}${kind}</span> <span class="num">${clock(n.ini)}${isClip ? ' – ' + clock(n.fin) : ''}</span></span>
            <span class="note-acts">${isClip && m.video ? `<span class="exp" data-expnote="${esc(n.id)}" role="button" tabindex="0" title="Guardar este clip como MP4">${ico('download', 14)}MP4</span>` : ''}<span class="del" data-delnote="${esc(n.id)}" role="button" tabindex="0">Borrar</span></span></span>
          ${n.titulo ? `<b class="note-t">${esc(n.titulo)}</b>` : ''}
          ${n.texto ? `<span>${esc(n.texto)}</span>` : ''}
          ${n.dibujo ? `<img src="${n.dibujo}" alt="Dibujo de la nota">` : ''}
        </button>`;
      }).join('') : (editing ? '' : `<p class="ev-none">Pausa en un momento importante y añade una nota, marca un clip (teclas I y O) o dibuja sobre el vídeo. Mientras juegas, ${esc(store.get('teclaClip', 'F8'))} guarda los últimos segundos.</p>`));
    if (editing) {
      const ta = $('#note-text', root); ta.focus();
      $('#note-save', root).onclick = async () => {
        editing.texto = ta.value.trim();
        if (!m.notas.includes(editing)) m.notas.push(editing);
        await saveNotes(); renderNotes(); renderTimeline();
      };
      $('#note-cancel', root).onclick = () => renderNotes();
    } else {
      $('#note-new', root).onclick = () => { if (video) video.pause(); renderNotes({ id: 'n' + Date.now(), ini: Math.round(gNow()), texto: '' }); };
    }
  }

  function openTab(t) {
    tab = t; store.set('pvTab', t);
    root.querySelectorAll('[data-tab]').forEach(b => { b.classList.toggle('on', b.dataset.tab === t); b.setAttribute('aria-selected', b.dataset.tab === t); });
    for (const k of ['eventos', 'partida', 'mapa', 'notas']) $('#tab-' + k, root).classList.toggle('hidden', t !== k);
    if (t === 'partida') renderInfo(true);
    if (t === 'mapa') renderMap(gNow());
    if (t === 'eventos') { curItem = -1; update(); }
  }

  // ---------- Línea de tiempo: fases, eventos y oro ----------
  function renderTimeline() {
    // Oleadas: "O7" si cabe, solo el número si va justo, nada si no cabe.
    const tlw = ($('#tl', root) || {}).clientWidth || 1200;
    const perWave = tlw * 30 / Math.max(1, m.dur);
    const segs = m.segments.map((s, i) => {
      const cls = s.kind === 'wave' ? `wave ${s.died ? 'bad' : s.killed ? 'good' : ''}` : s.kind === 'start' ? 'start' : `ph ${s.team || ''}`;
      const label = s.kind === 'wave' ? (perWave >= 30 ? s.label : perWave >= 15 ? String(s.wave) : '') : s.label;
      return `<span class="seg-c ${cls}" data-seg="${i}" style="left:${pct(s.a)};width:calc(${pct(s.b)} - ${pct(s.a)})"><span>${esc(label)}</span></span>`;
    }).join('');
    $('#tl-phases', root).innerHTML = segs;
    // Eventos: muertes y asesinatos sueltos (flechas), peleas (cajas con tu K/D/A), objetivos (rombos) y clips.
    const inFight = new Set();
    for (const f of m.fights) for (const k of f.kills) inFight.add(k);
    let marks = '';
    m.notas.filter(n => n.fin != null).forEach(n => { marks += `<span class="clipr" style="left:${pct(n.ini)};width:calc(${pct(n.fin)} - ${pct(n.ini)})"></span>`; });
    m.events.forEach((e, i) => {
      if (inFight.has(e)) return;
      if (e.ck && e.vi === m.me.i) marks += `<span class="mk arrow neg" data-mev="${i}" style="left:${pct(e.g)}">${ico('skull', 13)}</span>`;
      else if (e.ck && e.ki === m.me.i) marks += `<span class="mk arrow pos" data-mev="${i}" style="left:${pct(e.g)}">${ico('swords', 13)}</span>`;
      else if (e.ck && (e.as || []).includes(m.me.i)) marks += `<span class="mk dot pos" data-mev="${i}" style="left:${pct(e.g)}"></span>`;
      else if (e.obj && e.obj !== 'tower' && e.obj !== 'inhib') marks += `<span class="mk dia" data-mev="${i}" style="left:${pct(e.g)};background:${e.team === 'ally' ? 'var(--gold)' : 'var(--enemy)'}"></span>`;
      else if (e.obj) marks += `<span class="mk tw" data-mev="${i}" style="left:${pct(e.g)};background:${teamColor(e.team)}"></span>`;
    });
    m.fights.forEach((f, i) => {
      marks += `<span class="mk fbox ${f.mine ? '' : 'other'}" data-mf="${i}" style="left:${pct((f.a + f.b) / 2)}">
        ${f.obj ? `<span class="fobj" style="color:${f.obj.team === 'ally' ? 'var(--gold)' : 'var(--enemy)'}">obj</span>` : ''}
        <span class="fk num">${f.mine ? `<span class="pos">${f.me.k}</span>/<span class="neg">${f.me.d}</span>/${f.me.a}` : `${f.won}–${f.lost}`}</span></span>
        <span class="fspan" style="left:${pct(f.a)};width:calc(${pct(f.b)} - ${pct(f.a)})"></span>`;
    });
    $('#tl-events', root).innerHTML = marks;
    $('#tl-gold', root).innerHTML = curveSvg(m);
  }

  function tipHtml(el) {
    if (el.dataset.seg != null) {
      const s = m.segments[+el.dataset.seg];
      if (s.kind === 'wave') return `<span class="num dimmer">${clock(s.a)}</span> <b>Oleada ${s.wave}</b>${s.died ? ' <span class="neg">mueres</span>' : ''}${s.killed ? ' <span class="pos">matas o ayudas</span>' : ''}`;
      if (s.kind === 'start') return `<b>Antes de los súbditos</b>`;
      const lines = (s.items || []).map(x => x.fight ? x.fight.label : x.ev ? x.ev.label : x.death ? x.death.label : '').filter(Boolean);
      return `<span class="num dimmer">${clock(s.a)}–${clock(s.b)}</span> <b style="color:${teamColor(s.team)}">${esc(s.title || s.label)}</b>${lines.length ? `<span class="tip-l">${lines.map(esc).join('<br>')}</span>` : ''}`;
    }
    if (el.dataset.mf != null) {
      const f = m.fights[+el.dataset.mf];
      return `<span class="num dimmer">${clock(f.a)}</span> <b>${esc(f.label)}</b> <span class="num ${f.won >= f.lost ? 'pos' : 'neg'}">${f.won}–${f.lost}</span>
        <span class="tip-row"><span class="dimmer">tu equipo</span>${f.ally.map(i => champ(i)).join('')}</span>
        <span class="tip-row"><span class="dimmer">rivales</span>${f.enemy.map(i => champ(i)).join('')}</span>
        ${f.mine ? `<span class="tip-l">Tú: ${f.me.k} asesinatos, ${f.me.d} muertes, ${f.me.a} asistencias</span>` : ''}
        ${f.obj ? `<span class="tip-l" style="color:${teamColor(f.obj.team)}">${esc(f.obj.label)}</span>` : ''}`;
    }
    const e = m.events[+el.dataset.mev];
    return `<span class="num dimmer">${clock(e.g)}</span> <b>${esc(e.label)}</b>${e.place ? ` <span class="dimmer">${esc(e.place)}</span>` : ''}${e.ck ? `<span class="tip-row">${champ(e.ki)}<span class="dimmer">›</span>${champ(e.vi)}</span>` : ''}`;
  }

  function renderMap(g) {
    const box = $('#map-champs', root);
    if (!box || box.closest('.hidden')) return;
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

  function renderTopState(g) {
    const o = Game.objectivesAt(m, g);
    const dk = (list) => [0, 1, 2, 3].map(k => `<span class="dk" title="${list[k] ? 'Dragón ' + (DRAG_NAME[list[k]] || '') : ''}" style="${list[k] ? `background:${DRAKE_COLOR[list[k]] || 'var(--gold)'};border-color:transparent` : ''}"></span>`).join('');
    const v = m.gold.series.length > 1 ? Game.goldAt(m, g) : null;
    $('#top-state', root).innerHTML = `
      <span class="ts" title="Dragones de cada equipo"><span class="drakes">${dk(o.ally.drakes)}</span><span class="dimmer">vs</span><span class="drakes">${dk(o.enemy.drakes)}</span></span>
      <span class="ts" title="Asesinatos de cada equipo"><span class="dimmer">asesinatos</span><b class="num pos">${o.ally.kills}</b><span class="dimmer">–</span><b class="num neg">${o.enemy.kills}</b></span>
      <span class="ts" title="Torres derribadas por cada equipo"><span class="dimmer">torres</span><b class="num pos">${o.ally.towers}</b><span class="dimmer">–</span><b class="num neg">${o.enemy.towers}</b></span>
      ${v != null ? `<span class="ts" title="${esc(m.gold.vsRival ? 'Tu oro menos el de ' + DD.champName(m.rival.campeonId) : 'Oro de tu equipo menos el del rival')}"><span class="dimmer">oro</span><b class="num ${v >= 0 ? 'pos' : 'neg'}">${v >= 0 ? '+' : '−'}${num(Math.abs(Math.round(v)))}</b></span>` : ''}`;
  }
  const DRAG_NAME = { Fire: 'infernal', Water: 'oceánico', Earth: 'de montaña', Air: 'de nubes', Hextech: 'hextech', Chemtech: 'quimtech', Elder: 'ancestral' };

  let lastTopKey = '';
  function update() {
    if (!root || !m) return;
    const g = gNow();
    const p = pct(g);
    $('#tl-head', root).style.left = p;
    $('#tl-future', root).style.left = p;
    $('#tl', root).setAttribute('aria-valuenow', Math.round(g));
    $('#clock', root).textContent = clock(g);
    const tk = Math.floor(g);
    if (tk + '' !== lastTopKey) { lastTopKey = tk + ''; renderTopState(g); }
    // Elemento actual de la lista (el último que ya ha pasado).
    let cur = -1;
    for (const x of items) { if (x.g <= g + 0.5) { if (passes(x)) cur = x.id; } else break; }
    if (cur !== curItem) {
      curItem = cur;
      root.querySelectorAll('.ev.cur').forEach(x => x.classList.remove('cur'));
      const el = root.querySelector(`[data-it="${cur}"]`);
      if (el) {
        el.classList.add('cur');
        if (follow && tab === 'eventos') el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      }
    }
    if (tab === 'partida') renderInfo();
    if (tab === 'mapa') renderMap(g);
    if (clipEnd != null && g >= clipEnd) { if (video) video.pause(); clipEnd = null; }
    const nn = $('#note-new-t', root);
    if (nn) nn.textContent = clock(g);
  }

  // Sin vídeo: si es una partida de LoL con replay, se ofrece convertirla.
  function noVideo() {
    const id = m.d.idPartida;
    if (!id) return `<div class="noplay"><h2>Esta partida no tiene vídeo</h2><p>${esc(m.d.errorVideo || 'No se grabó el vídeo, pero sí los datos de la partida.')}</p></div>`;
    const busy = conv.active(id);
    return `<div class="noplay" id="noplay"><h2>${busy ? 'Convirtiendo el replay en vídeo' : 'Esta partida todavía no tiene vídeo'}</h2>
      <p>${busy ? 'LoL abrirá el replay y el programa lo grabará siguiendo a tu campeón. Puedes seguir mirando los datos mientras tanto.' :
        esc(m.d.errorVideo || 'Ya tienes sus datos: mueve la línea de tiempo para ver el marcador, el mapa y los eventos de cada momento. Si LoL aún guarda el replay, puedes convertirlo en vídeo.')}</p>
      ${busy ? conv.html(id) : `<button class="btn primary" id="btn-convert">${ico('film', 16)}Convertir a vídeo</button>${conv.html(id)}`}</div>`;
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
    ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.lineWidth = 6 * devicePixelRatio; ctx.strokeStyle = '#FFD25A';
    drawing = { ctx, down: false };
    c.classList.add('drawing');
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
  function clipMark(which) {
    const b = $('#btn-clip', root), t = $('#clip-t', root);
    if (which === 'in' || (which == null && clipIn == null)) {
      clipIn = Math.round(gNow()); t.textContent = `Fin del clip (desde ${clock(clipIn)})`; t.classList.remove('sr'); b.classList.add('on');
      return;
    }
    if (clipIn == null) return;
    const end = Math.round(gNow());
    const ini = Math.min(clipIn, end), fin = Math.max(clipIn, end);
    clipIn = null; t.textContent = 'Clip'; t.classList.add('sr'); b.classList.remove('on');
    if (fin - ini < 1) return;
    if (video) video.pause();
    openTab('notas'); renderNotes({ id: 'n' + Date.now(), ini, fin, texto: '', tipo: 'manual' });
  }

  return {
    async enter(r, carpeta) {
      root = r;
      if (!carpeta) { root.innerHTML = `<div class="empty"><span class="e-ico">${ico('square-play', 26)}</span><h2>Elige una partida</h2><p>Abre una partida desde tu biblioteca para verla aquí.</p><div class="e-acts"><a class="btn primary" href="#/biblioteca">${ico('library-big', 16)}Ir a tus partidas</a></div></div>`; return; }
      root.innerHTML = '<p class="dim" style="padding:28px 40px">Cargando la partida…</p>';
      m = await Game.load(carpeta);
      root.classList.add('full');
      items = buildItems();
      const speed = store.get('velocidad', 1);
      const last = Game.snapAt(m, m.dur);
      const mp = last && last.p ? last.p[m.me.i] : null;
      const date = m.d.creado ? new Date(m.d.creado).toLocaleDateString('es-ES', { day: 'numeric', month: 'short' }) : '';
      const win = m.result === 'Victoria', loss = m.result === 'Derrota';
      const name = `${m.summary.titulo || (DD.champName(m.me.campeonId) + (m.rival ? ' vs ' + DD.champName(m.rival.campeonId) : ''))}${m.d.creado ? ' ' + String(m.d.creado).slice(0, 10) : ''}`;
      root.innerHTML = `<div class="pv">
        <header class="pv-top">
          <a class="btn ghost icon back" href="#/biblioteca" title="Volver a tus partidas">${ico('chevron-left', 20)}<span class="sr">Volver a tus partidas</span></a>
          <div class="pv-head">
            <div class="pv-name">
              <h1 id="pv-title">${esc(m.summary.titulo || (DD.champName(m.me.campeonId) + (m.rival ? ' vs ' + DD.champName(m.rival.campeonId) : '')))}</h1>
              <button class="btn ghost icon sm" id="pv-rename" title="Cambiar el nombre">${ico('pen-line', 16)}<span class="sr">Cambiar el nombre</span></button>
              <button class="btn ghost icon sm fav-btn ${m.summary.favorito ? 'is-fav' : ''}" id="pv-fav" title="Favorita">${ico('star', 16)}<span class="sr">Favorita</span></button>
              <button class="btn ghost icon sm" id="pv-folder" title="Mover a una carpeta">${ico('folder-open', 16)}<span class="sr">Mover a una carpeta</span></button>
              <button class="btn ghost icon sm" id="pv-more" title="Más opciones">${ico('more-vertical', 16)}<span class="sr">Más opciones</span></button>
            </div>
            ${meta([win || loss ? `<span class="res ${win ? 'win' : 'loss'}">${esc(m.result)}</span>` : '', `${champIcon(m.me.campeonId, 'xs round')} ${esc(DD.champName(m.me.campeonId))}`, mp ? `<span class="num">${mp.k} / ${mp.d} / ${mp.a}</span>` : '', esc(POSN[m.me.posicion] || modo(m.mode)), `<span class="num">${Math.floor(m.dur / 60)} min ${Math.round(m.dur % 60)} s</span>`, date ? 'Grabada el ' + esc(date) : '', m.summary.coleccion ? `${ico('folder-open', 13)} ${esc(m.summary.coleccion)}` : ''], 'meta pv-meta')}
          </div>
          <span class="top-state" id="top-state"></span>
          <button class="btn primary" id="pv-export">${ico('download', 16)}Exportar${ico('chevron-down', 15)}</button>
        </header>
        <div class="pv-main">
          <section class="pv-player">
            <div class="stage" id="stage"><div class="frame" id="frame">
              ${m.video ? `<video id="video" src="${esc(m.video)}" preload="auto"></video>` : noVideo()}
              <img id="overlay" class="overlay-img hidden" alt="">
              <canvas id="canvas" class="hidden" aria-label="Zona de dibujo"></canvas>
              <div id="drawbar" class="drawbar hidden">
                <button class="btn ghost icon sm" data-color="#FFD25A" title="Amarillo"><span class="swatch" style="background:#FFD25A"></span><span class="sr">Amarillo</span></button>
                <button class="btn ghost icon sm" data-color="#FFFFFF" title="Blanco"><span class="swatch" style="background:#FFFFFF"></span><span class="sr">Blanco</span></button>
                <button class="btn ghost icon sm" data-color="#3EE08A" title="Verde"><span class="swatch" style="background:#3EE08A"></span><span class="sr">Verde</span></button>
                <button class="btn ghost icon sm" data-color="#FF5A5A" title="Rojo"><span class="swatch" style="background:#FF5A5A"></span><span class="sr">Rojo</span></button>
                <button class="btn ghost icon sm" data-color="#B57BFF" title="Morado"><span class="swatch" style="background:#B57BFF"></span><span class="sr">Morado</span></button>
                <button class="btn ghost sm" id="draw-clear">${ico('eraser', 15)}Borrar</button><button class="btn primary sm" id="draw-save">${ico('check', 15)}Guardar</button><button class="btn ghost sm" id="draw-cancel">Cancelar</button>
              </div>
            </div></div>
            <div class="pv-ctrl">
              <div class="group">
                ${m.video ? `<button class="btn ghost icon" id="btn-back" title="Atrás 5 s (←)">${ico('rotate-ccw', 17)}<span class="sr">Atrás 5 segundos</span></button>
                <button class="btn play" id="btn-play" title="Reproducir o pausar (espacio)" aria-label="Reproducir">${ico('play', 18)}</button>
                <button class="btn ghost icon" id="btn-fwd" title="Adelante 5 s (→)">${ico('rotate-cw', 17)}<span class="sr">Adelante 5 segundos</span></button>
                <button class="btn ghost icon" id="btn-mute" title="Silenciar">${ico('volume-2', 18)}<span class="sr">Silenciar</span></button>
                <input class="vol" id="vol" type="range" min="0" max="1" step="0.05" value="${store.get('volumen', 0.8)}" aria-label="Volumen">` :
                `<span class="hint">Sin vídeo: mueve la línea de tiempo para recorrer la partida</span>`}
              </div>
              <div class="group">
                <span class="clock" title="Reloj de la partida"><b class="num" id="clock">00:00</b> / <span class="num">${clock(m.dur)}</span></span>
                ${m.video ? `<label class="sr" for="speed">Velocidad</label><select id="speed" class="speed">${SPEEDS.map(s => `<option value="${s}" ${s === speed ? 'selected' : ''}>${String(s).replace('.', ',')}×</option>`).join('')}</select>
                <button class="btn ghost" id="btn-clip" title="Clip: marca inicio y fin (teclas I y O)">${ico('scissors', 17)}<span id="clip-t" class="sr">Clip</span></button>
                <button class="btn ghost icon" id="btn-draw" title="Dibujar sobre el vídeo">${ico('pen-line', 17)}<span class="sr">Dibujar</span></button>
                <button class="btn ghost icon" id="btn-save" title="Guardar vídeo (MP4)">${ico('download', 17)}<span class="sr">Guardar vídeo</span></button>` : ''}
                ${m.d.idPartida ? `<button class="btn ghost icon" id="btn-rofl" title="Guardar el replay de LoL (.rofl)">${ico('file-down', 17)}<span class="sr">Guardar replay</span></button>` : ''}
                ${m.video ? `<button class="btn ghost icon" id="btn-full" title="Pantalla completa">${ico('maximize', 17)}<span class="sr">Pantalla completa</span></button>` : ''}
              </div>
            </div>
          </section>
          <aside class="pv-side">
            <div class="tabs-text pv-tabs" role="tablist" aria-label="Panel">
              <button role="tab" data-tab="eventos">Eventos</button><button role="tab" data-tab="partida">Partida</button><button role="tab" data-tab="mapa">Mapa</button><button role="tab" data-tab="notas">Clips y notas${m.notas.length ? ` <span class="num tab-n">${m.notas.length}</span>` : ''}</button>
            </div>
            <div class="pv-panel" id="tab-eventos">
              <div class="ev-head"><span class="dim">Eventos en orden</span><button class="btn ghost sm ${follow ? 'on' : ''}" id="btn-follow" title="La lista sigue al vídeo">Seguir</button></div>
              <div class="chips" id="ev-filters" role="group" aria-label="Qué eventos"></div>
              <div class="pv-scroll" id="ev-list"></div>
            </div>
            <div class="pv-panel hidden" id="tab-partida"><div class="pv-scroll" id="info"></div></div>
            <div class="pv-panel hidden" id="tab-mapa"><div class="pv-scroll">
              <div class="section-head" style="margin:4px 0 10px"><h2>Posiciones</h2><span class="dim num" id="map-time">00:00</span></div>
              <div class="minimap"><img class="map" src="${esc(DD.mapImg())}" alt="Mapa de la Grieta del Invocador" onerror="this.remove()"><div id="map-champs"></div>
                ${m.hasPositions ? '' : '<span class="msg">Las posiciones las da el cliente de LoL al acabar la partida; esta vez no llegaron.</span>'}</div>
              <div class="legend"><span><span class="dot" style="background:var(--ally)"></span>Tu equipo</span><span><span class="dot" style="background:var(--enemy)"></span>Rivales</span><span>Posición aproximada, una vez por minuto</span></div>
            </div></div>
            <div class="pv-panel hidden" id="tab-notas"><div class="pv-scroll" id="notes"></div></div>
          </aside>
        </div>
        <section class="pv-tl" aria-label="Línea de tiempo">
          <div class="tl-labels"><span>fases</span><span>eventos</span><span title="${esc(m.gold.vsRival ? 'Diferencia de oro con ' + DD.champName(m.rival.campeonId) : 'Diferencia de oro entre equipos')}">oro</span></div>
          <div class="tl" id="tl" role="slider" tabindex="0" aria-label="Línea de tiempo" aria-valuemin="0" aria-valuemax="${Math.round(m.dur)}" aria-valuenow="0">
            <div class="tl-row phases" id="tl-phases"></div>
            <div class="tl-row events" id="tl-events"></div>
            <div class="tl-row gold" id="tl-gold"></div>
            <div class="tl-future" id="tl-future"></div>
            <div class="tl-head" id="tl-head"></div>
            <div class="tl-hover hidden" id="tl-hover"><span id="tl-hover-t"></span></div>
            <div class="tl-tip hidden" id="tl-tip"></div>
          </div>
        </section>
      </div>`;

      video = $('#video', root);
      renderEvents(); renderNotes(); renderTimeline(); openTab(tab);
      let rt = null;
      onResize = () => { clearTimeout(rt); rt = setTimeout(() => { if (root && m) renderTimeline(); }, 150); };
      window.addEventListener('resize', onResize);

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
      // Cabecera: nombre, favorita, carpeta, más opciones y exportar
      const sum = m.summary;
      const refreshHead = () => {
        $('#pv-title', root).textContent = sum.titulo || (DD.champName(m.me.campeonId) + (m.rival ? ' vs ' + DD.champName(m.rival.campeonId) : ''));
        $('#pv-fav', root).classList.toggle('is-fav', !!sum.favorito);
      };
      const collections = async () => { try { const l = await host.call('lista'); return [...new Set((l.partidas || []).map(p => p.coleccion).filter(Boolean))].sort(); } catch { return []; } };
      $('#pv-rename', root).onclick = () => renameMatch(sum, refreshHead);
      $('#pv-fav', root).onclick = () => toggleFavorite(sum, refreshHead);
      $('#pv-folder', root).onclick = async () => moveMatch(sum, await collections(), () => app.route());
      $('#pv-more', root).onclick = (e) => popMenu(e.currentTarget, [
        { label: 'Cambiar el nombre', icon: 'pen-line', action: () => renameMatch(sum, refreshHead) },
        { label: sum.favorito ? 'Quitar de favoritas' : 'Añadir a favoritas', icon: 'star', action: () => toggleFavorite(sum, refreshHead) },
        { label: 'Ver las estadísticas', icon: 'chart-column', action: () => { location.hash = `#/estadisticas/${encodeURIComponent(m.carpeta)}`; } },
        { label: 'Abrir en el explorador', icon: 'folder-open', action: () => host.call('abrirCarpeta', { carpeta: m.carpeta }).catch(err => toast(err.message)) },
        'sep',
        { label: 'Enviar a la papelera', icon: 'trash-2', danger: true, action: async () => {
          if (!confirm('¿Enviar esta partida (vídeo, datos y clips) a la papelera de reciclaje?')) return;
          try { await host.call('borrar', { carpeta: m.carpeta }); app.setGame(null); Game.invalidate(m.carpeta); location.hash = '#/biblioteca'; toast('Partida enviada a la papelera'); }
          catch (err) { toast(err.message); }
        } }
      ]);
      $('#pv-export', root).onclick = (e) => {
        const g = gNow();
        popMenu(e.currentTarget, [
          { label: 'Vídeo completo (MP4)', icon: 'film', disabled: !m.video, action: () => exportFile(m.carpeta, 'partida.mp4', name) },
          { label: 'Clip de este momento (30 s)', icon: 'scissors', disabled: !m.video, action: () => exportClip(m.carpeta, { ini: Math.max(0, g - 25), fin: Math.min(m.dur, g + 5) }, `Clip ${clock(g).replace(':', '.')} ${name}`) },
          { label: 'Replay de LoL (.rofl)', icon: 'file-down', disabled: !m.d.idPartida, action: () => exportFile(m.carpeta, 'partida.rofl', name) },
          'sep',
          { label: 'Abrir en el explorador', icon: 'folder-open', action: () => host.call('abrirCarpeta', { carpeta: m.carpeta }).catch(err => toast(err.message)) }
        ]);
      };

      const saveBtn = $('#btn-save', root), roflBtn = $('#btn-rofl', root);
      if (saveBtn) saveBtn.onclick = () => exportFile(m.carpeta, 'partida.mp4', name);
      if (roflBtn) roflBtn.onclick = () => exportFile(m.carpeta, 'partida.rofl', name);

      root.querySelectorAll('[data-tab]').forEach(b => b.onclick = () => openTab(b.dataset.tab));
      $('#ev-filters', root).onclick = (e) => { const b = e.target.closest('[data-evf]'); if (!b) return; evFilter = b.dataset.evf; store.set('evFiltro2', evFilter); renderEvents(); update(); };
      $('#btn-follow', root).onclick = (e) => { follow = !follow; store.set('seguir', follow); e.currentTarget.classList.toggle('on', follow); };
      $('#ev-list', root).onclick = (e) => { const b = e.target.closest('[data-it]'); if (b) { const x = items[+b.dataset.it]; seekG(Math.max(0, x.g - 5), true); } };
      $('#info', root).onclick = (e) => { const tr = e.target.closest('tr[data-g]'); if (tr) seekG(+tr.dataset.g, false); };
      $('#notes', root).onclick = async (e) => {
        const exp = e.target.closest('[data-expnote]');
        if (exp) {
          e.stopPropagation();
          const n = m.notas.find(x => x.id === exp.dataset.expnote);
          if (n) exportClip(m.carpeta, n, `${n.titulo || n.texto || 'Clip'} ${name}`.slice(0, 120));
          return;
        }
        const del = e.target.closest('[data-delnote]');
        if (del) {
          e.stopPropagation();
          if (!confirm('¿Borrar esta nota?')) return;
          m.notas = m.notas.filter(n => n.id !== del.dataset.delnote);
          await saveNotes(); renderNotes(); renderTimeline(); return;
        }
        const b = e.target.closest('[data-note]');
        if (!b) return;
        const n = m.notas.find(x => x.id === b.dataset.note);
        if (!n) return;
        if (n.fin != null) { seekG(n.ini, true); clipEnd = n.fin; }
        else {
          seekG(n.ini, false); if (video) video.pause();
          if (n.dibujo) { const o = $('#overlay', root); o.src = n.dibujo; o.classList.remove('hidden'); }
        }
      };

      // Línea de tiempo: clic o arrastrar para moverse; al pasar por encima, la hora y la ficha de cada cosa.
      const tl = $('#tl', root), hover = $('#tl-hover', root), tip = $('#tl-tip', root);
      const toG = (ev) => { const b = tl.getBoundingClientRect(); return Math.min(1, Math.max(0, (ev.clientX - b.left) / b.width)) * m.dur; };
      let dragging = false, downAt = null;
      tl.onpointerdown = (ev) => {
        dragging = true; downAt = ev.clientX; tl.setPointerCapture(ev.pointerId);
        const mk = ev.target.closest('[data-mev],[data-mf]');
        if (mk) {
          const g = mk.dataset.mf != null ? m.fights[+mk.dataset.mf].a - 4 : m.events[+mk.dataset.mev].g - 5;
          seekG(Math.max(0, g), true); dragging = false; return;
        }
        seekG(toG(ev));
      };
      tl.onpointermove = (ev) => {
        if (dragging && Math.abs(ev.clientX - downAt) > 2) seekG(toG(ev));
        const b = tl.getBoundingClientRect();
        const x = ev.clientX - b.left;
        hover.style.left = x + 'px'; $('#tl-hover-t', root).textContent = clock(toG(ev)); hover.classList.remove('hidden');
        const el = ev.target.closest('[data-seg],[data-mev],[data-mf]');
        if (el && !dragging) {
          tip.innerHTML = tipHtml(el); tip.classList.remove('hidden');
          const w = tip.offsetWidth;
          tip.style.left = Math.min(b.width - w, Math.max(0, x - w / 2)) + 'px';
        } else tip.classList.add('hidden');
      };
      tl.onpointerleave = () => { hover.classList.add('hidden'); tip.classList.add('hidden'); };
      tl.onpointerup = () => { dragging = false; };
      tl.onkeydown = (ev) => {
        if (ev.key === 'ArrowLeft') { seekG(gNow() - 5); ev.preventDefault(); }
        if (ev.key === 'ArrowRight') { seekG(gNow() + 5); ev.preventDefault(); }
      };

      const typing = () => /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement && document.activeElement.tagName);
      if (!video) {
        vg = 0;
        keyHandler = (ev) => {
          if (typing()) return;
          if (ev.key === 'ArrowLeft' && document.activeElement !== tl) seekG(gNow() - 5);
          else if (ev.key === 'ArrowRight' && document.activeElement !== tl) seekG(gNow() + 5);
        };
        document.addEventListener('keydown', keyHandler);
        update();
        return;
      }
      video.playbackRate = speed * m.rate;
      video.volume = store.get('volumen', 0.8);
      const playBtn = $('#btn-play', root);
      const sync = () => { playBtn.innerHTML = ico(video.paused ? 'play' : 'pause', 18); playBtn.setAttribute('aria-label', video.paused ? 'Reproducir' : 'Pausar'); };
      video.addEventListener('play', () => { hideOverlay(); sync(); });
      video.addEventListener('pause', sync);
      video.addEventListener('timeupdate', update);
      video.addEventListener('seeked', update);
      video.addEventListener('loadedmetadata', () => {
        const lastPos = store.get('pos:' + m.carpeta, null);
        if (lastPos != null && lastPos > 5) video.currentTime = lastPos;
        update();
      });
      video.addEventListener('error', () => {
        $('#frame', root).insertAdjacentHTML('beforeend', '<div class="noplay" style="background:#000"><h2>No se puede reproducir el vídeo</h2><p>Puede que el archivo esté incompleto o lo hayas movido de carpeta.</p></div>');
      });
      playBtn.onclick = () => video.paused ? video.play().catch(() => { }) : video.pause();
      $('#btn-back', root).onclick = () => seekG(gNow() - 5);
      $('#btn-fwd', root).onclick = () => seekG(gNow() + 5);
      $('#stage', root).onclick = (e) => { if (!drawing && e.target === video) playBtn.click(); };
      $('#vol', root).oninput = (e) => { video.volume = +e.target.value; video.muted = false; store.set('volumen', video.volume); $('#btn-mute', root).innerHTML = ico('volume-2', 18) + '<span class="sr">Silenciar</span>'; };
      $('#btn-mute', root).onclick = () => { video.muted = !video.muted; $('#btn-mute', root).innerHTML = ico(video.muted ? 'volume-x' : 'volume-2', 18) + '<span class="sr">Silenciar</span>'; };
      $('#speed', root).onchange = (e) => { const s = +e.target.value; video.playbackRate = s * m.rate; store.set('velocidad', s); };
      $('#btn-full', root).onclick = () => { const s = $('#stage', root); document.fullscreenElement ? document.exitFullscreen() : s.requestFullscreen().catch(() => { }); };
      document.onfullscreenchange = () => { const b = $('#btn-full', root); if (b) b.innerHTML = ico(document.fullscreenElement ? 'minimize' : 'maximize', 17) + '<span class="sr">Pantalla completa</span>'; };
      $('#btn-clip', root).onclick = () => clipMark();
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
        if (typing()) return;
        if (ev.code === 'Space') { ev.preventDefault(); playBtn.click(); }
        else if (ev.key === 'ArrowLeft' && document.activeElement !== tl) seekG(gNow() - 5);
        else if (ev.key === 'ArrowRight' && document.activeElement !== tl) seekG(gNow() + 5);
        else if (ev.key === 'i' || ev.key === 'I') clipMark('in');
        else if (ev.key === 'o' || ev.key === 'O') clipMark('out');
        else if (ev.key === 'Escape' && drawing) stopDrawing();
      };
      document.addEventListener('keydown', keyHandler);
      timer = setInterval(() => { if (video && !video.paused) store.set('pos:' + m.carpeta, video.currentTime); }, 5000);
      update();
      const want = store.get('abrirClip', null);
      if (want && want.carpeta === m.carpeta) {
        store.set('abrirClip', null);
        const n = m.notas.find(x => x.id === want.id);
        if (n) {
          openTab('notas');
          const go = () => { seekG(n.ini, true); clipEnd = n.fin; };
          if (video.readyState >= 1) go(); else video.addEventListener('loadedmetadata', () => setTimeout(go, 50), { once: true });
        }
      }
    },
    leave() {
      if (video) { try { store.set('pos:' + m.carpeta, video.currentTime); video.pause(); video.removeAttribute('src'); video.load(); } catch { } }
      if (keyHandler) document.removeEventListener('keydown', keyHandler);
      if (unsub) unsub();
      clearInterval(timer);
      if (root) root.classList.remove('full');
      if (onResize) window.removeEventListener('resize', onResize);
      onResize = null;
      video = null; root = null; keyHandler = null; drawing = null; clipIn = null; clipEnd = null; unsub = null; lastInfoKey = ''; lastTopKey = '';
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
        <span class="sp">${(p.hechizos || []).filter(Boolean).map(h => icon(DD.spellImg(h), DD.spellName(h), 'sm')).join('')}</span>
        ${p.runaClave ? icon(DD.runeImg(p.runaClave), DD.runeName(p.runaClave), 'sm round') : ''}
        <span class="names"><span>${esc(DD.champName(p.campeonId))}${p.yo ? ' <span class="dim">(tú)</span>' : ''}</span><small>${esc(p.riotId || p.nombre || '')}</small></span></span></th>
      <td class="r num">${s ? s.lvl : '—'}</td>
      <td class="r num">${s ? `${s.k} / ${s.d} / ${s.a}` : '—'}</td>
      <td class="r num">${s ? s.cs : '—'}</td>
      <td><span class="items">${items.map(id => itemIcon(id)).join('')}</span></td>
      <td class="r num">${dmg != null ? kfmt(dmg) : '—'}</td>
      <td class="r num">${gold != null ? kfmt(gold) : '—'}</td>
      <td class="r num">${vision != null ? num(vision) : '—'}</td>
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
    return last && last.p && last.p[p.i] ? Game.slotItems(last.p[p.i].it) : [];
  }
  function table(m, team, title, color, last) {
    const ps = m.players.filter(p => p.equipo === team);
    return `<div class="team-h"><span class="dotk" style="background:${color}"></span>${title}</div>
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
      if (!carpeta) { root.innerHTML = `<div class="empty"><span class="e-ico">${ico('square-play', 26)}</span><h2>Elige una partida</h2><p>Abre una partida desde tu biblioteca para verla aquí.</p><div class="e-acts"><a class="btn primary" href="#/biblioteca">${ico('library-big', 16)}Ir a tus partidas</a></div></div>`; return; }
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

      const res = m.result === 'Victoria' ? ' <span class="res win">Victoria</span>' : m.result === 'Derrota' ? ' <span class="res loss">Derrota</span>' : '';
      const resR = m.result === 'Victoria' ? ' <span class="res loss">Derrota</span>' : m.result === 'Derrota' ? ' <span class="res win">Victoria</span>' : '';
      const lastG = exactGold ? m.gold.series[m.gold.series.length - 1] : null;
      root.innerHTML = `${matchHeader(m)}
        <div class="stat-strip">
          <div class="stat"><span class="v">${dmg != null ? num(dmg) : '—'}</span><span class="k">Daño a campeones</span><span class="s">${dmg != null ? num(dmg / mins) + ' por minuto' : 'Llega del cliente al acabar'}</span></div>
          <div class="stat"><span class="v">${gold != null ? num(gold) : '—'}</span><span class="k">Oro</span><span class="s">${gold != null ? num(gold / mins) + ' por minuto' : 'Llega del cliente al acabar'}</span></div>
          <div class="stat"><span class="v">${me && teamKills ? num((me.k + me.a) / teamKills * 100) + ' %' : '—'}</span><span class="k">Participación en asesinatos</span><span class="s">${me ? `${me.k + me.a} de ${teamKills}` : ''}</span></div>
          <div class="stat"><span class="v">${vision != null ? num(vision, 0) : '—'}</span><span class="k">Visión</span><span class="s">${vision != null ? num(vision / mins, 1) + ' por minuto' : ''}</span></div>
          <div class="stat"><span class="v">${me ? me.cs : '—'}</span><span class="k">Súbditos</span><span class="s">${me ? num(me.cs / mins, 1) + ' por minuto' : ''}</span></div>
        </div>
        <div class="watch">
          <div class="col-main">
            ${exactGold ? `<section><div class="section-head"><h2>Oro de cada equipo</h2>
              <span class="legend" style="margin:0"><span><span class="dot" style="background:var(--ally)"></span>Tu equipo <span class="num">${kfmt(lastG.a)}</span></span><span><span class="dot" style="background:var(--enemy)"></span>Rivales <span class="num">${kfmt(lastG.b)}</span></span></span></div>${teamGoldChart(m)}</section>` : ''}
            <section>
              <h2 style="margin-bottom:14px">Marcador</h2>
              ${table(m, m.myTeam, 'Tu equipo' + res, 'var(--ally)', last)}
              ${table(m, m.myTeam === 'ORDER' ? 'CHAOS' : 'ORDER', 'Rivales' + resR, 'var(--enemy)', last)}
            </section>
          </div>
          <aside class="col-side">
            ${dmgAll.length ? `<section><h2 style="margin-bottom:14px">Daño a campeones</h2><div class="bars">${dmgAll.sort((a, b) => b.v - a.v).map(x => `
              <div class="bar"><span class="n">${esc(DD.champName(x.p.campeonId))}${x.p.yo ? ' (tú)' : ''}</span><span class="track"><span style="width:${(x.v / maxDmg * 100).toFixed(1)}%;background:${x.p.equipo === m.myTeam ? 'var(--ally)' : 'var(--enemy)'}"></span></span><span class="v">${kfmt(x.v)}</span></div>`).join('')}</div></section>` : ''}
            <section><h2 style="margin-bottom:14px">Orden de habilidades</h2>
              ${order.length ? `<div class="skills">${order.map((k, i) => `<span class="skill">${abil && abil[k] ? `<img class="ico" src="${esc(abil[k].img)}" alt="${'QWER'[k]}: ${esc(abil[k].name)}" title="${'QWER'[k]}: ${esc(abil[k].name)}">` : `<b>${'QWER'[k]}</b>`}<span>${i + 1}</span></span>`).join('')}</div>` : '<p class="dim">Sin datos.</p>'}
            </section>
            <section><h2 style="margin-bottom:14px">Objetos comprados</h2>
              ${buys.length ? `<div class="buys">${buys.map(b => `<div class="buy">${itemIcon(b.id, '')}<span class="n">${esc(DD.itemName(b.id))}</span><span class="num">${clock(b.g)}</span></div>`).join('')}</div>` : '<p class="dim">Sin datos.</p>'}
            </section>
          </aside>
        </div>`;
    }
  };

  function teamGoldChart(m) {
    const S = m.gold.series;
    const W = 1000, H = 210, X0 = 0, X1 = 1000, Y0 = 10, Y1 = 186;
    const top = Math.max(1, ...S.map(s => Math.max(s.a, s.b)));
    const x = g => X0 + g / Math.max(1, m.dur) * (X1 - X0);
    const y = v => Y1 - v / top * (Y1 - Y0);
    const line = (k, c) => `<polyline fill="none" style="stroke:${c}" stroke-width="2" stroke-linejoin="round" vector-effect="non-scaling-stroke" points="${S.map(s => `${x(s.g).toFixed(1)},${y(s[k]).toFixed(1)}`).join(' ')}"/>`;
    const grid = [0.25, 0.5, 0.75, 1].map(f => `<line x1="${X0}" y1="${y(top * f)}" x2="${X1}" y2="${y(top * f)}" stroke="rgba(255,255,255,.06)"/>`).join('');
    return `<svg viewBox="0 0 ${W} ${H}" style="width:100%;height:auto;display:block" role="img" aria-label="Oro de cada equipo a lo largo de la partida">
      ${grid}<line x1="${X0}" y1="${Y1}" x2="${X1}" y2="${Y1}" stroke="rgba(255,255,255,.14)"/>${line('b', 'var(--enemy)')}${line('a', 'var(--ally)')}
      <text x="${X0}" y="${H - 2}" style="fill:var(--fog)" font-size="12" font-family="Geist, sans-serif">0:00</text><text x="${X1}" y="${H - 2}" style="fill:var(--fog)" font-size="12" text-anchor="end" font-family="Geist, sans-serif">${clock(m.dur)}</text></svg>`;
  }
})();
