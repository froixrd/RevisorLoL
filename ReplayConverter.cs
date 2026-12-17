using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Net.Http;
using System.Text;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;

namespace RevisorLoL
{
    internal sealed class ConversionStatus
    {
        public long IdPartida { get; set; }
        public string Carpeta { get; set; }
        public string Estado { get; set; }      // en cola | preparando | descargando | abriendo | grabando | guardando | lista | error | cancelada
        public string Mensaje { get; set; }
        public double Progreso { get; set; }    // 0..1
        public int EnCola { get; set; }
    }

    // Convierte el replay de una partida en vídeo: lo descarga con el cliente de LoL, lo abre en el
    // juego, pone la cámara siguiendo a tu campeón y lo graba de principio a fin, sincronizado.
    internal sealed class ReplayConverter : IDisposable
    {
        private const string Context = "{\"componentType\":\"replay-button_match-history\"}";
        private static readonly JsonSerializerOptions JsonOut = new JsonSerializerOptions();

        private readonly AppSettings _settings;
        private readonly ClientGames _games;
        private readonly Queue<Tuple<long, string>> _queue = new Queue<Tuple<long, string>>();
        private readonly object _lock = new object();
        private readonly SemaphoreSlim _signal = new SemaphoreSlim(0);
        private readonly CancellationTokenSource _appCts = new CancellationTokenSource();
        private CancellationTokenSource _current;
        private long _currentId;
        private readonly Task _loop;

        public event Action<ConversionStatus> StatusChanged;   // desde un hilo de fondo
        public bool Busy => _currentId != 0;

        public ReplayConverter(AppSettings settings, ClientGames games)
        {
            _settings = settings;
            _games = games;
            _loop = Task.Run(() => LoopAsync(_appCts.Token));
        }

        public void Enqueue(long gameId, string championId)
        {
            lock (_lock)
            {
                if (_currentId == gameId || _queue.Any(q => q.Item1 == gameId)) return;
                _queue.Enqueue(Tuple.Create(gameId, championId));
            }
            Publish(new ConversionStatus { IdPartida = gameId, Estado = "en cola", Mensaje = "En cola" });
            _signal.Release();
        }

        public void Cancel(long gameId)
        {
            lock (_lock)
            {
                if (_currentId == gameId) { _current?.Cancel(); return; }
                var rest = _queue.Where(q => q.Item1 != gameId).ToList();
                _queue.Clear();
                foreach (var q in rest) _queue.Enqueue(q);
            }
            Publish(new ConversionStatus { IdPartida = gameId, Estado = "cancelada", Mensaje = "Cancelada" });
        }

        private int Pending() { lock (_lock) return _queue.Count; }

        private void Publish(ConversionStatus st)
        {
            st.EnCola = Pending();
            try { StatusChanged?.Invoke(st); } catch (Exception ex) { Log.Error("Error al avisar de la conversión", ex); }
        }

        private async Task LoopAsync(CancellationToken app)
        {
            while (!app.IsCancellationRequested)
            {
                try { await _signal.WaitAsync(app).ConfigureAwait(false); }
                catch (OperationCanceledException) { break; }
                Tuple<long, string> job;
                lock (_lock)
                {
                    if (_queue.Count == 0) continue;
                    job = _queue.Dequeue();
                    _currentId = job.Item1;
                    _current = CancellationTokenSource.CreateLinkedTokenSource(app);
                }
                try { await ConvertAsync(job.Item1, job.Item2, _current.Token).ConfigureAwait(false); }
                catch (OperationCanceledException)
                {
                    Publish(new ConversionStatus { IdPartida = job.Item1, Estado = "cancelada", Mensaje = "Conversión cancelada" });
                }
                catch (Exception ex)
                {
                    Log.Error("Error convirtiendo el replay " + job.Item1, ex);
                    Publish(new ConversionStatus { IdPartida = job.Item1, Estado = "error", Mensaje = ex.Message });
                }
                finally
                {
                    lock (_lock) { _currentId = 0; _current?.Dispose(); _current = null; }
                }
            }
        }

