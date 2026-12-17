using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;

namespace RevisorLoL
{
    // Una partida: la graba, apunta cada pocos segundos lo que dice el juego (sincronizado con el
    // vídeo) y, al acabar, guarda todo en su carpeta junto al vídeo.
    internal sealed class GameSession
    {
        private static readonly JsonSerializerOptions JsonOut = new JsonSerializerOptions { WriteIndented = false };
        private const string Prefijo = "game_character_displayname_";

        private readonly AppSettings _settings;
        private readonly GameRecorder _recorder = new GameRecorder();
        private readonly Stopwatch _sessionClock = Stopwatch.StartNew();
        private readonly List<double[]> _sync = new List<double[]>();
        private readonly List<object> _snapshots = new List<object>();
        private readonly List<JsonElement> _events = new List<JsonElement>();
        private readonly HashSet<int> _eventIds = new HashSet<int>();
        private readonly List<Dictionary<string, object>> _players = new List<Dictionary<string, object>>();
        private readonly DateTime _startedAt = DateTime.Now;
        private JsonElement? _last;
        private double _lastSnapG = double.MinValue, _lastSyncG = double.MinValue;
        private DateTime _lastWriteUtc = DateTime.MinValue;
        private bool _recording;

        public string Folder { get; private set; }
        public string FolderName { get; private set; }
        public string Champion { get; private set; }
        public string ChampionId { get; private set; }
        public string Me { get; private set; }
        public string Team { get; private set; }
        public string GameMode { get; private set; }
        public double GameTime { get; private set; }
        public bool GameEnded { get; private set; }
        public DateTime GameEndSeenUtc { get; private set; }
        public string Result { get; private set; }
        public long GameId { get; private set; }
        public bool IsRecording => _recording;
        public string RecorderError => _recorder.Error;

        private GameSession(AppSettings settings) { _settings = settings; }

        // Empieza una sesión si el JSON es de una partida jugada por ti (no una repetición ni TFT).
        public static GameSession TryBegin(string json, AppSettings settings)
        {
            using (var doc = JsonDocument.Parse(json))
            {
                var root = doc.RootElement;
                string mode = J.Str(root, "gameData", "gameMode") ?? "";
                if (mode == "TFT") return null;
                var ap = J.Get(root, "activePlayer");
                if (ap == null || ap.Value.ValueKind != JsonValueKind.Object || ap.Value.TryGetProperty("error", out _)) return null;
                string me = J.Str(ap.Value, "riotId") ?? J.Str(ap.Value, "summonerName");
                if (string.IsNullOrEmpty(me)) return null;

                var s = new GameSession(settings) { Me = me, GameMode = mode };
                s.ReadPlayers(root);
                var mine = s._players.FirstOrDefault(p => (bool)p["yo"]);
                s.Champion = mine != null ? (string)mine["campeon"] : "Partida";
                s.ChampionId = mine != null ? (string)mine["campeonId"] : "Partida";
                s.Team = mine != null ? (string)mine["equipo"] : null;

                s.FolderName = s._startedAt.ToString("yyyy-MM-dd_HH-mm-ss", CultureInfo.InvariantCulture) + "_" + Safe(s.ChampionId);
                s.Folder = Path.Combine(settings.Grabaciones, s.FolderName);
                Directory.CreateDirectory(s.Folder);

                using (var game = LiveClient.GameProcess())
                    s._recording = s._recorder.TryStart(Path.Combine(s.Folder, "partida.mp4"), settings, game);

                s.Update(json);
                s.WriteData();
                Log.Info($"Partida empezada: {s.Champion} ({mode}) en {s.Folder}");
                return s;
            }
        }

        private static string Safe(string name)
        {
            foreach (char c in Path.GetInvalidFileNameChars()) name = name.Replace(c, '_');
            return name.Replace(' ', '_');
        }

