using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.VisualBasic.FileIO;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace RevisorLoL
{
    // Ventana principal: un navegador interno (WebView2) con la interfaz en HTML (carpeta wwwroot)
    // y un icono en la bandeja para que siga grabando aunque cierres la ventana.
    internal sealed class MainForm : Form
    {
        private static readonly JsonSerializerOptions JsonOut = new JsonSerializerOptions();
        private static readonly string[] ArchivosLegibles =
            { "datos.json", "resumen.json", "notas.json", "cliente-fin.json", "cliente-partida.json", "cliente-linea.json" };

        private readonly AppSettings _settings = AppSettings.Load();
        private readonly WebView2 _web = new WebView2 { Dock = DockStyle.Fill, DefaultBackgroundColor = Color.FromArgb(17, 15, 24) };
        private readonly NotifyIcon _tray = new NotifyIcon();
        private readonly ToolStripMenuItem _autoItem = new ToolStripMenuItem("Grabación automática");
        private readonly GameWatcher _watcher;
        private readonly ClientGames _games;
        private readonly ReplayConverter _converter;
        private readonly Dictionary<long, ConversionStatus> _conversions = new Dictionary<long, ConversionStatus>();
        private readonly bool _startHidden;
        private bool _exiting, _trayTipShown, _webReady, _uiLogged;

        public MainForm(bool startHidden)
        {
            _startHidden = startHidden;
            Text = "Revisor de partidas";
            BackColor = Color.FromArgb(17, 15, 24);
            MinimumSize = new Size(900, 600);
            StartPosition = FormStartPosition.CenterScreen;
            Size = new Size(1400, 900);
            Icon = LoadIcon();
            Controls.Add(_web);
            RestoreWindowBounds();

            var menu = new ContextMenuStrip();
            menu.Items.Add("Abrir Revisor", null, (s, e) => ShowFromTray());
            _autoItem.Checked = _settings.GrabacionAutomatica;
            _autoItem.Click += (s, e) =>
            {
                _settings.GrabacionAutomatica = !_settings.GrabacionAutomatica;
                _autoItem.Checked = _settings.GrabacionAutomatica;
                _settings.Save();
                PostAjustes();
            };
            menu.Items.Add(_autoItem);
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add("Salir", null, (s, e) => ExitApp());
            _tray.Icon = Icon;
            _tray.Text = "Revisor de partidas · esperando partida";
            _tray.ContextMenuStrip = menu;
            _tray.Visible = true;
            _tray.DoubleClick += (s, e) => ShowFromTray();

            _watcher = new GameWatcher(_settings);
            _watcher.StatusChanged += st => OnUi(() => OnStatus(st));
            _watcher.GameSaved += carpeta => OnUi(() => Post(new { tipo = "guardada", carpeta }));
            _games = new ClientGames(_settings);
            _converter = new ReplayConverter(_settings, _games);
            _converter.StatusChanged += st => OnUi(() =>
            {
                _conversions[st.IdPartida] = st;
                Post(new { tipo = "conversion", datos = st });
                if (st.Estado == "lista") Post(new { tipo = "guardada", carpeta = st.Carpeta });
                if (st.Estado == "lista" || st.Estado == "error")
                    _tray.ShowBalloonTip(4000, "Revisor de partidas", st.Estado == "lista" ? "Replay convertido en vídeo." : "No se pudo convertir el replay: " + st.Mensaje,
                        st.Estado == "lista" ? ToolTipIcon.Info : ToolTipIcon.Warning);
            });
            _watcher.Paused = () => _converter.Busy;
            _watcher.Start();
            Task.Run(() => Storage.Enforce(_settings));
        }

        // ---------- Tecla de clip (F8 por defecto), también dentro del juego ----------
        private const int HotkeyId = 0x5254;
        private bool _hotkeyOn;

        private void RegisterClipHotkey()
        {
            if (!IsHandleCreated) return;
            if (_hotkeyOn) { NativeMethods.UnregisterHotKey(Handle, HotkeyId); _hotkeyOn = false; }
            int vk = Hotkey.VirtualKey(_settings.TeclaClip);
            if (vk == 0) return;
            _hotkeyOn = NativeMethods.RegisterHotKey(Handle, HotkeyId, NativeMethods.MOD_NOREPEAT, vk);
            if (!_hotkeyOn) Log.Info($"No se pudo usar la tecla {_settings.TeclaClip} para clips (otro programa la está usando)");
        }

        private void OnClipHotkey()
        {
            bool ok = _watcher.SaveClip(_settings.SegundosClip);
            if (ok)
            {
                System.Media.SystemSounds.Asterisk.Play();
                _tray.ShowBalloonTip(2500, "Clip guardado", $"Los últimos {_settings.SegundosClip} segundos.", ToolTipIcon.Info);
                Post(new { tipo = "clipGuardado" });
            }
            else
            {
                System.Media.SystemSounds.Beep.Play();
                _tray.ShowBalloonTip(2500, "Revisor de partidas", "No se está grabando ninguna partida.", ToolTipIcon.None);
            }
        }

        private static Icon LoadIcon()
        {
            try
            {
                using (var s = typeof(MainForm).Assembly.GetManifestResourceStream("RevisorLoL.app.ico"))
                    if (s != null) return new Icon(s);
            }
            catch { }
            return SystemIcons.Application;
        }

        protected override void SetVisibleCore(bool value)
        {
            // Arrancado con Windows: solo el icono de la bandeja.
            if (_startHidden && !IsHandleCreated)
            {
                CreateHandle();
                value = false;
            }
            base.SetVisibleCore(value);
        }

        protected override void OnHandleCreated(EventArgs e)
        {
            base.OnHandleCreated(e);
            NativeMethods.UseDarkTitleBar(Handle);
            RegisterClipHotkey();
            InitWebViewAsync();
        }

        protected override void WndProc(ref Message m)
        {
            if (m.Msg == NativeMethods.WM_MOSTRAR) ShowFromTray();
            else if (m.Msg == NativeMethods.WM_HOTKEY && m.WParam.ToInt32() == HotkeyId) OnClipHotkey();
            base.WndProc(ref m);
        }

        private void OnUi(Action a)
        {
            if (IsDisposed || !IsHandleCreated) return;
            try { BeginInvoke(a); } catch (ObjectDisposedException) { } catch (InvalidOperationException) { }
        }

        private void ShowFromTray()
        {
            Show();
            if (WindowState == FormWindowState.Minimized) WindowState = FormWindowState.Normal;
            Activate();
            NativeMethods.SetForegroundWindow(Handle);
        }

        private void OnStatus(WatcherStatus st)
        {
            string text;
            switch (st.Estado)
            {
                case "grabando": text = $"Grabando: {st.Campeon} {Clock(st.Tiempo)}"; break;
                case "guardando": text = "Guardando la partida…"; break;
                case "apagado": text = "Grabación automática apagada"; break;
                default: text = "Esperando partida"; break;
            }
            _tray.Text = Truncate("Revisor · " + text, 63);
            Post(new { tipo = "estado", datos = st });
        }

        private static string Clock(double s) => $"{(int)s / 60:00}:{(int)s % 60:00}";
        private static string Truncate(string s, int max) => s.Length <= max ? s : s.Substring(0, max);

        // ---------- WebView2 ----------

        private async void InitWebViewAsync()
        {
            try
            {
                string data = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "RevisorLoL", "WebView2");
                var env = await CoreWebView2Environment.CreateAsync(null, data);
                await _web.EnsureCoreWebView2Async(env);
            }
            catch (WebView2RuntimeNotFoundException)
            {
                var r = MessageBox.Show(this,
                    "Falta el componente WebView2 de Microsoft, que el programa usa para mostrar su ventana.\n\n¿Abrir la página de descarga?",
                    "Revisor de partidas", MessageBoxButtons.YesNo, MessageBoxIcon.Warning);
                if (r == DialogResult.Yes) OpenUrl("https://go.microsoft.com/fwlink/p/?LinkId=2124703");
                return;
            }
            catch (Exception ex)
            {
                Log.Error("No se pudo iniciar WebView2", ex);
                MessageBox.Show(this, "No se pudo abrir la ventana del programa:\n" + ex.Message, "Revisor de partidas",
                    MessageBoxButtons.OK, MessageBoxIcon.Error);
                return;
            }

            var core = _web.CoreWebView2;
            core.Settings.IsStatusBarEnabled = false;
            core.Settings.IsZoomControlEnabled = false;
            core.Settings.AreDevToolsEnabled = Debugger.IsAttached;
            core.Settings.AreDefaultContextMenusEnabled = Debugger.IsAttached;
            core.SetVirtualHostNameToFolderMapping("app.revisor",
                Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "wwwroot"), CoreWebView2HostResourceAccessKind.Allow);
            MapVideos();
            core.WebMessageReceived += OnWebMessage;
            core.NewWindowRequested += (s, e) => { e.Handled = true; OpenUrl(e.Uri); };
            core.NavigationStarting += (s, e) =>
            {
                if (!e.Uri.StartsWith("https://app.revisor/", StringComparison.OrdinalIgnoreCase))
                {
                    e.Cancel = true;
                    OpenUrl(e.Uri);
                }
            };
            core.NavigationCompleted += (s, e) =>
            {
                if (!e.IsSuccess) Log.Error("La interfaz no cargó: " + e.WebErrorStatus);
                _webReady = true;
                OnStatus(_watcher.Status);
            };
            core.Navigate("https://app.revisor/index.html");
        }

        private void MapVideos()
        {
            var core = _web.CoreWebView2;
            if (core == null) return;
            try
            {
                Directory.CreateDirectory(_settings.Grabaciones);
                core.ClearVirtualHostNameToFolderMapping("videos.revisor");
            }
            catch { }
            try
            {
                core.SetVirtualHostNameToFolderMapping("videos.revisor", _settings.Grabaciones, CoreWebView2HostResourceAccessKind.Allow);
            }
            catch (Exception ex) { Log.Error("No se pudo abrir la carpeta de grabaciones", ex); }
        }

        private void Post(object message)
        {
            if (!_webReady || _web.CoreWebView2 == null) return;
            try { _web.CoreWebView2.PostWebMessageAsJson(JsonSerializer.Serialize(message, JsonOut)); }
            catch (Exception ex) { Log.Error("No se pudo enviar un mensaje a la interfaz", ex); }
        }

        private void PostAjustes() => Post(new { tipo = "ajustes", datos = AjustesDto() });

        private object AjustesDto() => new
        {
            carpeta = _settings.Grabaciones,
            automatica = _settings.GrabacionAutomatica,
            fps = _settings.Fps,
            calidad = _settings.CalidadMbps,
            limitar1080 = _settings.LimitarA1080p,
            sonido = _settings.GrabarSonido,
            soloJuego = _settings.SoloSonidoDelJuego,
            microfono = _settings.GrabarMicrofono,
            queGrabar = _settings.QueGrabar,
            minimizarAlCerrar = _settings.MinimizarAlCerrar,
            velocidadConversion = _settings.VelocidadConversion,
            codec = _settings.Codec,
            hardware = _settings.CodificacionHardware,
            limiteGB = _settings.LimiteGB,
            borrarAntiguos = _settings.BorrarAntiguos,
            teclaClip = _settings.TeclaClip,
            segundosClip = _settings.SegundosClip,
            clipAsesinatos = _settings.ClipAsesinatos,
            clipMuertes = _settings.ClipMuertes,
            clipObjetivos = _settings.ClipObjetivos,
            iniciarConWindows = AppSettings.IniciarConWindows
        };

        private async void OnWebMessage(object sender, CoreWebView2WebMessageReceivedEventArgs e)
        {
            int id = 0;
            try
            {
                using (var doc = JsonDocument.Parse(e.WebMessageAsJson))
                {
                    var m = doc.RootElement;
                    id = J.Int(m, "id");
                    object result = await HandleAsync(J.Str(m, "tipo") ?? "", m);
                    Post(new { id, ok = true, datos = result });
                }
            }
            catch (Exception ex)
            {
                Log.Error("Error atendiendo a la interfaz", ex);
                Post(new { id, ok = false, error = ex.Message });
            }
        }

        private async Task<object> HandleAsync(string tipo, JsonElement m)
        {
            switch (tipo)
            {
                case "estado":
                    if (!_uiLogged) { _uiLogged = true; Log.Info("Interfaz cargada"); }
                    return _watcher.Status;

                case "ajustes":
                    return AjustesDto();

                case "lista":
                    return await Task.Run(() => ListGames());

                case "leer":
                {
                    string dir = GameDir(J.Str(m, "carpeta"));
                    string file = J.Str(m, "archivo");
                    if (!ArchivosLegibles.Contains(file)) throw new InvalidOperationException("Archivo no permitido");
                    string path = Path.Combine(dir, file);
                    return File.Exists(path) ? await Task.Run(() => File.ReadAllText(path)) : null;
                }

                case "guardarNotas":
                {
                    string dir = GameDir(J.Str(m, "carpeta"));
                    var notas = J.Get(m, "notas");
                    string json = notas != null ? notas.Value.GetRawText() : "[]";
                    await Task.Run(() => File.WriteAllText(Path.Combine(dir, "notas.json"), json));
                    return true;
                }

                case "guardarAjustes":
                {
                    var a = J.Get(m, "ajustes") ?? default;
                    string oldFolder = _settings.Grabaciones;
                    string carpeta = J.Str(a, "carpeta");
                    if (!string.IsNullOrWhiteSpace(carpeta)) _settings.CarpetaGrabaciones = carpeta;
                    _settings.GrabacionAutomatica = J.Bool(a, "automatica");
                    _settings.Fps = J.Int(a, "fps");
                    _settings.CalidadMbps = J.Int(a, "calidad");
                    _settings.LimitarA1080p = J.Bool(a, "limitar1080");
                    _settings.GrabarSonido = J.Bool(a, "sonido");
                    _settings.SoloSonidoDelJuego = J.Bool(a, "soloJuego");
                    _settings.GrabarMicrofono = J.Bool(a, "microfono");
                    _settings.QueGrabar = J.Str(a, "queGrabar");
                    _settings.MinimizarAlCerrar = J.Bool(a, "minimizarAlCerrar");
                    _settings.VelocidadConversion = J.Int(a, "velocidadConversion");
                    _settings.Codec = J.Str(a, "codec");
                    _settings.CodificacionHardware = J.Bool(a, "hardware");
                    _settings.LimiteGB = J.Int(a, "limiteGB");
                    _settings.BorrarAntiguos = J.Bool(a, "borrarAntiguos");
                    _settings.TeclaClip = J.Str(a, "teclaClip") ?? "";
                    _settings.SegundosClip = J.Int(a, "segundosClip");
                    _settings.ClipAsesinatos = J.Bool(a, "clipAsesinatos");
                    _settings.ClipMuertes = J.Bool(a, "clipMuertes");
                    _settings.ClipObjetivos = J.Bool(a, "clipObjetivos");
                    _settings.Normalize();
                    _settings.Save();
                    RegisterClipHotkey();
                    _ = Task.Run(() => Storage.Enforce(_settings, _watcher.RecordingFolder));
                    bool startup = J.Bool(a, "iniciarConWindows");
                    if (startup != AppSettings.IniciarConWindows) AppSettings.IniciarConWindows = startup;
                    _autoItem.Checked = _settings.GrabacionAutomatica;
                    if (!string.Equals(oldFolder, _settings.Grabaciones, StringComparison.OrdinalIgnoreCase)) MapVideos();
                    return AjustesDto();
                }

                case "clips":
                    return await Task.Run(() => Clips.ListAll(_settings.Grabaciones));

                case "exportarClip":
                {
                    string dir = GameDir(J.Str(m, "carpeta"));
                    string src = Path.Combine(dir, "partida.mp4");
                    if (!File.Exists(src)) throw new FileNotFoundException("Esta partida no tiene vídeo.");
                    double desde = J.Num(m, "desde"), hasta = J.Num(m, "hasta");
                    string name = J.Str(m, "nombre") ?? "Clip";
                    foreach (char c in Path.GetInvalidFileNameChars()) name = name.Replace(c, '_');
                    string clipsDir = Path.Combine(_settings.Grabaciones, "Clips");
                    Directory.CreateDirectory(clipsDir);
                    string dest;
                    if (J.Bool(m, "auto"))
                    {
                        // Para compartir: va directo a la carpeta Clips, sin preguntar.
                        dest = Path.Combine(clipsDir, name + ".mp4");
                        for (int k = 2; File.Exists(dest); k++) dest = Path.Combine(clipsDir, $"{name} ({k}).mp4");
                    }
                    else
                    {
                        using (var dlg = new SaveFileDialog { FileName = name + ".mp4", Filter = "Vídeo MP4|*.mp4", InitialDirectory = clipsDir })
                        {
                            if (dlg.ShowDialog(this) != DialogResult.OK) return null;
                            dest = dlg.FileName;
                        }
                    }
                    var progress = new Progress<double>(p => Post(new { tipo = "exportacion", datos = new { pct = Math.Round(p * 100) } }));
                    await Task.Run(() => Clips.ExportAsync(src, desde, hasta, dest, progress));
                    return dest;
                }

                case "copiarArchivo":
                {
                    // Copia un vídeo al portapapeles como archivo, para pegarlo en Discord, WhatsApp o una carpeta.
                    string path;
                    string ruta = J.Str(m, "ruta");
                    if (!string.IsNullOrEmpty(ruta))
                    {
                        path = Path.GetFullPath(ruta);
                        string rootDir = Path.GetFullPath(_settings.Grabaciones).TrimEnd('\\') + "\\";
                        if (!path.StartsWith(rootDir, StringComparison.OrdinalIgnoreCase))
                            throw new InvalidOperationException("Solo se pueden copiar archivos de tu carpeta de grabaciones.");
                    }
                    else
                    {
                        string dir = GameDir(J.Str(m, "carpeta"));
                        path = Path.Combine(dir, J.Str(m, "archivo") == "partida.rofl" ? "partida.rofl" : "partida.mp4");
                    }
                    if (!File.Exists(path)) throw new FileNotFoundException("No se encontró el archivo.");
                    Clipboard.SetFileDropList(new System.Collections.Specialized.StringCollection { path });
                    return true;
                }

                case "editarPartida":
                {
                    string dir = GameDir(J.Str(m, "carpeta"));
                    var changes = new Dictionary<string, object>();
                    var tituloEl = J.Get(m, "titulo");
                    if (tituloEl != null) changes["titulo"] = (J.Str(m, "titulo") ?? "").Trim();
                    var favEl = J.Get(m, "favorito");
                    if (favEl != null) changes["favorito"] = J.Bool(m, "favorito");
                    var colEl = J.Get(m, "coleccion");
                    if (colEl != null) changes["coleccion"] = (J.Str(m, "coleccion") ?? "").Trim();
                    if (changes.Count == 0) return true;
                    await Task.Run(() => ClientGames.UpdateSummary(dir, changes));
                    return true;
                }

                case "elegirCarpeta":
                    using (var dlg = new FolderBrowserDialog { Description = "Carpeta donde guardar las partidas", SelectedPath = _settings.Grabaciones })
                        return dlg.ShowDialog(this) == DialogResult.OK ? dlg.SelectedPath : null;

                case "abrirCarpeta":
                {
                    string c = J.Str(m, "carpeta");
                    string dir = string.IsNullOrEmpty(c) ? _settings.Grabaciones : GameDir(c);
                    Directory.CreateDirectory(dir);
                    Process.Start("explorer.exe", "\"" + dir + "\"");
                    return true;
                }

                case "borrar":
                {
                    string dir = GameDir(J.Str(m, "carpeta"));
                    await Task.Run(() => FileSystem.DeleteDirectory(dir, UIOption.OnlyErrorDialogs, RecycleOption.SendToRecycleBin));
                    return true;
                }

                case "borrarReplayLol":
                {
                    // Envía a la papelera el .rofl que LoL guarda en su carpeta de replays.
                    long id = (long)J.Num(m, "idPartida");
                    string dir = null;
                    using (var lcu = LcuClient.Connect())
                    {
                        if (lcu != null)
                        {
                            string json = await lcu.GetAsync("/lol-replays/v1/rofls/path", CancellationToken.None);
                            dir = json?.Trim().Trim('"').Replace("\\\\", "\\").Replace("/", "\\");
                        }
                    }
                    if (string.IsNullOrEmpty(dir) || !Directory.Exists(dir))
                        dir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments), "League of Legends", "Replays");
                    string file = Directory.Exists(dir) ? Directory.EnumerateFiles(dir, "*-" + id + ".rofl").FirstOrDefault() : null;
                    if (file == null) throw new FileNotFoundException("LoL no tiene guardado el replay de esta partida.");
                    await Task.Run(() => FileSystem.DeleteFile(file, UIOption.OnlyErrorDialogs, RecycleOption.SendToRecycleBin));
                    return true;
                }

                case "perfil":
                    return await new Profile(_settings).ReadAsync(CancellationToken.None);

                case "seleccion":
                    return await ChampSelect.ReadAsync(CancellationToken.None);

                case "historial":
                    return await _games.ListAsync(CancellationToken.None);

                case "analizar":
                    return await _games.SaveAsync((long)J.Num(m, "idPartida"), J.Str(m, "campeonId"), CancellationToken.None);

                case "convertir":
                    _converter.Enqueue((long)J.Num(m, "idPartida"), J.Str(m, "campeonId"));
                    return true;

                case "cancelarConversion":
                    _converter.Cancel((long)J.Num(m, "idPartida"));
                    return true;

                case "conversiones":
                    return _conversions.Values.ToList();

                case "exportar":
                {
                    string dir = GameDir(J.Str(m, "carpeta"));
                    string file = J.Str(m, "archivo") == "partida.rofl" ? "partida.rofl" : "partida.mp4";
                    string src = Path.Combine(dir, file);
                    if (!File.Exists(src)) throw new FileNotFoundException("Esta partida no tiene ese archivo.");
                    string name = J.Str(m, "nombre");
                    foreach (char c in Path.GetInvalidFileNameChars()) name = (name ?? "").Replace(c, '_');
                    using (var dlg = new SaveFileDialog
                    {
                        FileName = (string.IsNullOrWhiteSpace(name) ? Path.GetFileName(dir) : name) + Path.GetExtension(file),
                        Filter = file.EndsWith(".mp4") ? "Vídeo MP4|*.mp4" : "Replay de LoL|*.rofl",
                        InitialDirectory = Environment.GetFolderPath(Environment.SpecialFolder.MyVideos)
                    })
                    {
                        if (dlg.ShowDialog(this) != DialogResult.OK) return null;
                        string dest = dlg.FileName;
                        await Task.Run(() => File.Copy(src, dest, true));
                        return dest;
                    }
                }

                case "parar":
                    _watcher.StopCurrent();
                    return true;

                case "abrirEnlace":
                    OpenUrl(J.Str(m, "url"));
                    return true;

                case "verLog":
                    if (File.Exists(Log.FilePath)) Process.Start("notepad.exe", "\"" + Log.FilePath + "\"");
                    return true;

                default:
                    throw new InvalidOperationException("Petición desconocida: " + tipo);
            }
        }

        // Solo carpetas que estén directamente dentro de la carpeta de grabaciones.
        private string GameDir(string carpeta)
        {
            if (string.IsNullOrEmpty(carpeta) || carpeta != Path.GetFileName(carpeta) || carpeta.Contains(".."))
                throw new InvalidOperationException("Carpeta no válida");
            string dir = Path.Combine(_settings.Grabaciones, carpeta);
            if (!Directory.Exists(dir)) throw new DirectoryNotFoundException("La partida ya no existe");
            return dir;
        }

        private object ListGames()
        {
            var games = new List<JsonElement>();
            long bytes = 0;
            string root = _settings.Grabaciones;
            if (Directory.Exists(root))
            {
                foreach (var dir in new DirectoryInfo(root).EnumerateDirectories())
                {
                    try
                    {
                        foreach (var f in dir.EnumerateFiles()) bytes += f.Length;
                        var summary = Path.Combine(dir.FullName, "resumen.json");
                        if (!File.Exists(summary)) continue;
                        using (var doc = JsonDocument.Parse(File.ReadAllText(summary)))
                            games.Add(doc.RootElement.Clone());
                    }
                    catch (Exception ex) { Log.Error("No se pudo leer " + dir.FullName, ex); }
                }
            }
            games.Sort((a, b) => string.CompareOrdinal(J.Str(b, "fecha"), J.Str(a, "fecha")));
            return new { carpeta = root, gb = Math.Round(bytes / 1073741824.0, 2), partidas = games };
        }

        private static void OpenUrl(string url)
        {
            if (string.IsNullOrEmpty(url) || !url.StartsWith("https://", StringComparison.OrdinalIgnoreCase)) return;
            try { Process.Start(new ProcessStartInfo(url) { UseShellExecute = true }); }
            catch (Exception ex) { Log.Error("No se pudo abrir " + url, ex); }
        }

        // ---------- Ventana y bandeja ----------

        private void RestoreWindowBounds()
        {
            var v = _settings.Ventana;
            if (v == null || v.Length != 4 || v[2] < 900 || v[3] < 600) return;
            var r = new Rectangle(v[0], v[1], v[2], v[3]);
            if (Screen.AllScreens.Any(s => s.WorkingArea.IntersectsWith(r)))
            {
                StartPosition = FormStartPosition.Manual;
                Bounds = r;
            }
        }

        protected override void OnFormClosing(FormClosingEventArgs e)
        {
            if (WindowState == FormWindowState.Normal)
                _settings.Ventana = new[] { Bounds.X, Bounds.Y, Bounds.Width, Bounds.Height };
            _settings.Save();

            if (!_exiting && e.CloseReason == CloseReason.UserClosing && _settings.MinimizarAlCerrar)
            {
                e.Cancel = true;
                Hide();
                if (!_trayTipShown)
                {
                    _trayTipShown = true;
                    _tray.ShowBalloonTip(4000, "Revisor de partidas",
                        "Sigo en la bandeja y grabaré tus partidas. Para cerrarlo del todo: clic derecho en el icono › Salir.",
                        ToolTipIcon.Info);
                }
                return;
            }
            base.OnFormClosing(e);
        }

        private void ExitApp()
        {
            _exiting = true;
            if (_watcher.Status.Estado == "grabando")
                _tray.ShowBalloonTip(3000, "Revisor de partidas", "Guardando la partida antes de salir…", ToolTipIcon.Info);
            Close();
        }

        protected override void OnFormClosed(FormClosedEventArgs e)
        {
            _tray.Visible = false;
            _converter.Dispose();
            _watcher.Dispose();     // si estaba grabando, cierra el vídeo y guarda los datos
            _tray.Dispose();
            base.OnFormClosed(e);
        }
    }
}