        private async Task ConvertAsync(long gameId, string championId, CancellationToken ct)
        {
            var st = new ConversionStatus { IdPartida = gameId, Estado = "preparando", Mensaje = "Guardando los datos de la partida" };
            Publish(st);
            string folderName = await _games.SaveAsync(gameId, championId, ct).ConfigureAwait(false);
            string folder = Path.Combine(_settings.Grabaciones, folderName);
            st.Carpeta = folderName;

            string cfgPath;
            using (var lcu = LcuClient.Connect())
            {
                if (lcu == null) throw new InvalidOperationException("Abre el cliente de LoL (y entra en tu cuenta) para convertir el replay.");

                // 0) Que el cliente esté libre: sin partida, cola, replay abierto ni actualización.
                string clientVersion = await WaitUntilIdleAsync(lcu, st, ct).ConfigureAwait(false);
                var info = GameInfo.Read(folder);
                Log.Info($"Replay {gameId}: versión de la partida {info.Version}, cliente {clientVersion}, tipo {info.Type}, cola {info.Queue}");
                if (Patch(info.Version) != null && Patch(clientVersion) != null && Patch(info.Version) != Patch(clientVersion))
                    throw new InvalidOperationException($"Esta partida es del parche {Patch(info.Version)} y tu LoL ya está en el {Patch(clientVersion)}: Riot solo deja ver los replays del parche actual. Sus datos sí están guardados.");

                // 1) Descargar el replay (si no lo tienes ya).
                st.Estado = "descargando"; st.Mensaje = "Preparando la descarga del replay"; st.Progreso = 0; Publish(st);
                await DownloadAsync(lcu, gameId, info, st, ct).ConfigureAwait(false);

                // 2) Copia del .rofl junto a la partida.
                await CopyRoflAsync(lcu, gameId, folder, ct).ConfigureAwait(false);

                // 3) La Replay API tiene que estar activada en game.cfg antes de abrir el juego.
                cfgPath = await ReplayApi.EnsureEnabledAsync(lcu, ct).ConfigureAwait(false);

                // 4) Abrir el replay.
                st.Estado = "abriendo"; st.Mensaje = "Abriendo el replay en LoL"; st.Progreso = 0.05; Publish(st);
                await WatchAsync(lcu, gameId, ct).ConfigureAwait(false);
            }

            using (var api = new ReplayApi())
            {
                JsonElement pb = await WaitForReplayApiAsync(api, cfgPath, st, ct).ConfigureAwait(false);
                double length = J.Num(pb, "length");
                // Se graba solo hasta que cae el nexo (el replay sigue unos segundos más).
                double endAt = length;
                double official = GameDuration(folder);
                if (official > 60 && official < length) endAt = official;
                double speed = _settings.VelocidadConversion == 2 ? 2.0 : 1.0;

                // Al principio, en pausa, con la cámara siguiendo a tu campeón y sin la barra del replay.
                await Task.Delay(4000, ct).ConfigureAwait(false);
                await api.PostAsync("replay/playback", "{\"paused\":true,\"time\":0.0}", ct).ConfigureAwait(false);
                await FollowAsync(api, folder, ct).ConfigureAwait(false);
                await Task.Delay(2500, ct).ConfigureAwait(false);

                var sync = new List<double[]>();
                string video = Path.Combine(folder, "partida.mp4");
                if (File.Exists(video)) File.Delete(video);
                bool ok = false;
                var recorder = await StartRecorderAsync(video, speed == 1.0 && _settings.GrabarSonido, ct).ConfigureAwait(false);
                try
                {
                    await api.PostAsync("replay/playback", "{\"paused\":false,\"speed\":" + speed.ToString(System.Globalization.CultureInfo.InvariantCulture) + "}", ct).ConfigureAwait(false);

                    st.Estado = "grabando";
                    var deadline = DateTime.UtcNow.AddSeconds(length / speed + 300);
                    double lastG = -1;
                    while (true)
                    {
                        ct.ThrowIfCancellationRequested();
                        if (recorder.Error != null) throw new InvalidOperationException(recorder.Error);
                        if (!LiveClient.GameRunning()) throw new InvalidOperationException("Se cerró el juego antes de terminar el replay.");
                        var p = await api.GetAsync("replay/playback", ct).ConfigureAwait(false);
                        if (p != null)
                        {
                            double g = J.Num(p.Value, "time");
                            double v = recorder.VideoSeconds;
                            if (g - lastG >= 2 || sync.Count == 0) { sync.Add(new[] { Math.Round(v, 2), Math.Round(g, 2) }); lastG = g; }
                            st.Progreso = 0.05 + 0.93 * Math.Min(1, g / endAt);
                            st.Mensaje = $"Grabando el replay: {Clock(g)} de {Clock(endAt)}";
                            Publish(st);
                            if (g >= endAt - 0.25)
                            {
                                sync.Add(new[] { Math.Round(recorder.VideoSeconds, 2), Math.Round(g, 2) });
                                ok = true; break;
                            }
                            if (J.Bool(p.Value, "paused") && !J.Bool(p.Value, "seeking"))
                                await api.PostAsync("replay/playback", "{\"paused\":false}", ct).ConfigureAwait(false);
                        }
                        if (DateTime.UtcNow > deadline) throw new TimeoutException("El replay tardó demasiado.");
                        await Task.Delay(lastG >= endAt - 5 ? 200 : 1000, ct).ConfigureAwait(false);
                    }
                }
                finally
                {
                    st.Estado = "guardando"; st.Mensaje = "Guardando el vídeo"; Publish(st);
                    await recorder.StopAsync().ConfigureAwait(false);
                    CloseGame();
                    if (!ok && File.Exists(video))
                    {
                        try { File.Delete(video); } catch { }
                    }
                }

                // 5) Datos: vídeo + sincronización.
                UpdateData(folder, sync, speed);
                ClientGames.UpdateSummary(folder, new Dictionary<string, object>
                {
                    ["video"] = File.Exists(video),
                    ["mb"] = File.Exists(video) ? Math.Round(new FileInfo(video).Length / 1048576.0, 1) : 0,
                    ["replay"] = File.Exists(Path.Combine(folder, "partida.rofl"))
                });
                if (File.Exists(video)) Clips.GenerateAuto(folder, _settings, true);
                Storage.Enforce(_settings);
                st.Estado = "lista"; st.Mensaje = "Vídeo listo"; st.Progreso = 1; Publish(st);
                Log.Info($"Replay {gameId} convertido en {folder}");
            }
        }

