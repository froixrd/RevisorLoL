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
      buys: client ? client.buys : null, skills: client ? client.skills : null, fromClient: !!client,
      queue: (partida && partida.queueId) || d.cola || null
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

// ---- Datos finales de cada jugador, nota de la partida y radar (panel "Estadísticas") ----
const QUEUES = { 400: 'Normal (reclutamiento)', 420: 'Clasificatoria solo/dúo', 430: 'Normal', 440: 'Clasificatoria flexible', 450: 'ARAM', 480: 'Partida rápida', 490: 'Partida rápida', 700: 'Clash', 900: 'URF', 1700: 'Arena', 1710: 'Arena', 1900: 'URF' };
const POS_SHORT = { TOP: 'Superior', JUNGLE: 'Jungla', MIDDLE: 'Central', BOTTOM: 'Inferior', UTILITY: 'Apoyo' };
// Reloj como en Ascent: 0:07, 15:25, 1:02:03
const mclock = (s) => {
  s = Math.max(0, Math.floor(s || 0));
  const h = Math.floor(s / 3600), mm = Math.floor((s % 3600) / 60), ss = s % 60;
  return (h ? h + ':' + String(mm).padStart(2, '0') : String(mm)) + ':' + String(ss).padStart(2, '0');
};

function finalItemsOf(m, p) {
  const fin = m.d.final && Array.isArray(m.d.final.allPlayers) ? m.d.final.allPlayers[p.i] : null;
  if (fin && Array.isArray(fin.items)) {
    const slots = Array(7).fill(0);
    for (const it of fin.items) if (it.slot >= 0 && it.slot < 7) slots[it.slot] = it.itemID;
    return slots;
  }
  const last = Game.snapAt(m, m.dur);
  return last && last.p && last.p[p.i] ? Game.slotItems(last.p[p.i].it) : Array(7).fill(0);
}

function finalStats(m) {
  const last = Game.snapAt(m, m.dur);
  const kills = {};
  m.players.forEach(p => { const s = last && last.p ? last.p[p.i] : null; kills[p.equipo] = (kills[p.equipo] || 0) + (s ? s.k : 0); });
  const pick = (...v) => { for (const x of v) if (x != null && !isNaN(x)) return +x; return null; };
  return m.players.map(p => {
    const s = last && last.p ? last.p[p.i] : null;
    const st = p.lcu || {}, eog = p.eog || {};
    const tk = kills[p.equipo] || 0;
    return {
      k: s ? s.k : 0, d: s ? s.d : 0, a: s ? s.a : 0, lvl: s ? s.lvl : 0,
      cs: pick(s ? s.cs : null, st.totalMinionsKilled != null ? (st.totalMinionsKilled || 0) + (st.neutralMinionsKilled || 0) : null),
      kda: s ? (s.k + s.a) / Math.max(1, s.d) : null,
      kp: s && tk ? (s.k + s.a) / tk : null,
      dmg: pick(st.totalDamageDealtToChampions, eog.TOTAL_DAMAGE_DEALT_TO_CHAMPIONS),
      taken: pick(st.totalDamageTaken, eog.TOTAL_DAMAGE_TAKEN),
      gold: pick(st.goldEarned, eog.GOLD_EARNED, s && DD.hasItems() ? Game.itemsGold(s.it) : null),
      vision: pick(st.visionScore, eog.VISION_SCORE, s ? s.w : null),
      items: finalItemsOf(m, p)
    };
  });
}

// Nota de 0 a 10: cada estadística comparada con la mejor de la partida, y la media.
function matchScore(fs, i) {
  const r = [];
  for (const k of ['kda', 'kp', 'dmg', 'gold', 'vision', 'cs']) {
    const v = fs[i][k];
    if (v == null) continue;
    const max = Math.max(0, ...fs.map(x => x[k] || 0));
    if (max > 0) r.push(Math.min(1, v / max));
  }
  if (r.length < 3) return null;
  return Math.round(10 * r.reduce((a, b) => a + b, 0) / r.length * 10) / 10;
}

function scoreRing(v) {
  const r = 20, c = 2 * Math.PI * r, f = v == null ? 0 : Math.max(0, Math.min(1, v / 10));
  return `<span class="score" title="Nota de la partida, de 0 a 10: tu KDA, participación, daño, oro, visión y súbditos comparados con el mejor de la partida en cada uno">
    <svg width="50" height="50" viewBox="0 0 50 50" aria-hidden="true"><circle cx="25" cy="25" r="${r}" style="fill:none;stroke:var(--slate-2);stroke-width:3.5"/>
    <circle cx="25" cy="25" r="${r}" style="fill:none;stroke:var(--teal);stroke-width:3.5;stroke-linecap:round" stroke-dasharray="${(c * f).toFixed(1)} ${c.toFixed(1)}" transform="rotate(-90 25 25)"/></svg>
    <b class="num">${v == null ? '—' : num(v, 1)}</b></span>`;
}

function radarSvg(fs, i) {
  const axes = [['Daño', 'dmg'], ['Recibido', 'taken'], ['Oro', 'gold'], ['Visión', 'vision'], ['CS', 'cs']];
  const vals = axes.map(([, k]) => { const v = fs[i][k]; const max = Math.max(0, ...fs.map(x => x[k] || 0)); return v == null || !max ? null : v / max; });
  if (vals.filter(v => v != null).length < 3) return '';
  const cx = 160, cy = 104, R = 66;
  const pt = (k, r) => { const a = -Math.PI / 2 + k * 2 * Math.PI / 5; return [cx + Math.cos(a) * R * r, cy + Math.sin(a) * R * r]; };
  const poly = (r) => axes.map((_, k) => pt(k, r).map(n => n.toFixed(1)).join(',')).join(' ');
  const grid = [1, 0.66, 0.33].map(r => `<polygon points="${poly(r)}" style="fill:none;stroke:rgba(var(--chalk-rgb),.10)"/>`).join('');
  const spokes = axes.map((_, k) => { const [x, y] = pt(k, 1); return `<line x1="${cx}" y1="${cy}" x2="${x.toFixed(1)}" y2="${y.toFixed(1)}" style="stroke:rgba(var(--chalk-rgb),.08)"/>`; }).join('');
  const data = axes.map((_, k) => pt(k, Math.max(0.05, vals[k] || 0)).map(n => n.toFixed(1)).join(',')).join(' ');
  const fmt = (k, v) => v == null ? 'sin datos' : k === 'vision' || k === 'cs' ? num(v) : kfmt(Math.round(v));
  const labels = axes.map(([l, k], n) => {
    const [x, y0] = pt(n, 1.2);
    const y = y0 + (y0 > cy + 10 ? 12 : y0 < cy - 10 ? -2 : 4);
    const anchor = Math.abs(x - cx) < 4 ? 'middle' : x > cx ? 'start' : 'end';
    const best = Math.max(0, ...fs.map(f => f[k] || 0));
    return `<text x="${x.toFixed(1)}" y="${y.toFixed(1)}" text-anchor="${anchor}" style="fill:${vals[n] == null ? 'var(--fog-2)' : 'var(--fog)'}" font-size="12.5"><title>${l}: ${fmt(k, fs[i][k])} (el mejor de la partida: ${fmt(k, best)})</title>${l}</text>`;
  }).join('');
  return `<svg viewBox="0 0 320 210" role="img" aria-label="Radar: daño, daño recibido, oro, visión y súbditos comparados con el mejor de la partida">
    ${grid}${spokes}<polygon points="${data}" style="fill:rgba(var(--accent-rgb),.30);stroke:var(--accent-hi);stroke-width:1.8;stroke-linejoin:round"/>${labels}</svg>`;
}