        private void ReadPlayers(JsonElement root)
        {
            var arr = J.Arr(root, "allPlayers");
            if (arr == null) return;
            foreach (var p in arr.Value.EnumerateArray())
            {
                string riotId = J.Str(p, "riotId") ?? J.Str(p, "summonerName") ?? "";
                string gameName = J.Str(p, "riotIdGameName") ?? riotId.Split('#')[0];
                string raw = J.Str(p, "rawChampionName") ?? "";
                string champId = raw.StartsWith(Prefijo, StringComparison.OrdinalIgnoreCase) ? raw.Substring(Prefijo.Length) : (J.Str(p, "championName") ?? "");
                _players.Add(new Dictionary<string, object>
                {
                    ["nombre"] = gameName,
                    ["riotId"] = riotId,
                    ["invocador"] = J.Str(p, "summonerName") ?? "",
                    ["campeon"] = J.Str(p, "championName") ?? champId,
                    ["campeonId"] = champId,
                    ["equipo"] = J.Str(p, "team") ?? "",
                    ["posicion"] = J.Str(p, "position") ?? "",
                    ["bot"] = J.Bool(p, "isBot"),
                    ["yo"] = string.Equals(riotId, Me, StringComparison.OrdinalIgnoreCase) ||
                             string.Equals(J.Str(p, "summonerName"), Me, StringComparison.OrdinalIgnoreCase),
                    ["hechizos"] = new[] { SpellId(p, "summonerSpellOne"), SpellId(p, "summonerSpellTwo") },
                    ["runaClave"] = J.Int(p, "runes", "keystone", "id"),
                    ["runaPrincipal"] = J.Int(p, "runes", "primaryRuneTree", "id"),
                    ["runaSecundaria"] = J.Int(p, "runes", "secondaryRuneTree", "id")
                });
            }
        }

        // "GeneratedTip_SummonerSpell_SummonerFlash_DisplayName" -> "SummonerFlash"
        private static string SpellId(JsonElement p, string which)
        {
            string raw = J.Str(p, "summonerSpells", which, "rawDisplayName") ?? "";
            var parts = raw.Split('_');
            return parts.Length >= 3 ? parts[2] : "";
        }

        public void Update(string json)
        {
            JsonElement root;
            using (var doc = JsonDocument.Parse(json)) root = doc.RootElement.Clone();
            _last = root;
            double g = J.Num(root, "gameData", "gameTime");
            GameTime = g;
            double v = _recording ? _recorder.VideoSeconds : _sessionClock.Elapsed.TotalSeconds;

            // Pares (segundo de vídeo, segundo de partida) para sincronizar el vídeo con el reloj del juego.
            // Mientras el grabador arranca (aún sin vídeo) no se apuntan.
            bool videoRunning = !_recording || _recorder.VideoSeconds > 0;
            if (videoRunning && (g - _lastSyncG >= 2 || _sync.Count == 0))
            {
                _sync.Add(new[] { Math.Round(v, 2), Math.Round(g, 2) });
                _lastSyncG = g;
            }

            // Foto del estado cada 5 s de partida.
            if (g - _lastSnapG >= 5)
            {
                _snapshots.Add(Snapshot(root, g, v));
                _lastSnapG = g;
            }

            var evs = J.Arr(root, "events", "Events");
            if (evs != null)
            {
                foreach (var ev in evs.Value.EnumerateArray())
                {
                    int id = J.Int(ev, "EventID");
                    if (!_eventIds.Add(id)) continue;
                    _events.Add(ev.Clone());
                    if (J.Str(ev, "EventName") == "GameEnd" && !GameEnded)
                    {
                        GameEnded = true;
                        GameEndSeenUtc = DateTime.UtcNow;
                        // Último par de sincronización justo al caer el nexo (aquí se corta el vídeo).
                        if (videoRunning && g > _lastSyncG) { _sync.Add(new[] { Math.Round(v, 2), Math.Round(g, 2) }); _lastSyncG = g; }
                        string r = J.Str(ev, "Result");
                        Result = r == "Win" ? "Victoria" : r == "Lose" ? "Derrota" : r;
                    }
                }
            }

            if ((DateTime.UtcNow - _lastWriteUtc).TotalSeconds >= 30) WriteData();
        }

        private static object Snapshot(JsonElement root, double g, double v)
        {
            var ap = J.Get(root, "activePlayer") ?? default;
            var players = new List<object>();
            var arr = J.Arr(root, "allPlayers");
            if (arr != null)
            {
                foreach (var p in arr.Value.EnumerateArray())
                {
                    // Cada objeto en su hueco del inventario, como en el juego (0-5 objetos, 6 abalorio).
                    var items = new int[7];
                    var its = J.Arr(p, "items");
                    if (its != null)
                        foreach (var it in its.Value.EnumerateArray())
                        {
                            int slot = J.Int(it, "slot"), id = J.Int(it, "itemID");
                            if (slot >= 0 && slot < 7 && items[slot] == 0) items[slot] = id;
                            else { int free = Array.IndexOf(items, 0); if (free >= 0) items[free] = id; }
                        }
                    players.Add(new
                    {
                        k = J.Int(p, "scores", "kills"),
                        d = J.Int(p, "scores", "deaths"),
                        a = J.Int(p, "scores", "assists"),
                        cs = J.Int(p, "scores", "creepScore"),
                        w = Math.Round(J.Num(p, "scores", "wardScore"), 1),
                        lvl = J.Int(p, "level"),
                        it = items,
                        m = J.Bool(p, "isDead")
                    });
                }
            }
            return new
            {
                g = Math.Round(g, 1),
                v = Math.Round(v, 2),
                yo = new
                {
                    lvl = J.Int(ap, "level"),
                    oro = J.Int(ap, "currentGold"),
                    hab = new[]
                    {
                        J.Int(ap, "abilities", "Q", "abilityLevel"), J.Int(ap, "abilities", "W", "abilityLevel"),
                        J.Int(ap, "abilities", "E", "abilityLevel"), J.Int(ap, "abilities", "R", "abilityLevel")
                    }
                },
                p = players
            };
        }