        private static readonly string[] IdlePhases = { "None", "Lobby", "EndOfGame", "PreEndOfGame", "WaitingForStats", "TerminatedInError", "FailedToLaunch" };

        private static string Patch(string version)
        {
            if (string.IsNullOrEmpty(version)) return null;
            var parts = version.Split('.');
            return parts.Length >= 2 ? parts[0] + "." + parts[1] : null;
        }

        // Espera a que no estés jugando ni en cola. Devuelve la versión del juego instalada.
        private async Task<string> WaitUntilIdleAsync(LcuClient lcu, ConversionStatus st, CancellationToken ct)
        {
            bool announced = false;
            while (true)
            {
                ct.ThrowIfCancellationRequested();
                var cfg = await lcu.SendAsync("GET", "/lol-replays/v1/configuration", null, ct).ConfigureAwait(false);
                if (cfg.Status == 0) throw new InvalidOperationException("El cliente de LoL no contesta. Ábrelo (o reinícialo) y vuelve a intentarlo.");
                bool playing = false, patching = false, replay = false;
                string version = null;
                if (cfg.Ok)
                {
                    using (var d = JsonDocument.Parse(cfg.Body))
                    {
                        var r = d.RootElement;
                        version = J.Str(r, "gameVersion");
                        playing = J.Bool(r, "isPlayingGame"); patching = J.Bool(r, "isPatching"); replay = J.Bool(r, "isPlayingReplay");
                        if (r.TryGetProperty("isLoggedIn", out var li) && li.ValueKind == JsonValueKind.False)
                            throw new InvalidOperationException("Entra en tu cuenta en el cliente de LoL y vuelve a intentarlo.");
                        if (r.TryGetProperty("isReplaysEnabled", out var re) && re.ValueKind == JsonValueKind.False)
                            throw new InvalidOperationException("Los replays están desactivados ahora mismo en LoL (lo decide Riot). Prueba más tarde.");
                    }
                }
                else Log.Info("Configuración de replays: " + cfg);
                if (replay) throw new InvalidOperationException("Ya hay un replay abierto en LoL. Ciérralo y vuelve a convertir.");

                string phase = (await lcu.GetAsync("/lol-gameflow/v1/gameflow-phase", ct).ConfigureAwait(false))?.Trim().Trim('"');
                bool busy = playing || patching || (phase != null && Array.IndexOf(IdlePhases, phase) < 0) || LiveClient.GameRunning();
                if (!busy) return version;
                if (!announced) Log.Info($"Conversión en espera: fase {phase}, jugando {playing}, actualizando {patching}");
                announced = true;
                st.Estado = "en cola";
                st.Mensaje = patching ? "Esperando a que LoL termine de actualizarse" : "Esperando a que termines de jugar";
                Publish(st);
                await Task.Delay(10000, ct).ConfigureAwait(false);
            }
        }

        // Datos de la partida que el cliente necesita para preparar su replay.
        private sealed class GameInfo
        {
            public string Version, Type = "MATCHED_GAME";
            public int Queue;
            public long EndMs;

