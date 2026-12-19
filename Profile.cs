using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;

namespace RevisorLoL
{
    // Perfil para la sección "Camino a Master": tu rango, tus últimas clasificatorias y un
    // historial de LP que el programa guarda tras cada partida (así se sabe cuánto LP ganas
    // y pierdes de verdad, que depende de tu MMR oculto).
    internal sealed class Profile
    {
        private static readonly SemaphoreSlim FileGate = new SemaphoreSlim(1, 1);
        private readonly AppSettings _settings;
        public Profile(AppSettings settings) { _settings = settings; }

        private string LpFile => Path.Combine(_settings.Grabaciones, "perfil-lp.json");

        public async Task<object> ReadAsync(CancellationToken ct)
        {
            using (var lcu = LcuClient.Connect())
            {
                if (lcu == null) return new { cliente = false, lp = await LoadSnapshotsAsync().ConfigureAwait(false) };

                object summoner = null;
                string puuid = null;
                string sj = await lcu.GetAsync("/lol-summoner/v1/current-summoner", ct).ConfigureAwait(false);
                if (sj != null)
                    using (var d = JsonDocument.Parse(sj))
                    {
                        var r = d.RootElement;
                        puuid = J.Str(r, "puuid");
                        summoner = new
                        {
                            nombre = J.Str(r, "gameName") ?? J.Str(r, "displayName"),
                            tag = J.Str(r, "tagLine"),
                            nivel = J.Int(r, "summonerLevel"),
                            icono = J.Int(r, "profileIconId")
                        };
                    }

                var queues = await ReadRankedAsync(lcu, ct).ConfigureAwait(false);
                await SaveSnapshotsAsync(queues).ConfigureAwait(false);

                // Últimas partidas (hasta 100), de 20 en 20 como las da el cliente.
                var games = new List<object>();
                for (int beg = 0; beg < 100; beg += 20)
                {
                    string list = await lcu.GetAsync($"/lol-match-history/v1/products/lol/current-summoner/matches?begIndex={beg}&endIndex={beg + 20}", ct).ConfigureAwait(false);
                    if (list == null) break;
                    int n = 0;
                    using (var doc = JsonDocument.Parse(list))
                    {
                        var arr = J.Arr(doc.RootElement, "games", "games");
                        if (arr == null) break;
                        foreach (var g in arr.Value.EnumerateArray())
                        {
                            n++;
                            var me = Mine(g, puuid);
                            if (me == null) continue;
                            var p = me.Value;
                            games.Add(new
                            {
                                id = (long)J.Num(g, "gameId"),
                                fecha = J.Num(g, "gameCreation"),
                                duracion = J.Int(g, "gameDuration"),
                                cola = J.Int(g, "queueId"),
                                campeonKey = J.Int(p, "championId"),
                                victoria = J.Bool(p, "stats", "win"),
                                k = J.Int(p, "stats", "kills"),
                                d = J.Int(p, "stats", "deaths"),
                                a = J.Int(p, "stats", "assists"),
                                cs = J.Int(p, "stats", "totalMinionsKilled") + J.Int(p, "stats", "neutralMinionsKilled"),
                                vision = J.Int(p, "stats", "visionScore"),
                                oro = J.Int(p, "stats", "goldEarned"),
                                dano = J.Int(p, "stats", "totalDamageDealtToChampions"),
                                posicion = Position(p)
                            });
                        }
                    }
                    if (n < 20) break;
                }
                return new { cliente = true, invocador = summoner, colas = queues, partidas = games, lp = await LoadSnapshotsAsync().ConfigureAwait(false) };
            }
        }

        // Tras cada partida: apunta el rango y el LP para medir cuánto ganas y pierdes.
        public async Task SnapshotAsync(CancellationToken ct)
        {
            try
            {
                using (var lcu = LcuClient.Connect())
                {
                    if (lcu == null) return;
                    var queues = await ReadRankedAsync(lcu, ct).ConfigureAwait(false);
                    await SaveSnapshotsAsync(queues).ConfigureAwait(false);
                }
            }
            catch (Exception ex) { Log.Error("No se pudo guardar el LP tras la partida", ex); }
        }

