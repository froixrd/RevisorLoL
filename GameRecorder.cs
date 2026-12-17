using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.CompilerServices;
using System.Threading.Tasks;
using System.Windows.Forms;
using ScreenRecorderLib;

namespace RevisorLoL
{
    // Graba la partida en MP4 (H.264 + sonido) con ScreenRecorderLib (Media Foundation, codificación por la gráfica).
    internal sealed class GameRecorder : IDisposable
    {
        private Recorder _rec;
        private readonly Stopwatch _clock = new Stopwatch();
        private TaskCompletionSource<string> _done;

        // Segundos de vídeo grabados (empieza a contar cuando la grabación arranca de verdad).
        public double VideoSeconds => _clock.Elapsed.TotalSeconds;
        public bool Started => _clock.IsRunning || _clock.ElapsedTicks > 0;
        public string Error { get; private set; }

        public bool TryStart(string path, AppSettings s, Process game)
        {
            try
            {
                StartCore(path, s, game);
                return true;
            }
            catch (Exception ex) when (ex is System.IO.FileNotFoundException || ex is System.IO.FileLoadException ||
                                       ex is BadImageFormatException || ex is TypeLoadException || ex is DllNotFoundException)
            {
                Error = "No se pudo cargar el grabador. Instala el Visual C++ Redistributable x64 de Microsoft (https://aka.ms/vs/17/release/vc_redist.x64.exe).";
                Log.Error(Error, ex);
                return false;
            }
            catch (Exception ex)
            {
                Error = "No se pudo empezar a grabar: " + ex.Message;
                Log.Error(Error, ex);
                return false;
            }
        }

        // Aparte, para que un fallo al cargar ScreenRecorderLib.dll se pueda capturar arriba.
        [MethodImpl(MethodImplOptions.NoInlining)]
        private void StartCore(string path, AppSettings s, Process game)
        {
            IntPtr hwnd = IntPtr.Zero;
            try { if (game != null) { game.Refresh(); hwnd = game.MainWindowHandle; } } catch { }

            var sources = new List<RecordingSourceBase>();
            Screen screen = hwnd != IntPtr.Zero ? Screen.FromHandle(hwnd) : Screen.PrimaryScreen;
            bool window = s.QueGrabar == "ventana" && hwnd != IntPtr.Zero;
            if (window)
            {
                // Las ventanas siempre se graban con Windows Graphics Capture.
                sources.Add(new WindowRecordingSource(hwnd)
                {
                    IsBorderRequired = false,
                    IsCursorCaptureEnabled = true
                });
            }
            else
            {
                sources.Add(new DisplayRecordingSource(screen.DeviceName)
                {
                    RecorderApi = RecorderApi.DesktopDuplication,
                    IsCursorCaptureEnabled = true
                });
            }

            // Sin dispositivo de sonido (o con alguno roto) se graba igual, solo que sin sonido.
            var audio = new List<AudioSourceBase>();
            if (s.GrabarSonido)
            {
                try
                {
                    if (s.SoloSonidoDelJuego && game != null)
                        audio.Add(new ProcessAudioSource(game.Id));
                    else
                    {
                        var loopback = LoopbackAudioSource.Default;
                        if (loopback != null) audio.Add(loopback);
                    }
                }
                catch (Exception ex) { Log.Error("No se encontró la salida de sonido: se graba sin sonido", ex); }
            }
            if (s.GrabarMicrofono)
            {
                try
                {
                    var mic = CaptureAudioSource.Default;
                    if (mic != null) audio.Add(mic);
                }
                catch (Exception ex) { Log.Error("No se encontró el micrófono", ex); }
            }

            var output = new OutputOptions { RecorderMode = RecorderMode.Video, Stretch = StretchMode.Uniform };
            if (!window && s.LimitarA1080p && screen.Bounds.Height > 1080)
            {
                // Pantallas de más de 1080p: se reduce a 1080p (el archivo ocupa mucho menos).
                double w = Math.Round(screen.Bounds.Width * 1080.0 / screen.Bounds.Height / 2) * 2;
                output.OutputFrameSize = new ScreenSize(w, 1080);
            }

            var options = new RecorderOptions
            {
                SourceOptions = new SourceOptions { RecordingSources = sources },
                OutputOptions = output,
                AudioOptions = new AudioOptions
                {
                    IsAudioEnabled = audio.Count > 0,
                    AudioSources = audio,
                    Bitrate = AudioBitrate.bitrate_160kbps,
                    Channels = AudioChannels.Stereo
                },
                VideoEncoderOptions = new VideoEncoderOptions
                {
                    Framerate = s.Fps,
                    Bitrate = s.CalidadMbps * 1000 * 1000,
                    IsFixedFramerate = true,
                    IsHardwareEncodingEnabled = s.CodificacionHardware,
                    IsMp4FastStartEnabled = true,     // el vídeo se puede adelantar y retrasar al instante
                    IsFragmentedMp4Enabled = false,
                    IsLowLatencyEnabled = false,
                    IsThrottlingDisabled = false,
                    Encoder = s.Codec == "hevc"
                        ? (IVideoEncoder)new H265VideoEncoder { BitrateMode = H265BitrateControlMode.CBR, EncoderProfile = H265Profile.Main }
                        : new H264VideoEncoder { BitrateMode = H264BitrateControlMode.CBR, EncoderProfile = H264Profile.High }
                },
                MouseOptions = new MouseOptions { IsMousePointerEnabled = true }
            };

            // Las continuaciones NO deben ejecutarse dentro del aviso de la librería: si allí se libera
            // el grabador, se bloquea esperando a que termine ese mismo aviso.
            _done = new TaskCompletionSource<string>(TaskCreationOptions.RunContinuationsAsynchronously);
            _rec = Recorder.CreateRecorder(options);
            _rec.OnStatusChanged += (o, e) =>
            {
                if (e.Status == RecorderStatus.Recording && !_clock.IsRunning) _clock.Start();
            };
            _rec.OnRecordingComplete += (o, e) =>
            {
                _clock.Stop();
                _done.TrySetResult(e.FilePath);
            };
            _rec.OnRecordingFailed += (o, e) =>
            {
                _clock.Stop();
                Error = "La grabación falló: " + e.Error;
                Log.Error(Error);
                _done.TrySetResult(null);
            };
            _rec.Record(path);
        }

        // Para la grabación y espera a que el archivo quede cerrado. Devuelve la ruta o null.
        public async Task<string> StopAsync()
        {
            if (_rec == null || _done == null) return null;
            try { _rec.Stop(); }
            catch (Exception ex) { Log.Error("Error al parar la grabación", ex); }
            var finished = await Task.WhenAny(_done.Task, Task.Delay(TimeSpan.FromSeconds(60))).ConfigureAwait(false);
            string path = finished == _done.Task ? _done.Task.Result : null;
            if (finished != _done.Task) Log.Error("La grabación tardó demasiado en cerrarse");
            Dispose();
            return path;
        }

        public void Dispose()
        {
            var rec = _rec;
            _rec = null;
            if (rec == null) return;
            // Liberar la librería nativa en segundo plano: si se atasca, no bloquea al resto del programa.
            var t = Task.Run(() => { try { rec.Dispose(); } catch (Exception ex) { Log.Error("Error al liberar el grabador", ex); } });
            if (!t.Wait(TimeSpan.FromSeconds(10))) Log.Error("El grabador tardó demasiado en liberarse");
        }
    }
}