            public static GameInfo Read(string folder)
            {
                var g = new GameInfo();
                string path = Path.Combine(folder, "cliente-partida.json");
                if (!File.Exists(path)) return g;
                using (var d = JsonDocument.Parse(File.ReadAllText(path)))
                {
                    var r = d.RootElement;
                    g.Version = J.Str(r, "gameVersion");
                    g.Type = J.Str(r, "gameType") ?? "MATCHED_GAME";
                    g.Queue = J.Int(r, "queueId");
                    long created = (long)J.Num(r, "gameCreation");
                    long end = (long)J.Num(r, "gameEndTimestamp");
                    g.EndMs = end > 0 ? end : created + (long)(J.Num(r, "gameDuration") * 1000);
                }
                return g;
            }
        }

        // El cliente solo descarga un replay si antes tiene su "ficha" local (la crea al abrir tu historial).
        private static async Task<bool> CreateMetadataAsync(LcuClient lcu, long gameId, GameInfo info, CancellationToken ct)
        {
            if (string.IsNullOrEmpty(info.Version)) { Log.Info("Sin versión de la partida: no se puede preparar el replay"); return false; }
            string body = JsonSerializer.Serialize(new { gameVersion = info.Version, gameType = info.Type, queueId = info.Queue, gameEnd = info.EndMs });
            string v = Uri.EscapeDataString(info.Version), t = Uri.EscapeDataString(info.Type);
            var attempts = new[]
            {
                Tuple.Create($"/lol-replays/v2/metadata/{gameId}/create", body),
                Tuple.Create($"/lol-replays/v1/metadata/{gameId}/create/gameVersion/{v}/gameType/{t}/queueId/{info.Queue}", "{}"),
                Tuple.Create($"/lol-replays/v1/metadata/{gameId}/create/game-version/{v}/game-type/{t}/queue-id/{info.Queue}", "{}")
            };
            foreach (var a in attempts)
            {
                var r = await lcu.SendAsync("POST", a.Item1, a.Item2, ct).ConfigureAwait(false);
                Log.Info($"Crear ficha del replay {a.Item1}: {r}");
                if (r.Ok) return true;
            }
            return false;
        }

        private static async Task<bool> RequestDownloadAsync(LcuClient lcu, long gameId, CancellationToken ct)
        {
            foreach (string path in new[] { $"/lol-replays/v1/rofls/{gameId}/download", $"/lol-replays/v1/rofls/{gameId}/download/graceful" })
            {
                var r = await lcu.SendAsync("POST", path, Context, ct).ConfigureAwait(false);
                Log.Info($"Pedir descarga {path}: {r}");
                if (r.Ok) return true;
            }
            return false;
        }