        private void WriteData()
        {
            _lastWriteUtc = DateTime.UtcNow;
            try
            {
                var data = new Dictionary<string, object>
                {
                    ["version"] = 1,
                    ["creado"] = _startedAt.ToString("o", CultureInfo.InvariantCulture),
                    ["modo"] = GameMode,
                    ["mapa"] = _last != null ? J.Int(_last.Value, "gameData", "mapNumber") : 0,
                    ["yo"] = Me,
                    ["campeon"] = Champion,
                    ["campeonId"] = ChampionId,
                    ["equipo"] = Team,
                    ["resultado"] = Result,
                    ["duracion"] = Math.Round(GameTime, 1),
                    ["video"] = _recording ? "partida.mp4" : null,
                    ["errorVideo"] = _recorder.Error,
                    ["idPartida"] = GameId,
                    ["jugadores"] = _players,
                    ["sync"] = _sync,
                    ["instantaneas"] = _snapshots,
                    ["eventos"] = _events,
                    ["final"] = _last
                };
                WriteJson("datos.json", data);
            }
            catch (Exception ex) { Log.Error("No se pudieron guardar los datos de la partida", ex); }
        }

        private void WriteSummary(Dictionary<string, object> extra = null)
        {
            try
            {
                var mine = _players.FirstOrDefault(p => (bool)p["yo"]);
                int idx = mine != null ? _players.IndexOf(mine) : -1;
                string kda = "", cs = "";
                int lvl = 0;
                if (_last != null && idx >= 0)
                {
                    var arr = J.Arr(_last.Value, "allPlayers");
                    if (arr != null && arr.Value.GetArrayLength() > idx)
                    {
                        var p = arr.Value[idx];
                        kda = $"{J.Int(p, "scores", "kills")} / {J.Int(p, "scores", "deaths")} / {J.Int(p, "scores", "assists")}";
                        cs = J.Int(p, "scores", "creepScore").ToString(CultureInfo.InvariantCulture);
                        lvl = J.Int(p, "level");
                    }
                }
                var rival = _players.FirstOrDefault(p => mine != null && (string)p["equipo"] != (string)mine["equipo"] &&
                                                         !string.IsNullOrEmpty((string)mine["posicion"]) && (string)p["posicion"] == (string)mine["posicion"]);
                string video = Path.Combine(Folder, "partida.mp4");
                var summary = new Dictionary<string, object>
                {
                    ["carpeta"] = FolderName,
                    ["idPartida"] = GameId,
                    ["fecha"] = _startedAt.ToString("o", CultureInfo.InvariantCulture),
                    ["campeon"] = Champion,
                    ["campeonId"] = ChampionId,
                    ["rival"] = rival != null ? rival["campeon"] : null,
                    ["rivalId"] = rival != null ? rival["campeonId"] : null,
                    ["posicion"] = mine != null ? mine["posicion"] : "",
                    ["modo"] = GameMode,
                    ["duracion"] = Math.Round(GameTime, 1),
                    ["resultado"] = Result,
                    ["kda"] = kda,
                    ["cs"] = cs,
                    ["nivel"] = lvl,
                    ["video"] = File.Exists(video),
                    ["mb"] = File.Exists(video) ? Math.Round(new FileInfo(video).Length / 1048576.0, 1) : 0
                };
                if (extra != null) foreach (var kv in extra) summary[kv.Key] = kv.Value;
                WriteJson("resumen.json", summary);
            }
            catch (Exception ex) { Log.Error("No se pudo guardar el resumen de la partida", ex); }
        }

