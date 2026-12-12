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

        private void Publish(WatcherStatus st)
        {
            Status = st;
            try { StatusChanged?.Invoke(st); } catch (Exception ex) { Log.Error("Error al avisar del estado", ex); }
        }

        private async Task LoopAsync(CancellationToken ct)
        {
            using (var live = new LiveClient())
            {
                DateTime lastOk = DateTime.UtcNow;
                string lastState = null;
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
                            if (json == null) { await Task.Delay(1000, ct).ConfigureAwait(false); continue; }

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

                            bool ended = _session.GameEnded && (DateTime.UtcNow - _session.GameEndSeenUtc).TotalSeconds > 4;
                            bool gone = !LiveClient.GameRunning() || (DateTime.UtcNow - lastOk).TotalSeconds > 20;
                            if (ended || gone || _stopRequested)
                            {
                                await FinishAsync(ct).ConfigureAwait(false);
                                lastState = null;
                                continue;
                            }
                            await Task.Delay(1000, ct).ConfigureAwait(false);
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