        private async Task DownloadAsync(LcuClient lcu, long gameId, GameInfo info, ConversionStatus st, CancellationToken ct)
        {
            bool created = false;
            int requests = 0;
            DateTime lastRequest = DateTime.MinValue, lastChange = DateTime.UtcNow, start = DateTime.UtcNow;
            string lastState = null;
            int lastProgress = -1;
            while (true)
            {
                ct.ThrowIfCancellationRequested();
                var r = await lcu.SendAsync("GET", $"/lol-replays/v1/metadata/{gameId}", null, ct).ConfigureAwait(false);
                if (r.Status == 0) throw new InvalidOperationException("Se perdió la conexión con el cliente de LoL durante la descarga.");
                if (!r.Ok)
                {
                    // 404 = el cliente todavía no tiene la ficha de esta partida: se crea.
                    if (!created)
                    {
                        Log.Info($"Replay {gameId} sin ficha en el cliente ({r}); creándola");
                        created = true;
                        if (!await CreateMetadataAsync(lcu, gameId, info, ct).ConfigureAwait(false))
                            throw new InvalidOperationException("El cliente de LoL no quiso preparar el replay de esta partida. Abre la partida en el historial del cliente, pulsa descargar y vuelve a convertir.");
                        await Task.Delay(1000, ct).ConfigureAwait(false);
                        continue;
                    }
                    if (DateTime.UtcNow - start > TimeSpan.FromSeconds(30))
                        throw new InvalidOperationException("El cliente de LoL no encuentra el replay de esta partida (" + r + ").");
                    await Task.Delay(1000, ct).ConfigureAwait(false);
                    continue;
                }

                string state; int progress;
                using (var d = JsonDocument.Parse(r.Body)) { state = J.Str(d.RootElement, "state") ?? ""; progress = J.Int(d.RootElement, "downloadProgress"); }
                if (state != lastState) { Log.Info($"Replay {gameId}: estado {state}"); lastState = state; lastChange = DateTime.UtcNow; }

                switch (state)
                {
                    case "watch":
                        return;
                    case "download":
                    case "retryDownload":
                    case "error":
                        if (DateTime.UtcNow - lastRequest > TimeSpan.FromSeconds(20))
                        {
                            if (requests >= 3)
                                throw new InvalidOperationException("El cliente de LoL no consigue descargar este replay. Prueba a descargarlo desde el historial del cliente y vuelve a convertir.");
                            requests++;
                            lastRequest = DateTime.UtcNow;
                            if (!await RequestDownloadAsync(lcu, gameId, ct).ConfigureAwait(false) && requests >= 3)
                                throw new InvalidOperationException("El cliente de LoL rechazó la descarga del replay.");
                        }
                        st.Mensaje = "Pidiendo el replay a Riot";
                        break;
                    case "downloading":
                        if (progress >= 0 && progress <= 100)
                        {
                            if (progress != lastProgress) { lastProgress = progress; lastChange = DateTime.UtcNow; }
                            st.Mensaje = $"Descargando el replay ({progress} %)";
                            st.Progreso = progress / 100.0 * 0.05;
                        }
                        else st.Mensaje = "Descargando el replay";
                        break;
                    case "checking":
                    case "found":
                        st.Mensaje = "Buscando el replay";
                        // Si se queda aquí, se pide la descarga igualmente.
                        if (DateTime.UtcNow - lastChange > TimeSpan.FromSeconds(15) && DateTime.UtcNow - lastRequest > TimeSpan.FromSeconds(30) && requests < 3)
                        {
                            requests++; lastRequest = DateTime.UtcNow;
                            await RequestDownloadAsync(lcu, gameId, ct).ConfigureAwait(false);
                        }
                        break;
                    case "incompatible":
                    case "unsupported":
                        throw new InvalidOperationException("Este replay es de otro parche y LoL ya no puede abrirlo. Sus datos sí están guardados.");
                    case "missingOrExpired":
                    case "lost":
                        throw new InvalidOperationException("Riot ya no tiene el replay de esta partida (caducan con el tiempo). Sus datos sí están guardados.");
                    default:
                        st.Mensaje = "Preparando el replay";
                        break;
                }
                Publish(st);
                if (DateTime.UtcNow - lastChange > TimeSpan.FromMinutes(3))
                    throw new TimeoutException($"La descarga del replay no avanza (estado \"{state}\"). Prueba a descargarlo desde el historial del cliente de LoL y vuelve a convertir.");
                await Task.Delay(1000, ct).ConfigureAwait(false);
            }
        }

        // Pide al cliente que abra el replay y comprueba que de verdad lo lanza.
        private static async Task WatchAsync(LcuClient lcu, long gameId, CancellationToken ct)
        {
            var r = await lcu.SendAsync("POST", $"/lol-replays/v1/rofls/{gameId}/watch", Context, ct).ConfigureAwait(false);
            Log.Info($"Abrir replay {gameId}: {r}");
            if (!r.Ok) throw new InvalidOperationException($"El cliente de LoL no quiso abrir el replay ({(r.Status == 0 ? "no contesta" : "código " + r.Status)}).");
            var until = DateTime.UtcNow.AddSeconds(45);
            while (DateTime.UtcNow < until)
            {
                ct.ThrowIfCancellationRequested();
                string watch = (await lcu.GetAsync("/lol-gameflow/v1/watch", ct).ConfigureAwait(false))?.Trim().Trim('"');
                if (watch == "WatchFailedToLaunch") throw new InvalidOperationException("LoL no pudo abrir el replay. Prueba a abrirlo una vez desde el historial del cliente y vuelve a convertir.");
                if (watch == "WatchStarted" || watch == "WatchInProgress" || LiveClient.GameRunning()) return;
                await Task.Delay(1000, ct).ConfigureAwait(false);
            }
            Log.Info("El cliente no confirmó que abría el replay; se sigue esperando al juego");
        }

