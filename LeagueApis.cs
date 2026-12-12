using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Linq;
using System.IO;
using System.Management;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;

namespace RevisorLoL
{
    // API que el propio juego abre en tu PC mientras juegas (https://127.0.0.1:2999).
    // Da el reloj de la partida, los eventos, los objetos, el KDA... de todos los jugadores.
    internal sealed class LiveClient : IDisposable
    {
        private readonly HttpClient _http;

        public LiveClient()
        {
            var handler = new HttpClientHandler
            {
                // El juego usa un certificado propio: solo lo aceptamos para 127.0.0.1.
                ServerCertificateCustomValidationCallback = (req, cert, chain, errors) => req.RequestUri.Host == "127.0.0.1"
            };
            _http = new HttpClient(handler) { BaseAddress = new Uri("https://127.0.0.1:2999/"), Timeout = TimeSpan.FromSeconds(3) };
        }

        public static bool GameRunning()
        {
            var ps = Process.GetProcessesByName("League of Legends");
            foreach (var p in ps) p.Dispose();
            return ps.Length > 0;
        }

        public static Process GameProcess()
        {
            var ps = Process.GetProcessesByName("League of Legends");
            for (int i = 1; i < ps.Length; i++) ps[i].Dispose();
            return ps.Length > 0 ? ps[0] : null;
        }

        // Devuelve el JSON completo, o null si no hay partida (o aún está cargando).
        public async Task<string> GetAllGameDataAsync(CancellationToken ct)
        {
            try
            {
                using (var resp = await _http.GetAsync("liveclientdata/allgamedata", ct).ConfigureAwait(false))
                {
                    if (!resp.IsSuccessStatusCode) return null;
                    string json = await resp.Content.ReadAsStringAsync().ConfigureAwait(false);
                    using (var doc = JsonDocument.Parse(json))
                    {
                        if (doc.RootElement.ValueKind != JsonValueKind.Object ||
                            !doc.RootElement.TryGetProperty("gameData", out _))
                            return null;
                    }
                    return json;
                }
            }
            catch (OperationCanceledException) when (!ct.IsCancellationRequested) { return null; }
            catch (HttpRequestException) { return null; }
            catch (JsonException) { return null; }
        }

        public void Dispose() => _http.Dispose();
    }

    // API del cliente de LoL (el lanzador). Tras la partida da las estadísticas completas y la
    // línea de tiempo (oro, posiciones en el mapa...). Usa la sesión que ya tienes iniciada:
    // no hace falta clave de Riot.
    internal sealed class LcuClient : IDisposable
    {
        private readonly HttpClient _http;

        private LcuClient(int port, string password)
        {
            var handler = new HttpClientHandler
            {
                ServerCertificateCustomValidationCallback = (req, cert, chain, errors) => req.RequestUri.Host == "127.0.0.1"
            };
            _http = new HttpClient(handler) { BaseAddress = new Uri($"https://127.0.0.1:{port}/"), Timeout = TimeSpan.FromSeconds(10) };
            _http.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Basic",
                Convert.ToBase64String(Encoding.ASCII.GetBytes("riot:" + password)));
            _http.DefaultRequestHeaders.Accept.Add(new MediaTypeWithQualityHeaderValue("application/json"));
        }