// ======================================================================
//  Vista "Ver partida" al estilo Ascent: vídeo con marcas y barra, gráfica
//  debajo y, a la derecha, estadísticas, eventos y clips.
// ======================================================================
app.views.partida = (() => {
  let m = null, root = null, video = null, timer = null, keyHandler = null, unsub = null, vg = 0, onResize = null;
  let tab = store.get('pvTab2', 'stats'), evFilter = store.get('evFiltro2', 'todos'), follow = store.get('seguir', true);
  let sbMode = store.get('pvSb', 'final'), metric = store.get('pvMetrica', 'oro');
  let clipIn = null, clipEnd = null, drawing = null, curItem = -1, lastInfoKey = '', items = [], FS = [], CH = null, summary = null, lastSec = -1;
  const SPEEDS = [0.25, 0.5, 1, 1.5, 2, 5], LANE_END = 14 * 60;
  const POSN = { TOP: 'Línea superior', JUNGLE: 'Jungla', MIDDLE: 'Línea central', BOTTOM: 'Tirador', UTILITY: 'Apoyo' };
  const DRAKE_COLOR = { Fire: '#FF7A45', Water: '#4FC3F7', Earth: '#C49A6C', Air: '#B8D8F0', Hextech: '#5EC8D8', Chemtech: '#9BD84E', Elder: '#E5C060' };
  const ME_ICON = { k: 'swords', a: 'hand', d: 'skull' };
  const ME_NAME = { k: 'Asesinato', a: 'Asistencia', d: 'Muerte' };
  const METRICS = [['oro', 'Oro'], ['equipos', 'Oro de equipos'], ['cs', 'Súbditos'], ['nivel', 'Nivel']];
  const pct = (g) => (Math.min(m.dur, Math.max(0, g)) / Math.max(1, m.dur) * 100).toFixed(3) + '%';
  const teamColor = (t) => t === 'ally' ? 'var(--ally)' : t === 'enemy' ? 'var(--enemy)' : 'var(--fog)';
  const champ = (i, cls = 'sm') => i == null || !m.players[i] ? '' : champIcon(m.players[i].campeonId, cls + (m.players[i].equipo === m.myTeam ? '' : ' en'));
  const titleOf = () => m.summary.titulo || (DD.champName(m.me.campeonId) + (m.rival ? ' vs ' + DD.champName(m.rival.campeonId) : ''));

  // Sin vídeo, la barra mueve igualmente el marcador y los eventos.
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
      if (inFight.has(e) || e.kind === 'fase' || e.label === 'Empieza la partida' || e.label === 'Salen los súbditos') continue;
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
  // Icono de cada fila: qué pasó y para quién.
  function tileOf(x) {
    if (x.type === 'fight') return { cls: 'fight', svg: ico('swords', 16) };
    const e = x.e;
    if (e.ck) {
      if (e.vi === m.me.i) return { cls: 'death', svg: ico('skull', 16) };
      if (e.ki === m.me.i) return { cls: 'kill', svg: ico('swords', 16) };
      if ((e.as || []).includes(m.me.i)) return { cls: 'assist', svg: ico('hand', 16) };
      const ours = e.ki != null && m.players[e.ki] && m.players[e.ki].equipo === m.myTeam;
      return { cls: ours ? 'tkill' : 'tdeath', svg: ico(ours ? 'swords' : 'skull', 15) };
    }
    if (e.obj) {
      const st = e.obj === 'dragon' && DRAKE_COLOR[e.dtype] ? ` style="--tc:${DRAKE_COLOR[e.dtype]}"` : '';
      return { cls: 'obj ' + e.team, svg: objIco(e.obj, 18), st };
    }
    if (e.kind === 'asesinato') return { cls: 'kill', svg: ico('swords', 16) };
    if (e.kind === 'kill') return { cls: 'tdeath', svg: ico('swords', 15) };
    if (e.kind === 'pelea') return { cls: 'fight', svg: ico('swords', 16) };
    if (e.kind === 'muerte') return { cls: 'death', svg: ico('skull', 16) };
    if (e.kind === 'fin') return { cls: m.result === 'Derrota' ? 'death' : 'kill', svg: ico(m.result === 'Derrota' ? 'circle-alert' : 'star', 16), big: true };
    return { cls: 'sys', svg: '<span class="evr-dot"></span>' };
  }
  function itemHtml(x) {
    const tl = tileOf(x);
    if (x.type === 'fight') {
      const f = x.f;
      return `<button class="evr" data-it="${x.id}">
        <span class="evr-t num">${mclock(f.a)}</span><span class="evr-ic fight">${tl.svg}</span>
        <span class="evr-b"><span class="evr-l">${esc(f.label)} <span class="evr-score num"><span class="pos">${f.won}</span>–<span class="neg">${f.lost}</span></span></span>
          <span class="evr-s">${f.mine ? `Tú <span class="num">${f.me.k}/${f.me.d}/${f.me.a}</span>` : 'Sin ti'}${f.obj ? ` · <span style="color:${teamColor(f.obj.team)}">${esc(f.obj.label)}</span>` : ''}</span>
          <span class="evr-vs">${f.ally.map(i => champ(i)).join('')}<span class="evr-x">vs</span>${f.enemy.map(i => champ(i)).join('')}</span></span>
        <span></span></button>`;
    }
    const e = x.e;
    const sys = tl.cls === 'sys';
    const icons = e.ck ? `${champ(e.ki)}${e.ki != null && e.vi != null ? `<span class="evr-arrow">${ico('chevron-right', 12)}</span>` : ''}${champ(e.vi)}` : '';
    return `<button class="evr ${sys ? 'sys' : ''} ${x.mine || tl.cls === 'kill' || tl.cls === 'death' || tl.cls === 'assist' ? 'mine' : 'other'}" data-it="${x.id}" title="${esc(e.kindLabel)}">
      <span class="evr-t num">${mclock(e.g)}</span><span class="evr-ic ${tl.cls}"${tl.st || ''}>${tl.svg}</span>
      <span class="evr-b"><span class="evr-l">${esc(e.label)}</span>${e.place && !sys ? `<span class="evr-s">${esc(e.place)}</span>` : ''}</span>
      <span class="evr-who">${icons}</span></button>`;
  }
  function renderEvents() {
    const list = $('#ev-list', root);
    const counts = {};
    for (const x of items) counts[x.cat] = (counts[x.cat] || 0) + 1;
    $('#ev-filters', root).innerHTML = FILTERS.map(([k, n]) =>
      `<button data-evf="${k}" class="${evFilter === k ? 'on' : ''}">${n}${k === 'todos' ? '' : ` <span class="num">${counts[k] || 0}</span>`}</button>`).join('');
    const groups = [
      ['lineas', 'Fase de líneas', 0, LANE_END, '0:00–14:00'],
      ['medio', 'Medio juego', LANE_END, 25 * 60, '14:00–25:00'], ['final', 'Final', 25 * 60, Infinity, 'desde 25:00']];
    const closed = store.get('fasesPlegadas', []);
    let html = '';
    for (const [key, name, a, b, sub] of groups) {
      if (a >= m.dur) continue;
      const its = items.filter(x => x.g >= a && x.g < b && passes(x));
      const all = items.filter(x => x.g >= a && x.g < b);
      const cnt = (cat) => all.filter(x => x.cat === cat).length;
      const k = all.filter(x => x.type === 'ev' && x.e.ck && x.e.ki === m.me.i).length;
      const d = all.filter(x => x.type === 'ev' && x.e.ck && x.e.vi === m.me.i).length;
      const as = all.filter(x => x.type === 'ev' && x.e.ck && (x.e.as || []).includes(m.me.i)).length;
      const isClosed = closed.includes(key);
      html += `<section class="evg ${isClosed ? 'closed' : ''}" data-phase="${key}">
        <button class="evg-h" data-fold="${key}" aria-expanded="${!isClosed}">
          <span class="evg-chev">${ico('chevron-down', 15)}</span><b>${name}</b><span class="evg-s">${sub}</span>
          <span class="evg-sum">
            <span title="Tu KDA en esta fase" class="num">${k}/${d}/${as}</span>
            ${cnt('objetivos') ? `<span title="Objetivos">${objIco('dragon', 12)}<span class="num">${cnt('objetivos')}</span></span>` : ''}
            ${cnt('peleas') ? `<span title="Peleas">${ico('swords', 12)}<span class="num">${cnt('peleas')}</span></span>` : ''}
          </span>
        </button>
        <div class="evg-body">${its.length ? its.map(itemHtml).join('') : '<p class="ev-none">Nada en esta fase con este filtro.</p>'}</div></section>`;
    }
    list.innerHTML = html;
    curItem = -1;
  }

  // ---------- Estadísticas: tu tarjeta, el radar y el marcador ----------
  function renderStats() {
    const box = $('#stats', root);
    const i = m.me.i, f = FS[i] || {};
    const [gn, tag] = String(m.me.riotId || m.me.nombre || '').split('#');
    const sub = [DD.champName(m.me.campeonId), POS_SHORT[m.me.posicion], QUEUES[m.queue] || modo(m.mode)].filter(Boolean);
    const radar = FS.length ? radarSvg(FS, i) : '';
    box.innerHTML = `<div class="st-card">
        <div class="st-who">
          <span class="st-champ">${champIcon(m.me.campeonId)}<span class="lvl num">${f.lvl || ''}</span></span>
          <span class="st-name"><b>${esc(gn || DD.champName(m.me.campeonId))}${tag ? `<span class="rtag">#${esc(tag)}</span>` : ''}</b><small>${sub.map(esc).join(' · ')}</small></span>
          ${scoreRing(FS.length ? matchScore(FS, i) : null)}
        </div>
        <dl class="st-kpis">
          <div><dt>CS</dt><dd class="num">${f.cs != null ? num(f.cs) : '—'}</dd></div>
          <div><dt>Oro</dt><dd class="num">${f.gold != null ? kfmt(Math.round(f.gold)) : '—'}</dd></div>
          <div><dt>KP</dt><dd class="num">${f.kp != null ? Math.round(f.kp * 100) + '%' : '—'}</dd></div>
          <div><dt>Visión</dt><dd class="num">${f.vision != null ? num(f.vision) : '—'}</dd></div>
        </dl>
        ${radar ? `<div class="st-radar">${radar}<span class="st-info" title="Cada punta compara tu partida con la mejor de los diez jugadores en esa estadística.">${ico('info', 15)}</span></div>` : ''}
      </div>
      <div class="sb-tools"><span class="seg" role="group" aria-label="Qué marcador ver">
        <button data-sbm="final" class="${sbMode === 'final' ? 'on' : ''}">Final</button><button data-sbm="video" class="${sbMode === 'video' ? 'on' : ''}">En el vídeo <span class="num" id="sb-t"></span></button></span></div>
      <div id="sb"></div>`;
    renderBoard(true);
  }

  function renderBoard(force) {
    const box = $('#sb', root);
    if (!box || box.closest('.hidden')) return;
    const live = sbMode === 'video';
    const gv = gNow(), g = live ? gv : m.dur;
    const t = $('#sb-t', root);
    if (t) t.textContent = mclock(gv);
    const snap = Game.snapAt(m, g);
    const key = sbMode + ':' + (snap ? snap.g : -1) + ':' + (live ? Math.floor(g / 5) : 0);
    if (!force && key === lastInfoKey) return;
    lastInfoKey = key;
    const obj = Game.objectivesAt(m, g);
    const hasDmg = !live && FS.some(x => x.dmg != null);
    const head = hasDmg ? 'Daño' : 'Oro';
    const vals = m.players.map(p => live ? Game.goldOfAt(m, p.i, g) : hasDmg ? FS[p.i].dmg : FS[p.i].gold);
    const max = Math.max(1, ...vals.filter(v => v != null));
    const row = (p) => {
      const s = live ? (snap && snap.p ? snap.p[p.i] : null) : FS[p.i];
      const its = live ? Game.slotItems(s ? s.it : []) : (FS[p.i] || {}).items || [];
      const v = vals[p.i];
      const name = String(p.riotId || p.nombre || '').split('#')[0] || DD.champName(p.campeonId);
      return `<div class="sb-row ${p.yo ? 'me' : ''}">
        <span class="sb-champ">${champIcon(p.campeonId)}<span class="lvl num">${s ? s.lvl || '' : ''}</span></span>
        <span class="sb-sp">${(p.hechizos || []).filter(Boolean).slice(0, 2).map(h => icon(DD.spellImg(h), DD.spellName(h), 'xs')).join('')}</span>
        <span class="sb-name"><b title="${esc(DD.champName(p.campeonId))}">${esc(name)}</b><span class="sb-items">${Array.from({ length: 7 }, (_, k) => its[k] ? itemIcon(its[k], 'it') : '<span class="ico it"></span>').join('')}</span></span>
        <span class="sb-kda num">${s ? `${s.k}/${s.d}/${s.a}` : '—'}</span>
        <span class="sb-val"><span class="num">${v != null ? kfmt(Math.round(v)) : '—'}</span><span class="sb-bar"><span style="width:${v != null ? Math.max(4, v / max * 100).toFixed(1) : 0}%"></span></span></span>
      </div>`;
    };
    const team = (side) => {
      const ps = m.players.filter(p => (p.equipo === m.myTeam) === (side === 'ally'));
      if (!ps.length) return '';
      const res = side === 'ally' ? m.result : m.result === 'Victoria' ? 'Derrota' : m.result === 'Derrota' ? 'Victoria' : null;
      const color = res === 'Victoria' ? 'ally' : res === 'Derrota' ? 'enemy' : side;
      const o = obj[side];
      const cnt = [['tower', o.towers, 'Torres'], ['dragon', o.drakes.length, 'Dragones'], ['baron', o.baron, 'Barones'], ['grubs', o.grubs, 'Larvas'], ['herald', o.herald, 'Heraldos']];
      return `<div class="sb-team">
        <div class="sb-h"><b class="${color}">${esc(res || (side === 'ally' ? 'Tu equipo' : 'Rivales'))}</b>
          <span class="sb-obj">${cnt.map(([ic, n, tt]) => `<span title="${tt}">${objIco(ic, 14)}<span class="num">${n}</span></span>`).join('')}</span></div>
        <div class="sb-cols"><span>Jugador</span><span>K/D/A</span><span>${live ? 'Oro' : head}</span></div>
        ${ps.map(row).join('')}
      </div>`;
    };
    box.innerHTML = team('ally') + team('enemy') + (live && !m.gold.exact ? '<p class="sb-note">El oro es el valor de los objetos de cada uno.</p>' : '');
  }

  function renderNotes(editing) {
    const box = $('#notes', root);
    const sorted = m.notas.slice().sort((a, b) => a.ini - b.ini);
    box.innerHTML = (editing ? `<div class="note-editor">
        <span class="num">${mclock(editing.ini)}${editing.fin != null ? ' – ' + mclock(editing.fin) : ''}</span>
        ${editing.dibujo ? `<img src="${editing.dibujo}" alt="Dibujo" style="max-width:100%;border-radius:6px">` : ''}
        <label class="sr" for="note-text">Texto de la nota</label>
        <textarea id="note-text" placeholder="¿Qué pasó aquí? ¿Qué harías distinto?">${esc(editing.texto || '')}</textarea>
        <div style="display:flex;gap:8px"><button class="btn primary" id="note-save">Guardar nota</button><button class="btn ghost" id="note-cancel">Cancelar</button></div>
      </div>` : `<button class="btn note-new" id="note-new">${ico('plus', 16)}Nota en <span class="num" id="note-new-t">${mclock(gNow())}</span></button>`) +
      (sorted.length ? sorted.map(n => {
        const isClip = n.fin != null;
        const kind = isClip ? ({ f8: 'Tecla', auto: 'Automático' }[n.tipo] || 'Clip') : n.dibujo ? 'Dibujo' : 'Nota';
        return `<button class="note ${isClip ? 'is-clip' : ''}" data-note="${esc(n.id)}">
          <span class="meta"><span><span class="kind ${isClip ? 'clip' : ''}">${isClip ? ico('scissors', 12) : ''}${kind}</span> <span class="num">${mclock(n.ini)}${isClip ? ' – ' + mclock(n.fin) : ''}</span></span>
            <span class="note-acts">${isClip && m.video ? `<span class="exp" data-expnote="${esc(n.id)}" role="button" tabindex="0" title="Guardar este clip como MP4">${ico('download', 14)}MP4</span>` : ''}<span class="del" data-delnote="${esc(n.id)}" role="button" tabindex="0">Borrar</span></span></span>
          ${n.titulo ? `<b class="note-t">${esc(n.titulo)}</b>` : ''}
          ${n.texto ? `<span>${esc(n.texto)}</span>` : ''}
          ${n.dibujo ? `<img src="${n.dibujo}" alt="Dibujo de la nota">` : ''}
        </button>`;
      }).join('') : (editing ? '' : `<p class="ev-none">Pausa en un momento importante y añade una nota, marca un clip (teclas I y O) o dibuja sobre el vídeo. Mientras juegas, ${esc(store.get('teclaClip', 'F8'))} guarda los últimos segundos.</p>`));
    const n = $('#tab-n', root);
    if (n) { n.textContent = m.notas.length; }
    if (editing) {
      const ta = $('#note-text', root); ta.focus();
      $('#note-save', root).onclick = async () => {
        editing.texto = ta.value.trim();
        if (!m.notas.includes(editing)) m.notas.push(editing);
        await saveNotes(); renderNotes(); renderMarks();
      };
      $('#note-cancel', root).onclick = () => renderNotes();
    } else {
      $('#note-new', root).onclick = () => { if (video) video.pause(); renderNotes({ id: 'n' + Date.now(), ini: Math.round(gNow()), texto: '' }); };
    }
  }

  function openTab(t) {
    if (!['stats', 'eventos', 'notas'].includes(t)) t = 'stats';
    tab = t; store.set('pvTab2', t);
    root.querySelectorAll('[data-tab]').forEach(b => { b.classList.toggle('on', b.dataset.tab === t); b.setAttribute('aria-selected', b.dataset.tab === t); });
    for (const k of ['stats', 'eventos', 'notas']) $('#tab-' + k, root).classList.toggle('hidden', t !== k);
    if (t === 'stats') renderBoard(true);
    if (t === 'eventos') { curItem = -1; update(); }
  }

  // ---------- Marcas sobre la barra: tus asesinatos, asistencias y muertes, y los objetivos ----------
  function cluster(list, px, width) {
    const out = [];
    for (const x of list) {
      const pos = x.g / Math.max(1, m.dur) * width;
      const last = out[out.length - 1];
      if (last && pos - last.x1 < px) { last.items.push(x); last.x1 = pos; }
      else out.push({ x0: pos, x1: pos, items: [x] });
    }
    return out;
  }
  function renderMarks() {
    const w = ($('#tl', root) || {}).clientWidth || 1000;
    const mine = [], objs = [];
    m.events.forEach((e, i) => {
      if (e.ck) {
        const t = e.vi === m.me.i ? 'd' : e.ki === m.me.i ? 'k' : (e.as || []).includes(m.me.i) ? 'a' : null;
        if (t) mine.push({ g: e.g, t, i });
      } else if (e.obj && e.team) objs.push({ g: e.g, t: e.obj, team: e.team, i });
    });
    const left = (c) => ((c.x0 + c.x1) / 2 / w * 100).toFixed(3) + '%';
    // Un círculo y un solo icono por grupo: manda lo más importante (muerte > asesinato > asistencia).
    $('#mk-me', root).innerHTML = cluster(mine, 36, w).map(c => {
      const t = ['d', 'k', 'a'].find(x => c.items.some(it => it.t === x));
      const n = c.items.filter(it => it.t === t).length;
      const label = c.items.map(it => ME_NAME[it.t]).join(', ');
      return `<button class="mk mk-${t}" data-mk="${c.items.map(x => x.i).join(',')}" style="left:${left(c)}" aria-label="${esc(label)}">${ico(ME_ICON[t], 15)}${n > 1 ? `<span class="mk-n num">${n}</span>` : ''}</button>`;
    }).join('');
    // Objetivos: también un círculo con un icono, el del objetivo más importante del grupo.
    const OBJ_RANK = ['baron', 'atakhan', 'dragon', 'herald', 'grubs', 'inhib', 'tower'];
    $('#mk-obj', root).innerHTML = cluster(objs, 30, w).map(c => {
      const top = c.items.slice().sort((x, y) => OBJ_RANK.indexOf(x.t) - OBJ_RANK.indexOf(y.t))[0];
      const n = c.items.filter(it => it.t === top.t && it.team === top.team).length;
      return `<button class="mk mko-c ${top.team}" data-mk="${c.items.map(x => x.i).join(',')}" style="left:${left(c)}" aria-label="Objetivos">${objIco(top.t, 14)}${n > 1 ? `<span class="mk-n num">${n}</span>` : ''}</button>`;
    }).join('');
    $('#seek-clips', root).innerHTML = m.notas.filter(n => n.fin != null)
      .map(n => `<span class="seek-clip" style="left:${pct(n.ini)};width:calc(${pct(n.fin)} - ${pct(n.ini)})" title="${esc(n.titulo || n.texto || 'Clip')}"></span>`).join('');
    renderChart();
  }
  function markTip(el) {
    const evs = el.dataset.mk.split(',').map(i => m.events[+i]).filter(Boolean);
    return evs.slice(0, 8).map(e => `<span class="tip-row"><span class="num dimmer">${mclock(e.g)}</span> <span>${esc(e.label)}</span>${e.ck ? `<span class="tip-ch">${champ(e.ki)}<span class="dimmer">›</span>${champ(e.vi)}</span>` : ''}</span>`).join('') +
      (evs.length > 8 ? `<span class="tip-l">y ${evs.length - 8} más</span>` : '');
  }

  // ---------- Gráfica de abajo: oro, oro de los equipos, súbditos o nivel ----------
  function chartData(k) {
    if (k === 'oro' || k === 'equipos') {
      const S = m.gold.series;
      if (S.length < 2) return null;
      if (k === 'oro') {
        const sign = v => (v > 0 ? '+' : v < 0 ? '−' : '') + kfmt(Math.abs(Math.round(v)));
        const end = S[S.length - 1].diff;
        return { label: m.gold.vsRival ? `Diferencia de oro con ${DD.champName(m.rival.campeonId)}` : 'Diferencia de oro entre equipos', zero: true,
          lines: [{ pts: S.map(s => [s.g, s.diff]), color: 'var(--teal)' }], fmt: sign, now: (v) => [sign(v[0]), `al final ${sign(end)}`] };
      }
      return { label: 'Oro de cada equipo', lines: [{ pts: S.map(s => [s.g, s.a]), color: 'var(--ally)' }, { pts: S.map(s => [s.g, s.b]), color: 'var(--enemy)' }],
        fmt: v => kfmt(Math.round(v)), now: (v) => [`${kfmt(Math.round(v[0]))}`, `rivales ${kfmt(Math.round(v[1]))}`] };
    }
    const key = k === 'cs' ? 'cs' : 'lvl';
    const series = (i) => m.snaps.filter(s => s.p && s.p[i]).map(s => [s.g, s.p[i][key] || 0]);
    const mine = series(m.me.i);
    if (mine.length < 2 || !mine.some(p => p[1] > 0)) return null;
    const lines = [{ pts: mine, color: 'var(--teal)' }];
    if (m.rival) lines.push({ pts: series(m.rival.i), color: 'var(--fog-2)', dash: true });
    const rn = m.rival ? DD.champName(m.rival.campeonId) : '';
    return { label: k === 'cs' ? 'Súbditos' : 'Nivel', lines, step: k === 'nivel', fmt: v => num(Math.round(v)),
      now: (v, g) => [num(Math.round(v[0])), m.rival ? `${rn} ${num(Math.round(v[1]))}` : k === 'cs' ? `${num(v[0] / Math.max(1, g / 60), 1)} por minuto` : ''] };
  }
  function valueAt(l, g, step) {
    const P = l.pts;
    if (!P.length) return 0;
    if (g <= P[0][0]) return P[0][1];
    for (let i = 0; i < P.length - 1; i++) {
      const a = P[i], b = P[i + 1];
      if (g < b[0]) return step || b[0] === a[0] ? a[1] : a[1] + (b[1] - a[1]) * (g - a[0]) / (b[0] - a[0]);
    }
    return P[P.length - 1][1];
  }
  function renderChart() {
    const panel = $('#pv-chart', root), plot = $('#ch-plot', root), sel = $('#ch-metric', root);
    const opts = METRICS.filter(([k]) => chartData(k));
    if (!opts.length) { panel.classList.add('hidden'); CH = null; return; }
    if (!opts.some(([k]) => k === metric)) metric = opts[0][0];
    sel.innerHTML = opts.map(([k, n]) => `<option value="${k}" ${k === metric ? 'selected' : ''}>${n}</option>`).join('');
    CH = chartData(metric);
    $('#ch-label', root).textContent = CH.label;
    let lo = Infinity, hi = -Infinity;
    for (const l of CH.lines) for (const [, v] of l.pts) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
    if (CH.zero) { const a = Math.max(Math.abs(lo), Math.abs(hi), 300) * 1.1; lo = -a; hi = a; }
    else { lo = 0; hi = Math.max(1, hi * 1.08); }
    const W = 1000, H = 100, X = g => (g / Math.max(1, m.dur) * W).toFixed(1), Y = v => (H - (v - lo) / (hi - lo) * H).toFixed(1);
    const path = (l) => {
      let d = '', prev = null;
      for (const [g, v] of l.pts) {
        if (prev && CH.step) d += ` L${X(g)},${Y(prev[1])}`;
        d += (d ? ' L' : 'M') + `${X(g)},${Y(v)}`; prev = [g, v];
      }
      return d;
    };
    const first = CH.lines[0], base = CH.zero ? Y(0) : Y(lo);
    const p0 = path(first), area = `${p0} L${X(first.pts[first.pts.length - 1][0])},${base} L${X(first.pts[0][0])},${base} Z`;
    let svg = `<defs><linearGradient id="chg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" style="stop-color:var(--teal);stop-opacity:.32"/><stop offset="1" style="stop-color:var(--teal);stop-opacity:0"/></linearGradient>
      <clipPath id="ch-up"><rect x="0" y="0" width="${W}" height="${base}"/></clipPath><clipPath id="ch-dn"><rect x="0" y="${base}" width="${W}" height="${H}"/></clipPath></defs>`;
    if (CH.zero) {
      svg += `<path d="${area}" fill="url(#chg)" clip-path="url(#ch-up)"/><path d="${area}" style="fill:var(--enemy);fill-opacity:.14" clip-path="url(#ch-dn)"/>
        <line x1="0" y1="${base}" x2="${W}" y2="${base}" style="stroke:rgba(var(--chalk-rgb),.18)" stroke-dasharray="4 4" vector-effect="non-scaling-stroke"/>
        <path d="${p0}" fill="none" style="stroke:var(--teal)" stroke-width="1.8" vector-effect="non-scaling-stroke" clip-path="url(#ch-up)"/>
        <path d="${p0}" fill="none" style="stroke:var(--enemy)" stroke-width="1.8" vector-effect="non-scaling-stroke" clip-path="url(#ch-dn)"/>`;
    } else {
      if (CH.lines.length === 1 || first.color === 'var(--teal)') svg += `<path d="${area}" fill="url(#chg)"/>`;
      svg += CH.lines.slice().reverse().map(l => `<path d="${path(l)}" fill="none" style="stroke:${l.color}" stroke-width="1.8" ${l.dash ? 'stroke-dasharray="5 4"' : ''} vector-effect="non-scaling-stroke"/>`).join('');
    }
    const xs = [];
    for (let t = 300; t < m.dur - 60; t += m.dur > 2700 ? 600 : 300) xs.push(`<span class="ch-x num" style="left:${pct(t)}">${mclock(t)}</span>`);
    plot.innerHTML = `<div class="ch-area" id="ch-area"><svg class="ch-svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true">${svg}</svg>${xs.join('')}
      <div class="ch-line" id="ch-line"></div><div class="ch-hover hidden" id="ch-hover"><span></span></div></div>
      <span class="ch-y num">${esc(CH.fmt(hi))}</span>${CH.zero ? `<span class="ch-y lo num">${esc(CH.fmt(lo))}</span>` : ''}`;
    lastSec = -1;
    chartNow(gNow());
  }
  function chartNow(g) {
    if (!CH) return;
    const v = CH.lines.map(l => valueAt(l, g, CH.step));
    const [a, b] = CH.now(v, g);
    $('#ch-now', root).textContent = a;
    $('#ch-sub', root).textContent = b || '';
    const line = $('#ch-line', root);
    if (line) line.style.left = pct(g);
  }

  // ---------- Resumen: reproduce solo tus momentos, saltando de uno a otro ----------
  function summaryWindows() {
    const w = [];
    for (const e of m.events) {
      if (e.ck) {
        if (e.vi === m.me.i) w.push([e.g - 12, e.g + 3]);
        else if (e.ki === m.me.i) w.push([e.g - 10, e.g + 3]);
        else if ((e.as || []).includes(m.me.i)) w.push([e.g - 8, e.g + 3]);
      } else if (e.obj && e.obj !== 'tower' && e.obj !== 'inhib') w.push([e.g - 12, e.g + 4]);
    }
    for (const n of m.notas) if (n.fin != null) w.push([n.ini, n.fin]);
    w.sort((a, b) => a[0] - b[0]);
    const out = [];
    for (const [a0, b] of w) {
      const a = Math.max(0, a0), l = out[out.length - 1];
      if (l && a - l[1] <= 3) l[1] = Math.max(l[1], Math.min(m.dur, b)); else out.push([a, Math.min(m.dur, b)]);
    }
    return out;
  }
  function setSummary(on) {
    const b = $('#btn-sum', root);
    if (!on) { summary = null; if (b) b.classList.remove('on'); $('#seek-sum', root).innerHTML = ''; return; }
    const w = summaryWindows();
    if (!w.length) { toast('No hay momentos tuyos con los que hacer un resumen'); return; }
    summary = w; b.classList.add('on');
    $('#seek-sum', root).innerHTML = w.map(([a, z]) => `<span style="left:${pct(a)};width:calc(${pct(z)} - ${pct(a)})"></span>`).join('');
    const tot = w.reduce((t, x) => t + x[1] - x[0], 0);
    toast(`Resumen: ${w.length} momentos, unos ${Math.max(1, Math.round(tot / 60))} min. Salta solo de uno a otro.`, 3500);
    const g = gNow();
    if (!w.some(x => g >= x[0] && g < x[1])) seekG((w.find(x => x[0] > g) || w[0])[0], true);
    else if (video) video.play().catch(() => { });
  }
  function nextMoment() {
    const g = gNow();
    const list = m.events.filter(e => (e.ck && (e.ki === m.me.i || e.vi === m.me.i || (e.as || []).includes(m.me.i))) || (e.obj && e.team)).map(e => e.g);
    const n = list.find(x => x - 5 > g + 1);
    if (n == null) { toast('No hay más momentos importantes'); return; }
    seekG(Math.max(0, n - 5), true);
  }

  let jumping = false;
  function update() {
    if (!root || !m) return;
    const fill = $('#seek-fill', root);
    if (!fill) return;   // la vista aún se está montando (o es otra partida)
    const g = gNow();
    const p = pct(g);
    fill.style.width = p;
    $('#tl-head', root).style.left = p;
    $('#tl', root).setAttribute('aria-valuenow', Math.round(g));
    $('#clock', root).textContent = mclock(g);
    const sec = Math.floor(g);
    if (sec !== lastSec) { lastSec = sec; chartNow(g); }
    // Elemento actual de la lista (el último que ya ha pasado).
    let cur = -1;
    for (const x of items) { if (x.g <= g + 0.5) { if (passes(x)) cur = x.id; } else break; }
    if (cur !== curItem) {
      curItem = cur;
      root.querySelectorAll('.evr.cur').forEach(x => x.classList.remove('cur'));
      const el = root.querySelector(`[data-it="${cur}"]`);
      if (el) {
        el.classList.add('cur');
        if (follow && tab === 'eventos') el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      }
    }
    if (tab === 'stats' && sbMode === 'video') renderBoard();
    if (clipEnd != null && g >= clipEnd) { if (video) video.pause(); clipEnd = null; }
    if (summary && video && !video.paused && !jumping && !summary.some(x => g >= x[0] - 0.4 && g < x[1])) {
      const nx = summary.find(x => x[0] > g);
      if (nx) {
        jumping = true; seekG(nx[0], true); jumping = false;
        if (gNow() < nx[0] - 1) { video.pause(); setSummary(false); toast('Fin del resumen'); }   // el vídeo no llega hasta ahí
      }
      else { video.pause(); setSummary(false); toast('Fin del resumen'); }
    }
    const nn = $('#note-new-t', root);
    if (nn) nn.textContent = mclock(g);
  }

  // Sin vídeo: si es una partida de LoL con replay, se ofrece convertirla.
  function noVideo() {
    const id = m.d.idPartida;
    if (!id) return `<div class="noplay"><h2>Esta partida no tiene vídeo</h2><p>${esc(m.d.errorVideo || 'No se grabó el vídeo, pero sí los datos de la partida.')}</p></div>`;
    const busy = conv.active(id);
    return `<div class="noplay" id="noplay"><h2>${busy ? 'Convirtiendo el replay en vídeo' : 'Esta partida todavía no tiene vídeo'}</h2>
      <p>${busy ? 'LoL abrirá el replay y el programa lo grabará siguiendo a tu campeón. Puedes seguir mirando los datos mientras tanto.' :
        esc(m.d.errorVideo || 'Ya tienes sus datos: mueve la barra para ver el marcador y los eventos de cada momento. Si LoL aún guarda el replay, puedes convertirlo en vídeo.')}</p>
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
      clipIn = Math.round(gNow()); t.textContent = `Terminar clip (${mclock(clipIn)})`; b.classList.add('on');
      return;
    }
    if (clipIn == null) return;
    const end = Math.round(gNow());
    const ini = Math.min(clipIn, end), fin = Math.max(clipIn, end);
    clipIn = null; t.textContent = 'Clip'; b.classList.remove('on');
    if (fin - ini < 1) return;
    if (video) video.pause();
    openTab('notas'); renderNotes({ id: 'n' + Date.now(), ini, fin, texto: '', tipo: 'manual' });
  }

  function recordedWhen() {
    if (!m.d.creado) return '';
    const d = new Date(m.d.creado);
    if (isNaN(d)) return '';
    const day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
    const diff = Math.round((day(new Date()) - day(d)) / 86400000);
    if (diff === 0) return 'Grabada hoy';
    if (diff === 1) return 'Grabada ayer';
    return 'Grabada el ' + d.toLocaleDateString('es-ES', { day: 'numeric', month: 'short' });
  }

  return {
    async enter(r, carpeta) {
      root = r;
      if (!carpeta) { root.innerHTML = `<div class="empty"><span class="e-ico">${ico('square-play', 26)}</span><h2>Elige una partida</h2><p>Abre una partida desde tu biblioteca para verla aquí.</p><div class="e-acts"><a class="btn primary" href="#/biblioteca">${ico('library-big', 16)}Ir a tus partidas</a></div></div>`; return; }
      root.innerHTML = '<p class="dim" style="padding:28px 40px">Cargando la partida…</p>';
      m = await Game.load(carpeta);
      root.classList.add('full');
      document.body.classList.add('pv-mode');
      items = buildItems();
      FS = finalStats(m);
      let speed = store.get('velocidad', 1);
      if (!SPEEDS.includes(speed)) speed = 1;
      const mp = FS[m.me.i];
      const win = m.result === 'Victoria', loss = m.result === 'Derrota';
      const name = `${titleOf()}${m.d.creado ? ' ' + String(m.d.creado).slice(0, 10) : ''}`;
      const sideOff = store.get('pvLado', true) === false;
      const metaParts = [win || loss ? `<b class="res-t">${esc(m.result)}</b>` : '', esc(DD.champName(m.me.campeonId)),
        mp ? `<span class="num">${mp.k} / ${mp.d} / ${mp.a}</span>` : '', `<span class="num">${Math.floor(m.dur / 60)} min ${Math.round(m.dur % 60)} s</span>`,
        esc(recordedWhen()), m.summary.coleccion ? `${ico('folder-open', 13)} ${esc(m.summary.coleccion)}` : ''].filter(Boolean);
      root.innerHTML = `<div class="pv">
        <header class="pv-top">
          <a class="cbtn back" href="#/biblioteca" title="Volver a tus partidas">${ico('arrow-left', 20)}<span class="sr">Volver a tus partidas</span></a>
          <div class="pv-head">
            <div class="pv-name">
              <h1 id="pv-title">${esc(titleOf())}</h1>
              <button class="cbtn sm" id="pv-rename" title="Cambiar el nombre">${ico('pen-line', 16)}<span class="sr">Cambiar el nombre</span></button>
              <button class="cbtn sm fav-btn ${m.summary.favorito ? 'is-fav' : ''}" id="pv-fav" title="Favorita">${ico('star', 16)}<span class="sr">Favorita</span></button>
              <button class="cbtn sm" id="pv-folder" title="Mover a una carpeta">${ico('folder-open', 16)}<span class="sr">Mover a una carpeta</span></button>
              <button class="cbtn sm" id="pv-more" title="Más opciones">${ico('more-vertical', 16)}<span class="sr">Más opciones</span></button>
            </div>
            <p class="pv-meta">${metaParts.map(x => `<span>${x}</span>`).join('<span class="sep" aria-hidden="true">·</span>')}</p>
          </div>
          <div class="pv-acts">
            <button class="btn primary" id="pv-share">Compartir${ico('chevron-down', 15)}</button>
            <button class="btn" id="pv-export">${ico('external-link', 16)}Exportar${ico('chevron-down', 15)}</button>
          </div>
        </header>
        <div class="pv-body ${sideOff ? 'side-off' : ''}" id="pv-body">
          <div class="pv-left">
            <section class="pv-player" id="pv-player">
              <div class="stage" id="stage"><div class="frame" id="frame">
                ${m.video ? `<video id="video" src="${esc(m.video)}" preload="auto"></video>` : noVideo()}
                <img id="overlay" class="overlay-img hidden" alt="">
                <canvas id="canvas" class="hidden" aria-label="Zona de dibujo"></canvas>
                <div id="drawbar" class="drawbar hidden">
                  <button class="btn ghost icon sm" data-color="#FFD25A" title="Amarillo"><span class="swatch" style="background:#FFD25A"></span><span class="sr">Amarillo</span></button>
                  <button class="btn ghost icon sm" data-color="#FFFFFF" title="Blanco"><span class="swatch" style="background:#FFFFFF"></span><span class="sr">Blanco</span></button>
                  <button class="btn ghost icon sm" data-color="#3EE08A" title="Verde"><span class="swatch" style="background:#3EE08A"></span><span class="sr">Verde</span></button>
                  <button class="btn ghost icon sm" data-color="#FF5A5A" title="Rojo"><span class="swatch" style="background:#FF5A5A"></span><span class="sr">Rojo</span></button>
                  <button class="btn ghost icon sm" data-color="#A66BFF" title="Morado"><span class="swatch" style="background:#A66BFF"></span><span class="sr">Morado</span></button>
                  <button class="btn ghost sm" id="draw-clear">${ico('eraser', 15)}Borrar</button><button class="btn primary sm" id="draw-save">${ico('check', 15)}Guardar</button><button class="btn ghost sm" id="draw-cancel">Cancelar</button>
                </div>
              </div></div>
              <div class="pv-scrub" id="scrub">
                <div class="mk-row" id="mk-me"></div>
                <div class="mko-row" id="mk-obj"></div>
                <div class="seek" id="tl" role="slider" tabindex="0" aria-label="Barra de la partida" aria-valuemin="0" aria-valuemax="${Math.round(m.dur)}" aria-valuenow="0">
                  <div class="seek-track"><div class="seek-clips" id="seek-clips"></div><div class="seek-sum" id="seek-sum"></div><div class="seek-fill" id="seek-fill"></div></div>
                  <div class="seek-thumb" id="tl-head"></div>
                  <div class="tl-hover hidden" id="tl-hover"><span id="tl-hover-t"></span></div>
                </div>
                <div class="tl-tip hidden" id="tl-tip"></div>
              </div>
              <div class="pv-ctrl">
                <div class="group">
                  ${m.video ? `<button class="cbtn" id="btn-play" title="Reproducir o pausar (espacio)" aria-label="Reproducir">${ico('play', 19)}</button>` : ''}
                  <button class="cbtn" id="btn-next" title="Siguiente momento (N)">${ico('skip-forward', 18)}<span class="sr">Siguiente momento</span></button>
                  ${m.video ? `<span class="volw"><button class="cbtn" id="btn-mute" title="Silenciar">${ico('volume-2', 18)}<span class="sr">Silenciar</span></button>
                  <input class="vol" id="vol" type="range" min="0" max="1" step="0.05" value="${store.get('volumen', 0.8)}" aria-label="Volumen"></span>` : ''}
                  <span class="clock" title="Reloj de la partida"><b class="num" id="clock">0:00</b> / <span class="num">${mclock(m.dur)}</span></span>
                  ${m.video ? '' : '<span class="hint">Sin vídeo: usa la barra para recorrer la partida</span>'}
                </div>
                <div class="group">
                  ${m.video ? `<button class="tbtn" id="btn-clip" title="Marca el principio y el final del clip (teclas I y O)">${ico('scissors', 17)}<span id="clip-t">Clip</span></button>
                  <button class="tbtn" id="btn-sum" title="Reproduce solo tus momentos, saltando de uno a otro">${ico('list-video', 17)}Resumen</button>
                  <button class="cbtn" id="btn-draw" title="Dibujar sobre el vídeo">${ico('pen-line', 17)}<span class="sr">Dibujar</span></button>
                  <button class="cbtn" id="btn-set" title="Velocidad">${ico('settings', 18)}<span class="sr">Velocidad</span></button>
                  <button class="cbtn" id="btn-full" title="Pantalla completa">${ico('maximize', 17)}<span class="sr">Pantalla completa</span></button>` : ''}
                </div>
              </div>
            </section>
            <section class="pv-chart" id="pv-chart" style="height:${Math.round(store.get('pvAltoGrafica', 170))}px" aria-label="Gráfica de la partida">
              <div class="grip" id="ch-grip" title="Arrastra para cambiar el alto"></div>
              <div class="ch-head">
                <span class="ch-t">${ico('activity', 15)}<span id="ch-label"></span><b class="num" id="ch-now"></b><span class="num dim" id="ch-sub"></span></span>
                <label class="sr" for="ch-metric">Qué ver en la gráfica</label><select class="ch-sel" id="ch-metric"></select>
              </div>
              <div class="ch-plot" id="ch-plot"></div>
            </section>
            <button class="side-toggle" id="side-toggle" title="${sideOff ? 'Mostrar el panel' : 'Ocultar el panel'}">${ico(sideOff ? 'chevron-left' : 'chevron-right', 16)}<span class="sr">Panel lateral</span></button>
          </div>
          <aside class="pv-side">
            <div class="pv-tabs" role="tablist" aria-label="Panel">
              <button role="tab" data-tab="stats">Estadísticas</button><button role="tab" data-tab="eventos">Eventos</button><button role="tab" data-tab="notas">Clips y notas <span class="num tab-c" id="tab-n">${m.notas.length}</span></button>
            </div>
            <div class="pv-panel" id="tab-stats"><div class="pv-scroll" id="stats"></div></div>
            <div class="pv-panel hidden" id="tab-eventos">
              <div class="ev-bar"><div class="ev-filt" id="ev-filters" role="group" aria-label="Qué eventos"></div>
                <button class="cbtn ${follow ? 'on' : ''}" id="btn-follow" title="Seguir al vídeo: la lista baja sola" aria-label="Seguir al vídeo">${ico('crosshair', 17)}</button></div>
              <div class="pv-scroll" id="ev-list"></div>
            </div>
            <div class="pv-panel hidden" id="tab-notas"><div class="pv-scroll" id="notes"></div></div>
          </aside>
        </div>
      </div>`;

      video = $('#video', root);
      renderStats(); renderEvents(); renderNotes(); renderMarks(); openTab(tab);
      let rt = null;
      onResize = () => { clearTimeout(rt); rt = setTimeout(() => { if (root && m) renderMarks(); }, 150); };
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

      // Cabecera: nombre, favorita, carpeta, más opciones, compartir y exportar
      const sum = m.summary;
      const refreshHead = () => {
        $('#pv-title', root).textContent = titleOf();
        $('#pv-fav', root).classList.toggle('is-fav', !!sum.favorito);
      };
      const collections = async () => { try { const l = await host.call('lista'); return [...new Set((l.partidas || []).map(p => p.coleccion).filter(Boolean))].sort(); } catch { return []; } };
      $('#pv-rename', root).onclick = () => renameMatch(sum, refreshHead);
      $('#pv-fav', root).onclick = () => toggleFavorite(sum, refreshHead);
      $('#pv-folder', root).onclick = async () => moveMatch(sum, await collections(), () => app.route());
      $('#pv-more', root).onclick = (e) => popMenu(e.currentTarget, [
        { label: 'Cambiar el nombre', icon: 'pen-line', action: () => renameMatch(sum, refreshHead) },
        { label: sum.favorito ? 'Quitar de favoritas' : 'Añadir a favoritas', icon: 'star', action: () => toggleFavorite(sum, refreshHead) },
        { label: 'Ver las estadísticas completas', icon: 'chart-column', action: () => { location.hash = `#/estadisticas/${encodeURIComponent(m.carpeta)}`; } },
        { label: 'Abrir en el explorador', icon: 'folder-open', action: () => host.call('abrirCarpeta', { carpeta: m.carpeta }).catch(err => toast(err.message)) },
        'sep',
        { label: 'Enviar a la papelera', icon: 'trash-2', danger: true, action: async () => {
          if (!confirm('¿Enviar esta partida (vídeo, datos y clips) a la papelera de reciclaje?')) return;
          try { await host.call('borrar', { carpeta: m.carpeta }); app.setGame(null); Game.invalidate(m.carpeta); location.hash = '#/biblioteca'; toast('Partida enviada a la papelera'); }
          catch (err) { toast(err.message); }
        } }
      ]);
      const clipAround = (g) => ({ ini: Math.max(0, g - 25), fin: Math.min(m.dur, g + 5) });
      $('#pv-export', root).onclick = (e) => {
        const g = gNow();
        popMenu(e.currentTarget, [
          { label: 'Vídeo completo (MP4)', icon: 'film', disabled: !m.video, action: () => exportFile(m.carpeta, 'partida.mp4', name) },
          { label: 'Clip de este momento (30 s)', icon: 'scissors', disabled: !m.video, action: () => exportClip(m.carpeta, clipAround(g), `Clip ${clock(g).replace(':', '.')} ${name}`) },
          { label: 'Replay de LoL (.rofl)', icon: 'file-down', disabled: !m.d.idPartida, action: () => exportFile(m.carpeta, 'partida.rofl', name) },
          'sep',
          { label: 'Abrir en el explorador', icon: 'folder-open', action: () => host.call('abrirCarpeta', { carpeta: m.carpeta }).catch(err => toast(err.message)) }
        ]);
      };
      $('#pv-share', root).onclick = (e) => {
        const g = gNow();
        popMenu(e.currentTarget, [
          { label: 'Copiar el vídeo para pegarlo', icon: 'copy', disabled: !m.video, action: async () => {
            try { await host.call('copiarArchivo', { carpeta: m.carpeta, archivo: 'partida.mp4' }); toast('Vídeo copiado: pégalo con Ctrl+V en Discord, WhatsApp o una carpeta.', 4500); }
            catch (err) { toast(err.message); }
          } },
          { label: 'Copiar un clip de este momento (30 s)', icon: 'scissors', disabled: !m.video, action: async () => {
            try {
              const c = clipAround(g);
              const desde = Math.max(0, m.sync.g2v(c.ini)), hasta = Math.max(desde + 0.5, m.sync.g2v(c.fin));
              toast('Creando el clip…', 4000);
              const ruta = await host.call('exportarClip', { carpeta: m.carpeta, desde, hasta, nombre: `Clip ${clock(g).replace(':', '.')} ${name}`, auto: true }, 0);
              if (!ruta) return;
              await host.call('copiarArchivo', { ruta });
              toast('Clip copiado: pégalo con Ctrl+V donde quieras compartirlo. También queda en la carpeta Clips.', 5000);
            } catch (err) { toast('No se pudo crear el clip: ' + err.message, 5000); }
          } },
          'sep',
          { label: 'Abrir la carpeta de la partida', icon: 'folder-open', action: () => host.call('abrirCarpeta', { carpeta: m.carpeta }).catch(err => toast(err.message)) }
        ]);
      };

      // Panel lateral
      $('#side-toggle', root).onclick = () => {
        const body = $('#pv-body', root), off = !body.classList.contains('side-off');
        body.classList.toggle('side-off', off); store.set('pvLado', !off);
        const b = $('#side-toggle', root);
        b.innerHTML = ico(off ? 'chevron-left' : 'chevron-right', 16) + '<span class="sr">Panel lateral</span>';
        b.title = off ? 'Mostrar el panel' : 'Ocultar el panel';
        setTimeout(() => renderMarks(), 30);
      };
      root.querySelectorAll('[data-tab]').forEach(b => b.onclick = () => openTab(b.dataset.tab));
      $('#stats', root).onclick = (e) => {
        const b = e.target.closest('[data-sbm]'); if (!b) return;
        sbMode = b.dataset.sbm; store.set('pvSb', sbMode);
        root.querySelectorAll('[data-sbm]').forEach(x => x.classList.toggle('on', x === b));
        renderBoard(true);
      };
      $('#ev-filters', root).onclick = (e) => { const b = e.target.closest('[data-evf]'); if (!b) return; evFilter = b.dataset.evf; store.set('evFiltro2', evFilter); renderEvents(); update(); };
      $('#btn-follow', root).onclick = (e) => { follow = !follow; store.set('seguir', follow); e.currentTarget.classList.toggle('on', follow); };
      $('#ev-list', root).onclick = (e) => {
        const f = e.target.closest('[data-fold]');
        if (f) {
          const sec = f.closest('.evg'), shut = !sec.classList.contains('closed');
          sec.classList.toggle('closed', shut); f.setAttribute('aria-expanded', !shut);
          const set = new Set(store.get('fasesPlegadas', []));
          shut ? set.add(f.dataset.fold) : set.delete(f.dataset.fold);
          store.set('fasesPlegadas', [...set]);
          return;
        }
        const b = e.target.closest('[data-it]'); if (b) { const x = items[+b.dataset.it]; seekG(Math.max(0, x.g - 5), true); }
      };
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
          await saveNotes(); renderNotes(); renderMarks(); return;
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

      // Marcas: al pasar, lo que pasó; al hacer clic, unos segundos antes.
      const scrub = $('#scrub', root), tip = $('#tl-tip', root);
      const showTip = (el) => {
        tip.innerHTML = markTip(el); tip.classList.remove('hidden');
        const b = scrub.getBoundingClientRect(), r = el.getBoundingClientRect(), w = tip.offsetWidth;
        tip.style.left = Math.min(b.width - w - 8, Math.max(8, r.left + r.width / 2 - b.left - w / 2)) + 'px';
      };
      for (const row of [$('#mk-me', root), $('#mk-obj', root)]) {
        row.onpointerover = (e) => { const el = e.target.closest('[data-mk]'); if (el) showTip(el); };
        row.onpointerout = (e) => { if (!e.relatedTarget || !e.relatedTarget.closest || !e.relatedTarget.closest('[data-mk]')) tip.classList.add('hidden'); };
        row.onclick = (e) => {
          const el = e.target.closest('[data-mk]'); if (!el) return;
          const g = Math.min(...el.dataset.mk.split(',').map(i => m.events[+i].g));
          seekG(Math.max(0, g - 5), true);
        };
      }

      // Barra: clic o arrastrar para moverse; al pasar por encima, la hora.
      const tl = $('#tl', root), hover = $('#tl-hover', root);
      const toG = (ev) => { const b = tl.getBoundingClientRect(); return Math.min(1, Math.max(0, (ev.clientX - b.left) / b.width)) * m.dur; };
      let dragging = false;
      tl.onpointerdown = (ev) => { dragging = true; tl.setPointerCapture(ev.pointerId); tl.classList.add('drag'); seekG(toG(ev)); };
      tl.onpointermove = (ev) => {
        if (dragging) seekG(toG(ev));
        const b = tl.getBoundingClientRect();
        hover.style.left = (ev.clientX - b.left) + 'px'; $('#tl-hover-t', root).textContent = mclock(toG(ev)); hover.classList.remove('hidden');
      };
      tl.onpointerleave = () => { if (!dragging) hover.classList.add('hidden'); };
      tl.onpointerup = () => { dragging = false; tl.classList.remove('drag'); };
      tl.onkeydown = (ev) => {
        if (ev.key === 'ArrowLeft') { seekG(gNow() - 5); ev.preventDefault(); }
        if (ev.key === 'ArrowRight') { seekG(gNow() + 5); ev.preventDefault(); }
      };

      // Gráfica: elegir qué ver, clic para ir a ese momento, y el asa para cambiar el alto.
      $('#ch-metric', root).onchange = (e) => { metric = e.target.value; store.set('pvMetrica', metric); renderChart(); };
      const plot = $('#ch-plot', root);
      const area = () => $('#ch-area', root) || plot;
      const plotG = (ev) => { const b = area().getBoundingClientRect(); return Math.min(1, Math.max(0, (ev.clientX - b.left) / b.width)) * m.dur; };
      plot.onpointermove = (ev) => {
        if (!CH) return;
        const h = $('#ch-hover', root), g = plotG(ev), b = area().getBoundingClientRect();
        const v = CH.lines.map(l => valueAt(l, g, CH.step));
        h.style.left = Math.min(b.width, Math.max(0, ev.clientX - b.left)) + 'px';
        h.firstElementChild.textContent = `${mclock(g)}  ${CH.now(v, g).filter(Boolean).join(' · ')}`;
        h.classList.remove('hidden');
      };
      plot.onpointerleave = () => { const h = $('#ch-hover', root); if (h) h.classList.add('hidden'); };
      plot.onclick = (ev) => seekG(plotG(ev));
      const grip = $('#ch-grip', root), chart = $('#pv-chart', root);
      grip.onpointerdown = (ev) => {
        grip.setPointerCapture(ev.pointerId);
        const y0 = ev.clientY, h0 = chart.offsetHeight;
        grip.onpointermove = (e2) => { const h = Math.min(innerHeight * 0.5, Math.max(96, h0 - (e2.clientY - y0))); chart.style.height = h + 'px'; };
        grip.onpointerup = () => { grip.onpointermove = null; grip.onpointerup = null; store.set('pvAltoGrafica', chart.offsetHeight); };
      };

      $('#btn-next', root).onclick = nextMoment;
      const typing = () => /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement && document.activeElement.tagName);
      if (!video) {
        vg = 0;
        keyHandler = (ev) => {
          if (typing()) return;
          if (ev.key === 'ArrowLeft' && document.activeElement !== tl) seekG(gNow() - 5);
          else if (ev.key === 'ArrowRight' && document.activeElement !== tl) seekG(gNow() + 5);
          else if (ev.key === 'n' || ev.key === 'N') nextMoment();
        };
        document.addEventListener('keydown', keyHandler);
        update();
        return;
      }
      video.playbackRate = speed * m.rate;
      video.volume = store.get('volumen', 0.8);
      const playBtn = $('#btn-play', root);
      const sync = () => { playBtn.innerHTML = ico(video.paused ? 'play' : 'pause', 19); playBtn.setAttribute('aria-label', video.paused ? 'Reproducir' : 'Pausar'); };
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
      $('#stage', root).onclick = (e) => { if (!drawing && e.target === video) playBtn.click(); };
      $('#vol', root).oninput = (e) => { video.volume = +e.target.value; video.muted = false; store.set('volumen', video.volume); $('#btn-mute', root).innerHTML = ico('volume-2', 18) + '<span class="sr">Silenciar</span>'; };
      $('#btn-mute', root).onclick = () => { video.muted = !video.muted; $('#btn-mute', root).innerHTML = ico(video.muted ? 'volume-x' : 'volume-2', 18) + '<span class="sr">Silenciar</span>'; };
      $('#btn-set', root).onclick = (e) => popMenu(e.currentTarget, SPEEDS.map(s => ({
        label: `Velocidad ${String(s).replace('.', ',')}×`, icon: s === speed ? 'check' : null,
        action: () => { speed = s; video.playbackRate = s * m.rate; store.set('velocidad', s); toast(`Velocidad ${String(s).replace('.', ',')}×`, 1200); }
      })));
      $('#btn-full', root).onclick = () => { const s = $('#pv-player', root); document.fullscreenElement ? document.exitFullscreen() : s.requestFullscreen().catch(() => { }); };
      document.onfullscreenchange = () => {
        const b = $('#btn-full', root); if (b) b.innerHTML = ico(document.fullscreenElement ? 'minimize' : 'maximize', 17) + '<span class="sr">Pantalla completa</span>';
        setTimeout(() => { if (root && m) renderMarks(); }, 60);
      };
      $('#btn-clip', root).onclick = () => clipMark();
      $('#btn-sum', root).onclick = () => setSummary(!summary);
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
        else if (ev.key === 'n' || ev.key === 'N') nextMoment();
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
      document.body.classList.remove('pv-mode');
      if (onResize) window.removeEventListener('resize', onResize);
      if (document.fullscreenElement) document.exitFullscreen().catch(() => { });
      document.onfullscreenchange = null;
      onResize = null;
      video = null; root = null; keyHandler = null; drawing = null; clipIn = null; clipEnd = null; unsub = null; lastInfoKey = ''; summary = null; CH = null;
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