        // Espera a que el juego cargue el replay y su API conteste.
        private async Task<JsonElement> WaitForReplayApiAsync(ReplayApi api, string cfgPath, ConversionStatus st, CancellationToken ct)
        {
            var until = DateTime.UtcNow.AddMinutes(4);
            DateTime? notFoundSince = null;
            int lastStatus = -1;
            while (true)
            {
                ct.ThrowIfCancellationRequested();
                var r = await api.SendGetAsync("replay/playback", ct).ConfigureAwait(false);
                if (r.Status != lastStatus) { Log.Info("Replay API: " + r); lastStatus = r.Status; }
                if (r.Ok)
                {
                    using (var d = JsonDocument.Parse(r.Body))
                        if (J.Num(d.RootElement, "length") > 0) return d.RootElement.Clone();
                    notFoundSince = null;
                }
                else if (r.Status == 404 || r.Status == 403)
                {
                    // El juego ya contesta (datos de la partida) pero no deja controlar el replay: API desactivada.
                    var live = await api.SendGetAsync("liveclientdata/gamestats", ct).ConfigureAwait(false);
                    if (live.Ok) { notFoundSince = notFoundSince ?? DateTime.UtcNow; }
                    if (notFoundSince != null && DateTime.UtcNow - notFoundSince > TimeSpan.FromSeconds(40))
                    {
                        CloseGame();
                        throw new InvalidOperationException("LoL abrió el replay pero no deja controlarlo porque la Replay API está desactivada. " +
                            (cfgPath != null ? $"Ya la he activado en {cfgPath}: cierra el cliente de LoL del todo, vuelve a abrirlo y convierte otra vez."
                                             : "No encontré la carpeta de LoL para activarla (Config\\game.cfg, EnableReplayApi=1 en [General])."));
                    }
                }
                else if (!LiveClient.GameRunning() && DateTime.UtcNow > until.AddMinutes(-3))
                {
                    // Pasado un minuto sin juego abierto: LoL no llegó a lanzar el replay.
                    throw new InvalidOperationException("LoL no llegó a abrir el replay. Prueba a abrirlo una vez desde el historial del cliente y vuelve a convertir.");
                }
                st.Mensaje = LiveClient.GameRunning() ? "Cargando el replay" : "Abriendo el replay en LoL";
                Publish(st);
                if (DateTime.UtcNow > until)
                {
                    CloseGame();
                    throw new TimeoutException("El replay no terminó de cargar en 4 minutos. Vuelve a intentarlo.");
                }
                await Task.Delay(1000, ct).ConfigureAwait(false);
            }
        }

        // Graba solo la ventana del juego (puedes seguir usando el PC) y solo su sonido.
        // Si algo falla, prueba sin sonido y, al final, grabando la pantalla donde está el juego.
        private async Task<GameRecorder> StartRecorderAsync(string video, bool sound, CancellationToken ct)
        {
            var attempts = new List<Tuple<string, bool>>();
            if (sound) attempts.Add(Tuple.Create("ventana", true));
            attempts.Add(Tuple.Create("ventana", false));
            attempts.Add(Tuple.Create("pantalla", false));
            string error = "El grabador no arrancó";
            foreach (var attempt in attempts)
            {
                ct.ThrowIfCancellationRequested();
                var rec = new GameRecorder();
                bool started;
                using (var game = LiveClient.GameProcess())
                {
                    if (game == null) throw new InvalidOperationException("Se cerró el replay antes de empezar a grabar.");
                    var s = new AppSettings
                    {
                        Fps = _settings.Fps,
                        CalidadMbps = _settings.CalidadMbps,
                        LimitarA1080p = _settings.LimitarA1080p,
                        GrabarSonido = attempt.Item2,
                        SoloSonidoDelJuego = true,
                        GrabarMicrofono = false,
                        QueGrabar = attempt.Item1,
                        Codec = _settings.Codec,
                        CodificacionHardware = _settings.CodificacionHardware
                    };
                    started = rec.TryStart(video, s, game);
                }
                if (started)
                {
                    var until = DateTime.UtcNow.AddSeconds(15);
                    while (rec.VideoSeconds <= 0 && rec.Error == null && DateTime.UtcNow < until)
                        await Task.Delay(100, ct).ConfigureAwait(false);
                    if (rec.VideoSeconds > 0 && rec.Error == null)
                    {
                        Log.Info($"Grabando el replay ({attempt.Item1}{(attempt.Item2 ? ", con sonido" : ", sin sonido")})");
                        return rec;
                    }
                    error = rec.Error ?? error;
                    await rec.StopAsync().ConfigureAwait(false);
                }
                else error = rec.Error ?? error;
                try { if (File.Exists(video)) File.Delete(video); } catch { }
                Log.Info($"No se pudo grabar el replay ({attempt.Item1}, sonido {attempt.Item2}): {error}");
            }
            throw new InvalidOperationException(error);
        }

        private static double GameDuration(string folder)
        {
            try
            {
                string path = Path.Combine(folder, "cliente-partida.json");
                if (!File.Exists(path)) return 0;
                using (var d = JsonDocument.Parse(File.ReadAllText(path))) return J.Num(d.RootElement, "gameDuration");
            }
            catch { return 0; }
        }

        private static string Clock(double s) => $"{(int)s / 60:00}:{(int)s % 60:00}";