        private static async Task<List<Dictionary<string, object>>> ReadRankedAsync(LcuClient lcu, CancellationToken ct)
        {
            var result = new List<Dictionary<string, object>>();
            string rj = await lcu.GetAsync("/lol-ranked/v1/current-ranked-stats", ct).ConfigureAwait(false);
            if (rj == null) return result;
            using (var d = JsonDocument.Parse(rj))
            {
                var arr = J.Arr(d.RootElement, "queues");
                if (arr == null) return result;
                foreach (var q in arr.Value.EnumerateArray())
                {
                    string type = J.Str(q, "queueType");
                    if (type != "RANKED_SOLO_5x5" && type != "RANKED_FLEX_SR") continue;
                    result.Add(new Dictionary<string, object>
                    {
                        ["cola"] = type,
                        ["liga"] = J.Str(q, "tier") ?? "",
                        ["division"] = J.Str(q, "division") ?? "",
                        ["lp"] = J.Int(q, "leaguePoints"),
                        ["victorias"] = J.Int(q, "wins"),
                        ["derrotas"] = J.Int(q, "losses"),
                        ["provisional"] = J.Bool(q, "isProvisional"),
                        ["provisionalesRestantes"] = J.Int(q, "provisionalGamesRemaining"),
                        ["mejorLiga"] = J.Str(q, "highestTier") ?? "",
                        ["mejorDivision"] = J.Str(q, "highestDivision") ?? ""
                    });
                }
            }
            return result;
        }

        private async Task<List<JsonElement>> LoadSnapshotsAsync()
        {
            await FileGate.WaitAsync().ConfigureAwait(false);
            try
            {
                if (!File.Exists(LpFile)) return new List<JsonElement>();
                using (var d = JsonDocument.Parse(File.ReadAllText(LpFile)))
                    return d.RootElement.ValueKind == JsonValueKind.Array ? d.RootElement.EnumerateArray().Select(x => x.Clone()).ToList() : new List<JsonElement>();
            }
            catch { return new List<JsonElement>(); }
            finally { FileGate.Release(); }
        }

        private async Task SaveSnapshotsAsync(List<Dictionary<string, object>> queues)
        {
            if (queues.Count == 0) return;
            var list = await LoadSnapshotsAsync().ConfigureAwait(false);
            var items = list.Select(x => (object)x).ToList();
            bool changed = false;
            foreach (var q in queues)
            {
                if (string.IsNullOrEmpty((string)q["liga"]) || (string)q["liga"] == "NONE") continue;
                var last = list.LastOrDefault(x => J.Str(x, "cola") == (string)q["cola"]);
                bool same = last.ValueKind == JsonValueKind.Object
                    && J.Str(last, "liga") == (string)q["liga"] && J.Str(last, "division") == (string)q["division"]
                    && J.Int(last, "lp") == (int)q["lp"] && J.Int(last, "victorias") == (int)q["victorias"] && J.Int(last, "derrotas") == (int)q["derrotas"];
                if (same) continue;
                items.Add(new Dictionary<string, object>
                {
                    ["fecha"] = DateTimeOffset.Now.ToString("o", CultureInfo.InvariantCulture),
                    ["cola"] = q["cola"], ["liga"] = q["liga"], ["division"] = q["division"], ["lp"] = q["lp"],
                    ["victorias"] = q["victorias"], ["derrotas"] = q["derrotas"]
                });
                changed = true;
            }
            if (!changed) return;
            if (items.Count > 1000) items = items.Skip(items.Count - 1000).ToList();
            await FileGate.WaitAsync().ConfigureAwait(false);
            try
            {
                Directory.CreateDirectory(_settings.Grabaciones);
                File.WriteAllText(LpFile, JsonSerializer.Serialize(items));
            }
            catch (Exception ex) { Log.Error("No se pudo guardar el historial de LP", ex); }
            finally { FileGate.Release(); }
        }

        private static JsonElement? Mine(JsonElement game, string puuid)
        {
            var ids = J.Arr(game, "participantIdentities");
            var parts = J.Arr(game, "participants");
            if (parts == null) return null;
            int pid = 0;
            if (ids != null)
                foreach (var i in ids.Value.EnumerateArray())
                    if (puuid != null && J.Str(i, "player", "puuid") == puuid) pid = J.Int(i, "participantId");
            foreach (var p in parts.Value.EnumerateArray())
                if (pid == 0 || J.Int(p, "participantId") == pid) return p;
            return null;
        }

        private static string Position(JsonElement p)
        {
            string lane = J.Str(p, "timeline", "lane") ?? "", role = J.Str(p, "timeline", "role") ?? "";
            switch (lane)
            {
                case "TOP": return "TOP";
                case "JUNGLE": return "JUNGLE";
                case "MIDDLE": case "MID": return "MIDDLE";
                case "BOTTOM": case "BOT": return role.Contains("SUPPORT") ? "UTILITY" : "BOTTOM";
                default: return "";
            }
        }
    }
}