        public static LcuClient Connect()
        {
            // 1) El archivo "lockfile" que el cliente deja en su carpeta: nombre:pid:puerto:contraseña:protocolo
            foreach (string name in new[] { "LeagueClientUx", "LeagueClient" })
            {
                foreach (var p in Process.GetProcessesByName(name))
                {
                    try
                    {
                        string dir = Path.GetDirectoryName(p.MainModule.FileName);
                        string lockfile = Path.Combine(dir, "lockfile");
                        if (File.Exists(lockfile))
                        {
                            string text;
                            using (var fs = new FileStream(lockfile, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
                            using (var sr = new StreamReader(fs)) text = sr.ReadToEnd();
                            var parts = text.Trim().Split(':');
                            if (parts.Length >= 5 && int.TryParse(parts[2], out int port))
                                return new LcuClient(port, parts[3]);
                        }
                    }
                    catch { /* sin permiso para leer la ruta del proceso: probamos lo siguiente */ }
                    finally { p.Dispose(); }
                }
            }

            // 2) La línea de comandos de LeagueClientUx.exe (--app-port y --remoting-auth-token)
            try
            {
                using (var searcher = new ManagementObjectSearcher("SELECT CommandLine FROM Win32_Process WHERE Name = 'LeagueClientUx.exe'"))
                {
                    foreach (ManagementBaseObject mo in searcher.Get())
                    {
                        string cl = mo["CommandLine"] as string;
                        mo.Dispose();
                        if (string.IsNullOrEmpty(cl)) continue;
                        var port = Regex.Match(cl, @"--app-port=""?(\d+)");
                        var token = Regex.Match(cl, @"--remoting-auth-token=""?([\w-]+)");
                        if (port.Success && token.Success)
                            return new LcuClient(int.Parse(port.Groups[1].Value), token.Groups[1].Value);
                    }
                }
            }
            catch (Exception ex) { Log.Error("No se pudo leer la línea de comandos del cliente de LoL", ex); }
            return null;
        }

        // Petición al cliente con el código y el texto de la respuesta (código 0 = no contesta).
        public async Task<LcuResponse> SendAsync(string method, string path, string json, CancellationToken ct)
        {
            try
            {
                using (var req = new HttpRequestMessage(new HttpMethod(method), path.TrimStart('/')))
                {
                    if (json != null) req.Content = new StringContent(json, Encoding.UTF8, "application/json");
                    using (var resp = await _http.SendAsync(req, ct).ConfigureAwait(false))
                    {
                        string body = resp.Content == null ? "" : await resp.Content.ReadAsStringAsync().ConfigureAwait(false);
                        return new LcuResponse((int)resp.StatusCode, body);
                    }
                }
            }
            catch (OperationCanceledException) when (!ct.IsCancellationRequested) { return new LcuResponse(0, "sin respuesta (tiempo agotado)"); }
            catch (HttpRequestException ex) { return new LcuResponse(0, ex.Message); }
        }

        public async Task<string> GetAsync(string path, CancellationToken ct)
        {
            var r = await SendAsync("GET", path, null, ct).ConfigureAwait(false);
            return r.Ok && !string.IsNullOrWhiteSpace(r.Body) ? r.Body : null;
        }

        public async Task<bool> PostAsync(string path, string json, CancellationToken ct)
        {
            var r = await SendAsync("POST", path, json ?? "{}", ct).ConfigureAwait(false);
            return r.Ok;
        }

        // Carpeta de instalación de LoL (donde está Config\game.cfg).
        public async Task<string> InstallDirectoryAsync(CancellationToken ct)
        {
            string json = await GetAsync("/lol-patch/v1/products/league_of_legends/install-location", ct).ConfigureAwait(false);
            if (json != null)
            {
                try
                {
                    using (var d = JsonDocument.Parse(json))
                    {
                        string root = J.Str(d.RootElement, "gameInstallRoot");
                        if (!string.IsNullOrEmpty(root) && Directory.Exists(root)) return Path.GetFullPath(root);
                        string exe = J.Str(d.RootElement, "gameExecutablePath");
                        if (!string.IsNullOrEmpty(exe))
                        {
                            // ...\League of Legends\Game\League of Legends.exe -> ...\League of Legends
                            string dir = Path.GetDirectoryName(Path.GetFullPath(exe));
                            if (string.Equals(Path.GetFileName(dir), "Game", StringComparison.OrdinalIgnoreCase)) dir = Path.GetDirectoryName(dir);
                            if (Directory.Exists(dir)) return dir;
                        }
                    }
                }
                catch (Exception ex) { Log.Error("No se pudo leer la carpeta de LoL del cliente", ex); }
            }
            return null;
        }

        // Otras pistas de dónde está instalado LoL, por si el cliente no lo dice.
        public static IEnumerable<string> InstallDirectoryHints()
        {
            var found = new List<string>();
            try
            {
                using (var searcher = new ManagementObjectSearcher("SELECT CommandLine, ExecutablePath FROM Win32_Process WHERE Name = 'LeagueClientUx.exe' OR Name = 'LeagueClient.exe'"))
                {
                    foreach (ManagementBaseObject mo in searcher.Get())
                    {
                        string cl = mo["CommandLine"] as string, exe = mo["ExecutablePath"] as string;
                        mo.Dispose();
                        var m = cl == null ? null : Regex.Match(cl, @"--install-directory=""?([^""]+?)""?(\s--|""|$)");
                        if (m != null && m.Success) found.Add(m.Groups[1].Value.Trim());
                        if (!string.IsNullOrEmpty(exe)) found.Add(Path.GetDirectoryName(exe));
                    }
                }
            }
            catch (Exception ex) { Log.Error("No se pudo buscar la carpeta de LoL en los procesos", ex); }
            try
            {
                using (var key = Microsoft.Win32.Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Uninstall"))
                {
                    if (key != null)
                        foreach (string name in key.GetSubKeyNames())
                        {
                            if (!name.StartsWith("Riot Game league_of_legends", StringComparison.OrdinalIgnoreCase)) continue;
                            using (var sub = key.OpenSubKey(name))
                                if (sub?.GetValue("InstallLocation") is string loc && loc.Length > 0) found.Add(loc);
                        }
                }
            }
            catch (Exception ex) { Log.Error("No se pudo leer el registro de Windows", ex); }
            found.Add(@"C:\Riot Games\League of Legends");
            return found.Where(d => !string.IsNullOrWhiteSpace(d)).Select(d => d.Trim().TrimEnd('\\', '/'))
                        .Distinct(StringComparer.OrdinalIgnoreCase);
        }

        public void Dispose() => _http.Dispose();
    }

    internal struct LcuResponse
    {
        public LcuResponse(int status, string body) { Status = status; Body = body ?? ""; }
        public int Status { get; }
        public string Body { get; }
        public bool Ok => Status >= 200 && Status < 300;
        public override string ToString() => Status == 0 ? "sin respuesta: " + Body : $"HTTP {Status} {(Body.Length > 300 ? Body.Substring(0, 300) : Body)}";
    }
}