        private void WriteJson(string name, object data)
        {
            string path = Path.Combine(Folder, name);
            string tmp = path + ".tmp";
            File.WriteAllText(tmp, JsonSerializer.Serialize(data, JsonOut));
            if (File.Exists(path)) File.Delete(path);
            File.Move(tmp, path);
        }

        // Al empezar: el id de la partida, para pedir luego al cliente sus estadísticas.
        public async Task ReadGameIdAsync(CancellationToken ct)
        {
            try
            {
                using (var lcu = LcuClient.Connect())
                {
                    if (lcu == null) return;
                    string json = await lcu.GetAsync("/lol-gameflow/v1/session", ct).ConfigureAwait(false);
                    if (json == null) return;
                    using (var doc = JsonDocument.Parse(json))
                    {
                        long id = (long)J.Num(doc.RootElement, "gameData", "gameId");
                        if (id > 0) GameId = id;
                    }
                }
            }
            catch (Exception ex) { Log.Error("No se pudo leer el id de la partida", ex); }
        }

        // Para la grabación y guarda los datos. Devuelve cuando el vídeo ya está cerrado.
        // Tecla de clip: los últimos segundos hasta ahora (en tiempo de partida).
        public bool SaveHotkeyClip(int seconds)
        {
            if (!_recording || _recorder.VideoSeconds <= 0) return false;
            Clips.AddHotkeyClip(Folder, GameTime, seconds);
            Log.Info($"Clip de tecla guardado a las {GameTime:0} s");
            return true;
        }

        public async Task FinishAsync()
        {
            if (_recording)
            {
                string path = await _recorder.StopAsync().ConfigureAwait(false);
                if (path == null) _recording = File.Exists(Path.Combine(Folder, "partida.mp4"));
            }
            WriteData();
            if (File.Exists(Path.Combine(Folder, "partida.mp4"))) Clips.GenerateAuto(Folder, _settings, false);
            WriteSummary();
            Log.Info($"Partida guardada en {Folder}");
        }

        // Después de la partida el cliente de LoL tiene las estadísticas completas y la línea de
        // tiempo (oro y posiciones minuto a minuto). Tarda un poco en tenerlas: se reintenta.
        public async Task FetchClientDataAsync(CancellationToken ct)
        {
            try
            {
                LcuClient lcu = null;
                for (int i = 0; i < 12 && lcu == null; i++)
                {
                    lcu = LcuClient.Connect();
                    if (lcu == null) await Task.Delay(5000, ct).ConfigureAwait(false);
                }
                if (lcu == null) return;
                using (lcu)
                {
                    var extra = new Dictionary<string, object>();
                    for (int i = 0; i < 24; i++)
                    {
                        string eog = await lcu.GetAsync("/lol-end-of-game/v1/eog-stats-block", ct).ConfigureAwait(false);
                        if (eog != null)
                        {
                            using (var doc = JsonDocument.Parse(eog))
                            {
                                long id = (long)J.Num(doc.RootElement, "gameId");
                                if (GameId == 0 || id == GameId)
                                {
                                    if (GameId == 0 && id > 0) GameId = id;
                                    File.WriteAllText(Path.Combine(Folder, "cliente-fin.json"), eog);
                                    var teams = J.Arr(doc.RootElement, "teams");
                                    if (teams != null && Result == null)
                                        foreach (var t in teams.Value.EnumerateArray())
                                            if (J.Bool(t, "isPlayerTeam"))
                                                Result = J.Bool(t, "isWinningTeam") ? "Victoria" : "Derrota";
                                    break;
                                }
                            }
                        }
                        await Task.Delay(5000, ct).ConfigureAwait(false);
                    }

                    if (GameId > 0)
                    {
                        for (int i = 0; i < 18; i++)
                        {
                            string game = await lcu.GetAsync($"/lol-match-history/v1/games/{GameId}", ct).ConfigureAwait(false);
                            if (game != null)
                            {
                                File.WriteAllText(Path.Combine(Folder, "cliente-partida.json"), game);
                                string timeline = await lcu.GetAsync($"/lol-match-history/v1/game-timelines/{GameId}", ct).ConfigureAwait(false);
                                if (timeline != null) File.WriteAllText(Path.Combine(Folder, "cliente-linea.json"), timeline);
                                break;
                            }
                            await Task.Delay(10000, ct).ConfigureAwait(false);
                        }
                    }
                    WriteData();
                    WriteSummary(extra);
                }
            }
            catch (OperationCanceledException) { }
            catch (Exception ex) { Log.Error("No se pudieron leer los datos del cliente de LoL", ex); }
        }
    }
}
