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
    // Partidas del historial del cliente de LoL (las tuyas, aunque no las hayas grabado):
    // listarlas y guardar sus datos (partida + línea de tiempo) en una carpeta para analizarlas.
    internal sealed class ClientGames
    {
        private static readonly JsonSerializerOptions JsonOut = new JsonSerializerOptions();
        private readonly AppSettings _settings;

        public ClientGames(AppSettings settings) { _settings = settings; }

        // Carpeta guardada de cada partida (por id de partida), mirando los resumen.json.
        public Dictionary<long, string> SavedFolders()
        {
            var map = new Dictionary<long, string>();
            string root = _settings.Grabaciones;
            if (!Directory.Exists(root)) return map;
            foreach (var dir in Directory.EnumerateDirectories(root))
            {
                try
                {
                    string f = Path.Combine(dir, "resumen.json");
                    if (!File.Exists(f)) continue;
                    using (var doc = JsonDocument.Parse(File.ReadAllText(f)))
                    {
                        long id = (long)J.Num(doc.RootElement, "idPartida");
                        if (id > 0 && !map.ContainsKey(id)) map[id] = Path.GetFileName(dir);
                    }
                }
                catch { }
            }
            return map;
        }

        public async Task<object> ListAsync(CancellationToken ct)
        {
            using (var lcu = LcuClient.Connect())
            {
                if (lcu == null) return new { conectado = false, partidas = new object[0] };
                string me = await lcu.GetAsync("/lol-summoner/v1/current-summoner", ct).ConfigureAwait(false);
                string puuid = null;
                if (me != null) using (var d = JsonDocument.Parse(me)) puuid = J.Str(d.RootElement, "puuid");

                string list = await lcu.GetAsync("/lol-match-history/v1/products/lol/current-summoner/matches?begIndex=0&endIndex=20", ct).ConfigureAwait(false);
                var result = new List<object>();
                if (list == null) return new { conectado = true, partidas = result };
                var saved = SavedFolders();
                using (var doc = JsonDocument.Parse(list))
                {
                    var games = J.Arr(doc.RootElement, "games", "games");
                    if (games != null)
                    {
                        foreach (var g in games.Value.EnumerateArray())
                        {
                            long id = (long)J.Num(g, "gameId");
                            var mine = MyParticipant(g, puuid);
                            string state = null;
                            string meta = await lcu.GetAsync($"/lol-replays/v1/metadata/{id}", ct).ConfigureAwait(false);
                            if (meta != null) using (var m = JsonDocument.Parse(meta)) state = J.Str(m.RootElement, "state");
                            saved.TryGetValue(id, out string carpeta);
                            bool video = carpeta != null && File.Exists(Path.Combine(_settings.Grabaciones, carpeta, "partida.mp4"));
                            result.Add(new
                            {
                                idPartida = id,
                                fecha = FromMs(J.Num(g, "gameCreation")),
                                duracion = J.Int(g, "gameDuration"),
                                modo = J.Str(g, "gameMode"),
                                cola = J.Int(g, "queueId"),
                                version = J.Str(g, "gameVersion"),
                                campeonKey = mine != null ? J.Int(mine.Value, "championId") : 0,
                                kda = mine != null ? $"{J.Int(mine.Value, "stats", "kills")} / {J.Int(mine.Value, "stats", "deaths")} / {J.Int(mine.Value, "stats", "assists")}" : "",
                                cs = mine != null ? J.Int(mine.Value, "stats", "totalMinionsKilled") + J.Int(mine.Value, "stats", "neutralMinionsKilled") : 0,
                                resultado = mine == null ? null : J.Bool(mine.Value, "stats", "win") ? "Victoria" : "Derrota",
                                carpeta,
                                video,
                                replay = state
                            });
                        }
                    }
                }
                return new { conectado = true, partidas = result };
            }
        }

        private static string FromMs(double ms) =>
            DateTimeOffset.FromUnixTimeMilliseconds((long)ms).ToLocalTime().ToString("o", CultureInfo.InvariantCulture);

        private static JsonElement? MyParticipant(JsonElement game, string puuid)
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

        // "TOP"/"JUNGLE"/"MIDDLE"/"BOTTOM"+"DUO_CARRY"/"BOTTOM"+"DUO_SUPPORT" -> nuestras posiciones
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

        // Guarda (o completa) la carpeta de una partida con los datos del cliente. Devuelve la carpeta.
        public async Task<string> SaveAsync(long gameId, string championId, CancellationToken ct)
        {
            using (var lcu = LcuClient.Connect())
            {
                if (lcu == null) throw new InvalidOperationException("Abre el cliente de LoL para traer los datos de la partida.");
                string game = await lcu.GetAsync($"/lol-match-history/v1/games/{gameId}", ct).ConfigureAwait(false);
                if (game == null) throw new InvalidOperationException("El cliente de LoL no tiene los datos de esta partida.");
                string timeline = await lcu.GetAsync($"/lol-match-history/v1/game-timelines/{gameId}", ct).ConfigureAwait(false);
                string me = await lcu.GetAsync("/lol-summoner/v1/current-summoner", ct).ConfigureAwait(false);
                string puuid = null, myName = null;
                if (me != null) using (var d = JsonDocument.Parse(me)) { puuid = J.Str(d.RootElement, "puuid"); myName = J.Str(d.RootElement, "gameName"); }

                using (var doc = JsonDocument.Parse(game))
                {
                    var g = doc.RootElement;
                    DateTime created = DateTimeOffset.FromUnixTimeMilliseconds((long)J.Num(g, "gameCreation")).ToLocalTime().DateTime;
                    var saved = SavedFolders();
                    string folderName = saved.TryGetValue(gameId, out string existing) ? existing
                        : created.ToString("yyyy-MM-dd_HH-mm-ss", CultureInfo.InvariantCulture) + "_" + Safe(championId) + "_" + gameId;
                    string folder = Path.Combine(_settings.Grabaciones, folderName);
                    Directory.CreateDirectory(folder);
                    File.WriteAllText(Path.Combine(folder, "cliente-partida.json"), game);
                    if (timeline != null) File.WriteAllText(Path.Combine(folder, "cliente-linea.json"), timeline);

                    var mine = MyParticipant(g, puuid);
                    int myTeam = mine != null ? J.Int(mine.Value, "teamId") : 100;
                    string pos = mine != null ? Position(mine.Value) : "";
                    int rivalKey = 0;
                    var parts = J.Arr(g, "participants");
                    if (parts != null && pos != "")
                        foreach (var p in parts.Value.EnumerateArray())
                            if (J.Int(p, "teamId") != myTeam && Position(p) == pos) rivalKey = J.Int(p, "championId");

                    string datosPath = Path.Combine(folder, "datos.json");
                    if (!File.Exists(datosPath))
                    {
                        // Partida sin grabar: el visor reconstruye todo a partir de los datos del cliente.
                        WriteJson(Path.Combine(folder, "datos.json"), new Dictionary<string, object>
                        {
                            ["version"] = 2,
                            ["fuente"] = "cliente",
                            ["creado"] = created.ToString("o", CultureInfo.InvariantCulture),
                            ["modo"] = J.Str(g, "gameMode"),
                            ["idPartida"] = gameId,
                            ["yoPuuid"] = puuid,
                            ["yoNombre"] = myName,
                            ["campeonId"] = championId,
                            ["duracion"] = J.Int(g, "gameDuration"),
                            ["resultado"] = mine == null ? null : J.Bool(mine.Value, "stats", "win") ? "Victoria" : "Derrota",
                            ["video"] = null,
                            ["sync"] = new object[0]
                        });
                    }

                    string video = Path.Combine(folder, "partida.mp4");
                    var summary = new Dictionary<string, object>
                    {
                        ["carpeta"] = folderName,
                        ["idPartida"] = gameId,
                        ["fecha"] = created.ToString("o", CultureInfo.InvariantCulture),
                        ["campeonId"] = championId,
                        ["campeonKey"] = mine != null ? J.Int(mine.Value, "championId") : 0,
                        ["rivalKey"] = rivalKey,
                        ["posicion"] = pos,
                        ["modo"] = J.Str(g, "gameMode"),
                        ["duracion"] = J.Int(g, "gameDuration"),
                        ["resultado"] = mine == null ? null : J.Bool(mine.Value, "stats", "win") ? "Victoria" : "Derrota",
                        ["kda"] = mine != null ? $"{J.Int(mine.Value, "stats", "kills")} / {J.Int(mine.Value, "stats", "deaths")} / {J.Int(mine.Value, "stats", "assists")}" : "",
                        ["cs"] = mine != null ? (J.Int(mine.Value, "stats", "totalMinionsKilled") + J.Int(mine.Value, "stats", "neutralMinionsKilled")).ToString(CultureInfo.InvariantCulture) : "",
                        ["nivel"] = mine != null ? J.Int(mine.Value, "stats", "champLevel") : 0,
                        ["video"] = File.Exists(video),
                        ["mb"] = File.Exists(video) ? Math.Round(new FileInfo(video).Length / 1048576.0, 1) : 0,
                        ["replay"] = File.Exists(Path.Combine(folder, "partida.rofl"))
                    };
                    // Si ya había un resumen (partida grabada en directo), se conservan sus datos y se completan.
                    string resumen = Path.Combine(folder, "resumen.json");
                    if (File.Exists(resumen))
                    {
                        try
                        {
                            using (var old = JsonDocument.Parse(File.ReadAllText(resumen)))
                                foreach (var prop in old.RootElement.EnumerateObject())
                                    if (prop.Name != "video" && prop.Name != "mb" && prop.Name != "replay" && prop.Value.ValueKind != JsonValueKind.Null &&
                                        !(prop.Value.ValueKind == JsonValueKind.String && prop.Value.GetString() == ""))
                                        summary[prop.Name] = prop.Value.Clone();
                        }
                        catch { }
                    }
                    WriteJson(resumen, summary);
                    return folderName;
                }
            }
        }

        public static void UpdateSummary(string folder, Dictionary<string, object> changes)
        {
            string path = Path.Combine(folder, "resumen.json");
            var summary = new Dictionary<string, object>();
            if (File.Exists(path))
                using (var doc = JsonDocument.Parse(File.ReadAllText(path)))
                    foreach (var p in doc.RootElement.EnumerateObject()) summary[p.Name] = p.Value.Clone();
            foreach (var kv in changes) summary[kv.Key] = kv.Value;
            WriteJson(path, summary);
        }

        public static void WriteJson(string path, object data)
        {
            string tmp = path + ".tmp";
            File.WriteAllText(tmp, JsonSerializer.Serialize(data, JsonOut));
            if (File.Exists(path)) File.Delete(path);
            File.Move(tmp, path);
        }

        private static string Safe(string name)
        {
            name = string.IsNullOrEmpty(name) ? "Partida" : name;
            foreach (char c in Path.GetInvalidFileNameChars()) name = name.Replace(c, '_');
            return name.Replace(' ', '_');
        }
    }
}
