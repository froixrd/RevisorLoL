using System;
using System.Collections.Generic;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;

namespace RevisorLoL
{
    // Lee la selección de campeón del cliente de LoL: qué ha elegido cada uno, los baneos,
    // tu posición y qué campeones tienes. Las recomendaciones las calcula la interfaz.
    internal static class ChampSelect
    {
        private static readonly object Gate = new object();
        private static DateTime _cacheAt = DateTime.MinValue;
        private static Dictionary<string, double> _mastery;
        private static List<int> _owned;

        public static async Task<object> ReadAsync(CancellationToken ct)
        {
            using (var lcu = LcuClient.Connect())
            {
                if (lcu == null) return new { cliente = false };
                string fase = (await lcu.GetAsync("/lol-gameflow/v1/gameflow-phase", ct).ConfigureAwait(false))?.Trim().Trim('"');
                await LoadAccountAsync(lcu, ct).ConfigureAwait(false);
                Dictionary<string, double> mastery; List<int> owned;
                lock (Gate) { mastery = _mastery; owned = _owned; }

                if (fase != "ChampSelect")
                    return new { cliente = true, fase, maestria = mastery, disponibles = owned };

                string json = await lcu.GetAsync("/lol-champ-select/v1/session", ct).ConfigureAwait(false);
                if (json == null) return new { cliente = true, fase, maestria = mastery, disponibles = owned };

                var pickable = new List<int>();
                string pj = await lcu.GetAsync("/lol-champ-select/v1/pickable-champion-ids", ct).ConfigureAwait(false);
                if (pj != null)
                    using (var d = JsonDocument.Parse(pj))
                        if (d.RootElement.ValueKind == JsonValueKind.Array)
                            foreach (var x in d.RootElement.EnumerateArray()) if (x.TryGetInt32(out int id)) pickable.Add(id);

                using (var doc = JsonDocument.Parse(json))
                {
                    var s = doc.RootElement;
                    int myCell = J.Int(s, "localPlayerCellId");
                    var allies = new List<object>();
                    var enemies = new List<object>();
                    var bans = new HashSet<int>();
                    string myPos = "";
                    bool myTurn = false;

                    // Quién está eligiendo ahora y los baneos ya hechos.
                    var picking = new HashSet<int>();
                    var actions = J.Arr(s, "actions");
                    if (actions != null)
                        foreach (var group in actions.Value.EnumerateArray())
                        {
                            if (group.ValueKind != JsonValueKind.Array) continue;
                            foreach (var a in group.EnumerateArray())
                            {
                                string type = J.Str(a, "type");
                                int champ = J.Int(a, "championId");
                                bool done = J.Bool(a, "completed"), now = J.Bool(a, "isInProgress");
                                int actor = J.Int(a, "actorCellId");
                                if (type == "ban" && done && champ > 0) bans.Add(champ);
                                if (type == "pick" && now) { picking.Add(actor); if (actor == myCell) myTurn = true; }
                            }
                        }
                    foreach (var side in new[] { "myTeamBans", "theirTeamBans" })
                    {
                        var arr = J.Arr(s, "bans", side);
                        if (arr != null) foreach (var b in arr.Value.EnumerateArray()) if (b.TryGetInt32(out int id) && id > 0) bans.Add(id);
                    }

                    var mine = J.Arr(s, "myTeam");
                    if (mine != null)
                        foreach (var p in mine.Value.EnumerateArray())
                        {
                            int cell = J.Int(p, "cellId");
                            int champ = J.Int(p, "championId");
                            int intent = J.Int(p, "championPickIntent");
                            string pos = J.Str(p, "assignedPosition") ?? "";
                            if (cell == myCell) myPos = pos;
                            allies.Add(new
                            {
                                celda = cell,
                                campeonId = champ > 0 ? champ : intent,
                                intencion = champ <= 0 && intent > 0,
                                posicion = pos,
                                yo = cell == myCell,
                                eligiendo = picking.Contains(cell)
                            });
                        }
                    var theirs = J.Arr(s, "theirTeam");
                    if (theirs != null)
                        foreach (var p in theirs.Value.EnumerateArray())
                            enemies.Add(new
                            {
                                celda = J.Int(p, "cellId"),
                                campeonId = J.Int(p, "championId"),
                                posicion = J.Str(p, "assignedPosition") ?? "",
                                eligiendo = picking.Contains(J.Int(p, "cellId"))
                            });

                    return new
                    {
                        cliente = true,
                        fase,
                        etapa = J.Str(s, "timer", "phase"),
                        miPosicion = myPos,
                        miTurno = myTurn,
                        aliados = allies,
                        rivales = enemies,
                        baneos = bans,
                        disponibles = pickable.Count > 0 ? pickable : owned,
                        maestria = mastery
                    };
                }
            }
        }

        // Maestría y campeones que tienes: cambian poco, se piden como mucho cada 5 minutos.
        private static async Task LoadAccountAsync(LcuClient lcu, CancellationToken ct)
        {
            lock (Gate) if (_mastery != null && DateTime.UtcNow - _cacheAt < TimeSpan.FromMinutes(5)) return;
            var mastery = new Dictionary<string, double>();
            var owned = new List<int>();
            try
            {
                string mj = await lcu.GetAsync("/lol-champion-mastery/v1/local-player/champion-mastery", ct).ConfigureAwait(false);
                if (mj != null)
                    using (var d = JsonDocument.Parse(mj))
                        if (d.RootElement.ValueKind == JsonValueKind.Array)
                            foreach (var x in d.RootElement.EnumerateArray())
                            {
                                int id = J.Int(x, "championId");
                                if (id > 0) mastery[id.ToString()] = J.Num(x, "championPoints");
                            }
                string oj = await lcu.GetAsync("/lol-champions/v1/owned-champions-minimal", ct).ConfigureAwait(false);
                if (oj != null)
                    using (var d = JsonDocument.Parse(oj))
                        if (d.RootElement.ValueKind == JsonValueKind.Array)
                            foreach (var x in d.RootElement.EnumerateArray())
                            {
                                int id = J.Int(x, "id");
                                bool has = J.Bool(x, "ownership", "owned") || J.Bool(x, "ownership", "rental", "rented") || J.Bool(x, "freeToPlay");
                                if (id > 0 && has) owned.Add(id);
                            }
            }
            catch (Exception ex) { Log.Error("No se pudo leer la maestría o los campeones", ex); }
            lock (Gate) { _mastery = mastery; _owned = owned; _cacheAt = DateTime.UtcNow; }
        }
    }
}
