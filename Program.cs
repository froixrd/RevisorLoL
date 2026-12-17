using System;
using System.Linq;
using System.Net;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace RevisorLoL
{
    internal static class Program
    {
        [STAThread]
        private static void Main(string[] args)
        {
            int test = Array.FindIndex(args, a => a == "--probar-grabador");
            if (test >= 0)
            {
                // Prueba automática al compilar: graba unos segundos de la pantalla y sale.
                string path = test + 1 < args.Length ? args[test + 1] : System.IO.Path.Combine(System.IO.Path.GetTempPath(), "revisor-prueba.mp4");
                Environment.ExitCode = RecorderSelfTest(path);
                return;
            }

            int clipTest = Array.FindIndex(args, a => a == "--probar-clip");
            if (clipTest >= 0 && clipTest + 2 < args.Length)
            {
                // Prueba automática al compilar: recorta del segundo 1 al 3 de un vídeo.
                Environment.ExitCode = ClipSelfTest(args[clipTest + 1], args[clipTest + 2]);
                return;
            }

            using (var mutex = new Mutex(true, @"Local\RevisorLoL_UnaSolaInstancia", out bool first))
            {
                if (!first)
                {
                    // Ya está abierto: le pedimos que se muestre y salimos.
                    NativeMethods.PostMessage((IntPtr)NativeMethods.HWND_BROADCAST, NativeMethods.WM_MOSTRAR, IntPtr.Zero, IntPtr.Zero);
                    return;
                }

                ServicePointManager.SecurityProtocol |= SecurityProtocolType.Tls12;

                Application.SetUnhandledExceptionMode(UnhandledExceptionMode.CatchException);
                Application.ThreadException += (s, e) => Log.Error("Error no controlado (UI)", e.Exception);
                AppDomain.CurrentDomain.UnhandledException += (s, e) => Log.Error("Error no controlado", e.ExceptionObject as Exception);
                TaskScheduler.UnobservedTaskException += (s, e) => { Log.Error("Tarea sin observar", e.Exception); e.SetObserved(); };

                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);

                bool minimizado = args.Any(a => string.Equals(a, "--minimizado", StringComparison.OrdinalIgnoreCase));
                Application.Run(new MainForm(minimizado));
            }
        }

        private static int ClipSelfTest(string source, string dest)
        {
            try
            {
                Log.Info("Prueba de clip: recortando " + source);
                var task = Task.Run(() => Clips.ExportAsync(source, 1, 3, dest, null));
                if (!task.Wait(TimeSpan.FromSeconds(90))) { Log.Error("Prueba de clip: tiempo agotado"); return 5; }
                long size = System.IO.File.Exists(dest) ? new System.IO.FileInfo(dest).Length : 0;
                Log.Info($"Prueba de clip: archivo de {size} bytes");
                return size > 0 ? 0 : 3;
            }
            catch (Exception ex)
            {
                Log.Error("Prueba de clip", ex.InnerException ?? ex);
                return 4;
            }
        }

        private static int RecorderSelfTest(string path)
        {
            // Todo con límite de tiempo: si la librería se queda colgada, la prueba lo dice en vez de esperar sin fin.
            var task = Task.Run(() =>
            {
                try
                {
                    var settings = new AppSettings { Fps = 30, CalidadMbps = 4 };
                    var rec = new GameRecorder();
                    Log.Info("Prueba: empezando a grabar");
                    if (!rec.TryStart(path, settings, null))
                    {
                        Log.Error("Prueba del grabador: " + rec.Error);
                        return 2;
                    }
                    Log.Info("Prueba: grabando");
                    Thread.Sleep(4000);
                    Log.Info($"Prueba: parando (segundos de vídeo: {rec.VideoSeconds:0.0})");
                    string result = rec.StopAsync().GetAwaiter().GetResult();
                    Log.Info("Prueba: parado, archivo " + (result ?? "(ninguno)"));
                    bool ok = result != null && System.IO.File.Exists(path) && new System.IO.FileInfo(path).Length > 0;
                    if (!ok) Log.Error("Prueba del grabador: no se creó el vídeo. " + rec.Error);
                    return ok ? 0 : 3;
                }
                catch (Exception ex)
                {
                    Log.Error("Prueba del grabador", ex);
                    return 4;
                }
            });
            if (!task.Wait(TimeSpan.FromSeconds(90)))
            {
                Log.Error("Prueba del grabador: se quedó colgada");
                Environment.Exit(5);
            }
            return task.Result;
        }
    }
}