        private static async Task CopyRoflAsync(LcuClient lcu, long gameId, string folder, CancellationToken ct)
        {
            try
            {
                string dest = Path.Combine(folder, "partida.rofl");
                if (File.Exists(dest)) return;
                string json = await lcu.GetAsync("/lol-replays/v1/rofls/path", ct).ConfigureAwait(false);
                string dir = json?.Trim().Trim('"').Replace("\\\\", "\\").Replace("/", "\\");
                if (string.IsNullOrEmpty(dir) || !Directory.Exists(dir))
                    dir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments), "League of Legends", "Replays");
                if (!Directory.Exists(dir)) return;
                var file = Directory.EnumerateFiles(dir, "*-" + gameId + ".rofl").FirstOrDefault();
                if (file != null) await Task.Run(() => File.Copy(file, dest, true), ct).ConfigureAwait(false);
            }
            catch (Exception ex) { Log.Error("No se pudo copiar el .rofl", ex); }
        }

        // La cámara sigue a tu campeón (como cuando la bloqueas jugando).
        private static async Task FollowAsync(ReplayApi api, string folder, CancellationToken ct)
        {
            var names = new List<string>();
            try
            {
                string datos = Path.Combine(folder, "datos.json");
                using (var d = JsonDocument.Parse(File.ReadAllText(datos)))
                {
                    string n = J.Str(d.RootElement, "yoNombre");
                    if (!string.IsNullOrEmpty(n)) names.Add(n);
                    string yo = J.Str(d.RootElement, "yo");
                    if (!string.IsNullOrEmpty(yo)) names.Add(yo.Split('#')[0]);
                    string champ = J.Str(d.RootElement, "campeon") ?? J.Str(d.RootElement, "campeonId");
                    if (!string.IsNullOrEmpty(champ)) names.Add(champ);
                }
            }
            catch { }
            await api.PostAsync("replay/render", "{\"interfaceReplay\":false,\"interfaceTimeline\":false}", ct).ConfigureAwait(false);
            foreach (string name in names.Distinct())
            {
                string body = "{\"cameraMode\":\"fps\",\"cameraAttached\":true,\"selectionOffset\":{\"x\":0,\"y\":1911.85,\"z\":-1200},\"selectionName\":" +
                              JsonSerializer.Serialize(name) + "}";
                await api.PostAsync("replay/render", body, ct).ConfigureAwait(false);
                await Task.Delay(500, ct).ConfigureAwait(false);
                var r = await api.GetAsync("replay/render", ct).ConfigureAwait(false);
                if (r != null && string.Equals(J.Str(r.Value, "selectionName"), name, StringComparison.OrdinalIgnoreCase)) return;
            }
            Log.Info("No se pudo fijar la cámara en tu campeón; se graba con la cámara del espectador");
        }

        private static void UpdateData(string folder, List<double[]> sync, double speed)
        {
            string path = Path.Combine(folder, "datos.json");
            var data = new Dictionary<string, object>();
            if (File.Exists(path))
                using (var doc = JsonDocument.Parse(File.ReadAllText(path)))
                    foreach (var p in doc.RootElement.EnumerateObject()) data[p.Name] = p.Value.Clone();
            bool hasVideo = File.Exists(Path.Combine(folder, "partida.mp4"));
            data["video"] = hasVideo ? "partida.mp4" : null;
            data["sync"] = sync;
            data["velocidadGrabacion"] = speed;
            data["videoDesde"] = "replay";
            ClientGames.WriteJson(path, data);
        }

        private static void CloseGame()
        {
            using (var p = LiveClient.GameProcess())
            {
                if (p == null) return;
                try
                {
                    p.CloseMainWindow();
                    if (!p.WaitForExit(8000)) p.Kill();
                }
                catch (Exception ex) { Log.Error("No se pudo cerrar el replay", ex); }
            }
        }

        public void Dispose()
        {
            _appCts.Cancel();
            lock (_lock) _current?.Cancel();
            try { _loop.Wait(TimeSpan.FromSeconds(70)); } catch { }
        }
    }

    // API del juego para controlar los replays (https://127.0.0.1:2999/replay/...).
    internal sealed class ReplayApi : IDisposable
    {
        private readonly HttpClient _http;

        public ReplayApi()
        {
            var handler = new HttpClientHandler
            {
                ServerCertificateCustomValidationCallback = (req, cert, chain, errors) => req.RequestUri.Host == "127.0.0.1"
            };
            _http = new HttpClient(handler) { BaseAddress = new Uri("https://127.0.0.1:2999/"), Timeout = TimeSpan.FromSeconds(5) };
        }

        public async Task<JsonElement?> GetAsync(string path, CancellationToken ct)
        {
            try
            {
                using (var resp = await _http.GetAsync(path, ct).ConfigureAwait(false))
                {
                    if (!resp.IsSuccessStatusCode) return null;
                    string json = await resp.Content.ReadAsStringAsync().ConfigureAwait(false);
                    using (var doc = JsonDocument.Parse(json)) return doc.RootElement.Clone();
                }
            }
            catch (OperationCanceledException) when (!ct.IsCancellationRequested) { return null; }
            catch (HttpRequestException) { return null; }
            catch (JsonException) { return null; }
        }

        public async Task<bool> PostAsync(string path, string json, CancellationToken ct)
        {
            try
            {
                using (var content = new StringContent(json, Encoding.UTF8, "application/json"))
                using (var resp = await _http.PostAsync(path, content, ct).ConfigureAwait(false))
                    return resp.IsSuccessStatusCode;
            }
            catch (OperationCanceledException) when (!ct.IsCancellationRequested) { return false; }
            catch (HttpRequestException) { return false; }
        }

        // GET con código y texto (código 0 = el juego aún no contesta).
        public async Task<LcuResponse> SendGetAsync(string path, CancellationToken ct)
        {
            try
            {
                using (var resp = await _http.GetAsync(path, ct).ConfigureAwait(false))
                    return new LcuResponse((int)resp.StatusCode, await resp.Content.ReadAsStringAsync().ConfigureAwait(false));
            }
            catch (OperationCanceledException) when (!ct.IsCancellationRequested) { return new LcuResponse(0, "tiempo agotado"); }
            catch (HttpRequestException ex) { return new LcuResponse(0, ex.Message); }
        }

        // Activa "EnableReplayApi=1" en [General] de Config\game.cfg (guarda una copia la primera vez).
        // Devuelve el archivo que se usará, o null si no se encontró la instalación de LoL.
        public static async Task<string> EnsureEnabledAsync(LcuClient lcu, CancellationToken ct)
        {
            var dirs = new List<string>();
            string fromClient = await lcu.InstallDirectoryAsync(ct).ConfigureAwait(false);
            if (fromClient != null) dirs.Add(fromClient);
            dirs.AddRange(LcuClient.InstallDirectoryHints());
            string first = null;
            foreach (string dir in dirs.Distinct(StringComparer.OrdinalIgnoreCase))
            {
                string configDir = Path.Combine(dir, "Config");
                if (!Directory.Exists(configDir)) continue;
                string cfg = Path.Combine(configDir, "game.cfg");
                try
                {
                    Enable(cfg);
                    first = first ?? cfg;
                }
                catch (Exception ex) { Log.Error("No se pudo activar la Replay API en " + cfg, ex); }
            }
            if (first == null) Log.Info("No se encontró la carpeta Config de LoL en: " + string.Join("; ", dirs));
            return first;
        }

        internal static void Enable(string cfg)
        {
            var lines = File.Exists(cfg) ? File.ReadAllLines(cfg).ToList() : new List<string>();
            int general = lines.FindIndex(l => l.Trim().Equals("[General]", StringComparison.OrdinalIgnoreCase));
            int end = lines.Count;
            if (general >= 0)
                for (int i = general + 1; i < lines.Count; i++)
                    if (lines[i].TrimStart().StartsWith("[")) { end = i; break; }
            bool already = general >= 0 && lines.Skip(general + 1).Take(end - general - 1)
                .Any(l => l.Replace(" ", "").Equals("EnableReplayApi=1", StringComparison.OrdinalIgnoreCase));
            if (already) { Log.Info("Replay API ya activada en " + cfg); return; }

            string backup = cfg + ".revisor-copia";
            if (File.Exists(cfg) && !File.Exists(backup)) File.Copy(cfg, backup);
            // Quita la opción de donde esté y la pone en [General].
            for (int i = lines.Count - 1; i >= 0; i--)
                if (lines[i].Replace(" ", "").StartsWith("EnableReplayApi=", StringComparison.OrdinalIgnoreCase)) lines.RemoveAt(i);
            general = lines.FindIndex(l => l.Trim().Equals("[General]", StringComparison.OrdinalIgnoreCase));
            if (general < 0) { lines.Insert(0, "[General]"); general = 0; }
            lines.Insert(general + 1, "EnableReplayApi=1");

            var attrs = File.Exists(cfg) ? File.GetAttributes(cfg) : FileAttributes.Normal;
            if ((attrs & FileAttributes.ReadOnly) != 0) File.SetAttributes(cfg, attrs & ~FileAttributes.ReadOnly);
            File.WriteAllLines(cfg, lines);
            if ((attrs & FileAttributes.ReadOnly) != 0) File.SetAttributes(cfg, attrs);
            Log.Info("Replay API activada en " + cfg);
        }

        public void Dispose() => _http.Dispose();
    }
}
