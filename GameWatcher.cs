using System;
using System.Threading;
using System.Threading.Tasks;

namespace RevisorLoL
{
    internal sealed class WatcherStatus
    {
        public string Estado { get; set; } = "esperando";   // apagado | esperando | grabando | guardando
        public string Campeon { get; set; }
        public string CampeonId { get; set; }
        public double Tiempo { get; set; }
        public bool ConVideo { get; set; }
        public string Error { get; set; }
    }

    // Vigila si hay una partida en marcha; cuando empieza la graba y cuando acaba la guarda.
    internal sealed class GameWatcher : IDisposable
    {
        private readonly AppSettings _settings;
        private readonly CancellationTokenSource _cts = new CancellationTokenSource();
        private GameSession _session;
        private volatile bool _stopRequested;
        private Task _loop;

        public event Action<WatcherStatus> StatusChanged;   // se lanza desde un hilo de fondo
        public event Action<string> GameSaved;              // nombre de la carpeta

        public WatcherStatus Status { get; private set; } = new WatcherStatus();

        // Mientras se convierte un replay no se graba nada en directo.
        public Func<bool> Paused { get; set; }

        public GameWatcher(AppSettings settings) { _settings = settings; }

        public void Start() => _loop = Task.Run(() => LoopAsync(_cts.Token));

        // Termina la grabación en curso (botón "Parar" del programa).
        public void StopCurrent() => _stopRequested = true;

        // Tecla de clip. Devuelve false si no se está grabando ninguna partida.
        public bool SaveClip(int seconds)
        {
            var s = _session;
            try { return s != null && s.SaveHotkeyClip(seconds); }
            catch (Exception ex) { Log.Error("No se pudo guardar el clip", ex); return false; }
        }

        public string RecordingFolder => _session?.Folder;

        private void Publish(WatcherStatus st)
        {
            Status = st;
            try { StatusChanged?.Invoke(st); } catch (Exception ex) { Log.Error("Error al avisar del estado", ex); }
        }

        private static double GameClock(string json)
        {
            try
            {
                using (var d = System.Text.Json.JsonDocument.Parse(json))
                    return J.Num(d.RootElement, "gameData", "gameTime");
            }
            catch { return -1; }
        }

        private async Task LoopAsync(CancellationToken ct)
        {
            using (var live = new LiveClient())
            {
                DateTime lastOk = DateTime.UtcNow;
                string lastState = null;
                double lastClock = -1;   // reloj de la partida en la vuelta anterior (antes de empezar a grabar)
                while (!ct.IsCancellationRequested)
                {
                    try
                    {
                        if (_session == null)
                        {
                            string state = _settings.GrabacionAutomatica ? "esperando" : "apagado";
                            if (state != lastState) { Publish(new WatcherStatus { Estado = state }); lastState = state; }
                            if (!_settings.GrabacionAutomatica || !LiveClient.GameRunning() || (Paused?.Invoke() ?? false))
                            {
                                await Task.Delay(2000, ct).ConfigureAwait(false);
                                continue;
                            }
                            string json = await live.GetAllGameDataAsync(ct).ConfigureAwait(false);
                            if (json == null) { lastClock = -1; await Task.Delay(500, ct).ConfigureAwait(false); continue; }

                            // Solo se graba la partida: se espera a que el reloj del juego corra
                            // (nada de pantalla de carga) y se mira cada cuarto de segundo para no perder el inicio.
                            double clock = GameClock(json);
                            bool running = clock > 0 && lastClock >= 0 && clock > lastClock;
                            if (!running)
                            {
                                lastClock = clock;
                                await Task.Delay(250, ct).ConfigureAwait(false);
                                continue;
                            }
                            lastClock = -1;
                            _stopRequested = false;
                            _session = GameSession.TryBegin(json, _settings);
                            if (_session == null)
                            {
                                // Repetición, modo espectador o TFT: no se graba. Esperamos a que se cierre el juego.
                                while (!ct.IsCancellationRequested && LiveClient.GameRunning())
                                    await Task.Delay(3000, ct).ConfigureAwait(false);
                                continue;
                            }
                            lastOk = DateTime.UtcNow;
                            var s = _session;
                            _ = Task.Run(() => s.ReadGameIdAsync(ct));
                            lastState = "grabando";
                            PublishSession();
                        }
                        else
                        {
                            string json = await live.GetAllGameDataAsync(ct).ConfigureAwait(false);
                            if (json != null)
                            {
                                _session.Update(json);
                                lastOk = DateTime.UtcNow;
                            }
                            PublishSession();

                            // Se para en cuanto cae el nexo: sin la explosión ni la pantalla de victoria.
                            bool ended = _session.GameEnded;
                            bool gone = !LiveClient.GameRunning() || (DateTime.UtcNow - lastOk).TotalSeconds > 20;
                            if (ended || gone || _stopRequested)
                            {
                                bool stopped = _stopRequested;
                                await FinishAsync(ct).ConfigureAwait(false);
                                lastState = null;
                                // Que no vuelva a empezar a grabar la pantalla final de la misma partida.
                                while ((ended || stopped) && !ct.IsCancellationRequested && LiveClient.GameRunning())
                                    await Task.Delay(2000, ct).ConfigureAwait(false);
                                continue;
                            }
                            await Task.Delay(500, ct).ConfigureAwait(false);
                        }
                    }
                    catch (OperationCanceledException) when (ct.IsCancellationRequested) { break; }
                    catch (Exception ex)
                    {
                        Log.Error("Error vigilando la partida", ex);
                        try { await Task.Delay(2000, ct).ConfigureAwait(false); } catch (OperationCanceledException) { break; }
                    }
                }
            }
            if (_session != null) await FinishAsync(CancellationToken.None).ConfigureAwait(false);
        }

        private void PublishSession()
        {
            var s = _session;
            if (s == null) return;
            Publish(new WatcherStatus
            {
                Estado = "grabando",
                Campeon = s.Champion,
                CampeonId = s.ChampionId,
                Tiempo = s.GameTime,
                ConVideo = s.IsRecording,
                Error = s.RecorderError
            });
        }

        private async Task FinishAsync(CancellationToken ct)
        {
            var s = _session;
            Publish(new WatcherStatus { Estado = "guardando", Campeon = s.Champion, CampeonId = s.ChampionId, Tiempo = s.GameTime });
            try { await s.FinishAsync().ConfigureAwait(false); }
            catch (Exception ex) { Log.Error("Error al guardar la partida", ex); }
            _session = null;
            try { GameSaved?.Invoke(s.FolderName); } catch { }
            _ = Task.Run(() => Storage.Enforce(_settings));
            // El LP se actualiza en el cliente unos segundos después de la partida.
            _ = Task.Run(async () =>
            {
                var prof = new Profile(_settings);
                await Task.Delay(TimeSpan.FromSeconds(25)).ConfigureAwait(false);
                await prof.SnapshotAsync(CancellationToken.None).ConfigureAwait(false);
                await Task.Delay(TimeSpan.FromSeconds(90)).ConfigureAwait(false);
                await prof.SnapshotAsync(CancellationToken.None).ConfigureAwait(false);
            });

            // Las estadísticas completas del cliente llegan un poco después; no hace falta esperarlas.
            _ = Task.Run(async () =>
            {
                await s.FetchClientDataAsync(ct).ConfigureAwait(false);
                try { GameSaved?.Invoke(s.FolderName); } catch { }
            });
        }

        public void Dispose()
        {
            _cts.Cancel();
            try { _loop?.Wait(TimeSpan.FromSeconds(70)); } catch { }
            _cts.Dispose();
        }
    }
}
