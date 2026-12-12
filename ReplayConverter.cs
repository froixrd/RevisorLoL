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

            // No molestar mientras juegas: se espera a que no haya cola, selección ni partida.
            while (true)
            {
                string phase = await PhaseAsync(ct).ConfigureAwait(false);
                if (phase == null || phase == "None" || phase == "Lobby" || phase == "EndOfGame" || phase == "PreEndOfGame" || phase == "WaitingForStats") break;
                st.Estado = "en cola"; st.Mensaje = "Esperando a que termines de jugar";
                Publish(st);
                await Task.Delay(10000, ct).ConfigureAwait(false);
            }
            if (LiveClient.GameRunning()) throw new InvalidOperationException("Cierra la partida o el replay que tienes abierto y vuelve a intentarlo.");

            using (var lcu = LcuClient.Connect())
            {
                if (lcu == null) throw new InvalidOperationException("Abre el cliente de LoL para convertir el replay.");

                // 1) Descargar el replay si hace falta.
                st.Estado = "descargando"; st.Mensaje = "Descargando el replay"; Publish(st);
                bool requested = false;
                var until = DateTime.UtcNow.AddMinutes(4);
                while (true)
                {
                    ct.ThrowIfCancellationRequested();
                    string meta = await lcu.GetAsync($"/lol-replays/v1/metadata/{gameId}", ct).ConfigureAwait(false);
                    string state = null; double progress = 0;
                    if (meta != null) using (var d = JsonDocument.Parse(meta)) { state = J.Str(d.RootElement, "state"); progress = J.Num(d.RootElement, "downloadProgress"); }
                    if (state == "watch") break;
                    if (state == "incompatible" || state == "missingOrExpired" || state == "lost" || state == "unsupported" || state == "error")
                        throw new InvalidOperationException("Este replay ya no se puede ver en LoL (es de otro parche o ha caducado). Los datos de la partida sí quedan guardados.");
                    if (!requested && (state == "download" || state == "retryDownload" || state == "found"))
                    {
                        await PostAsync(lcu, $"/lol-replays/v1/rofls/{gameId}/download/graceful", Context, ct).ConfigureAwait(false);
                        requested = true;
                    }
                    st.Progreso = progress / 100.0 * 0.05;
                    Publish(st);
                    if (DateTime.UtcNow > until) throw new TimeoutException("El replay no terminó de descargarse.");
                    await Task.Delay(1000, ct).ConfigureAwait(false);
                }

                // 2) Copia del .rofl junto a la partida.
                await CopyRoflAsync(lcu, gameId, folder, ct).ConfigureAwait(false);

                // 3) La Replay API tiene que estar activada en game.cfg antes de abrir el juego.
                ReplayApi.EnsureEnabled();

                // 4) Abrir el replay.
                st.Estado = "abriendo"; st.Mensaje = "Abriendo el replay en LoL"; st.Progreso = 0.05; Publish(st);
                await PostAsync(lcu, $"/lol-replays/v1/rofls/{gameId}/watch", Context, ct).ConfigureAwait(false);
            }

            using (var api = new ReplayApi())
            {
                JsonElement pb = default;
                var openUntil = DateTime.UtcNow.AddMinutes(4);
                while (true)
                {
                    ct.ThrowIfCancellationRequested();
                    var p = await api.GetAsync("replay/playback", ct).ConfigureAwait(false);
                    if (p != null && J.Num(p.Value, "length") > 0) { pb = p.Value; break; }
                    if (DateTime.UtcNow > openUntil)
                        throw new TimeoutException("El replay no se abrió. ¿Tienes activada la Replay API? Cierra LoL del todo y vuelve a intentarlo.");
                    await Task.Delay(1000, ct).ConfigureAwait(false);
                }
                double length = J.Num(pb, "length");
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
                            st.Progreso = 0.05 + 0.93 * Math.Min(1, g / length);
                            st.Mensaje = $"Grabando el replay: {Clock(g)} de {Clock(length)}";
                            Publish(st);
                            if (g >= length - 0.6) { ok = true; break; }
                            if (J.Bool(p.Value, "paused") && !J.Bool(p.Value, "seeking"))
                                await api.PostAsync("replay/playback", "{\"paused\":false}", ct).ConfigureAwait(false);
                        }
                        if (DateTime.UtcNow > deadline) throw new TimeoutException("El replay tardó demasiado.");
                        await Task.Delay(1000, ct).ConfigureAwait(false);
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
                st.Estado = "lista"; st.Mensaje = "Vídeo listo"; st.Progreso = 1; Publish(st);
                Log.Info($"Replay {gameId} convertido en {folder}");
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
                        QueGrabar = attempt.Item1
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

        private static string Clock(double s) => $"{(int)s / 60:00}:{(int)s % 60:00}";

        private async Task<string> PhaseAsync(CancellationToken ct)
        {
            using (var lcu = LcuClient.Connect())
            {
                if (lcu == null) return null;
                string json = await lcu.GetAsync("/lol-gameflow/v1/gameflow-phase", ct).ConfigureAwait(false);
                return json?.Trim().Trim('"');
            }
        }

        private static async Task PostAsync(LcuClient lcu, string path, string body, CancellationToken ct)
        {
            bool ok = await lcu.PostAsync(path, body, ct).ConfigureAwait(false);
            if (!ok) Log.Error("El cliente de LoL rechazó " + path);
        }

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

        // Activa "EnableReplayApi=1" en Config\game.cfg de la instalación de LoL (guarda una copia la primera vez).
        public static void EnsureEnabled()
        {
            foreach (string cfg in ConfigFiles())
            {
                try
                {
                    var lines = File.Exists(cfg) ? File.ReadAllLines(cfg).ToList() : new List<string>();
                    if (lines.Any(l => l.Replace(" ", "").Equals("EnableReplayApi=1", StringComparison.OrdinalIgnoreCase))) continue;
                    string backup = cfg + ".revisor-copia";
                    if (File.Exists(cfg) && !File.Exists(backup)) File.Copy(cfg, backup);
                    lines.RemoveAll(l => l.Replace(" ", "").StartsWith("EnableReplayApi=", StringComparison.OrdinalIgnoreCase));
                    int general = lines.FindIndex(l => l.Trim().Equals("[General]", StringComparison.OrdinalIgnoreCase));
                    if (general < 0) { lines.Insert(0, "[General]"); general = 0; }
                    lines.Insert(general + 1, "EnableReplayApi=1");
                    File.WriteAllLines(cfg, lines);
                    Log.Info("Replay API activada en " + cfg);
                }
                catch (Exception ex) { Log.Error("No se pudo activar la Replay API en " + cfg, ex); }
            }
        }

        private static IEnumerable<string> ConfigFiles()
        {
            var dirs = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach (string name in new[] { "LeagueClientUx", "LeagueClient" })
            {
                foreach (var p in Process.GetProcessesByName(name))
                {
                    try { dirs.Add(Path.GetDirectoryName(p.MainModule.FileName)); } catch { }
                    finally { p.Dispose(); }
                }
            }
            dirs.Add(@"C:\Riot Games\League of Legends");
            foreach (string d in dirs)
            {
                string cfg = Path.Combine(d, "Config", "game.cfg");
                if (Directory.Exists(Path.Combine(d, "Config"))) yield return cfg;
            }
        }

        public void Dispose() => _http.Dispose();
    }
}
