using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text.Json;

namespace RevisorLoL
{
    // Límite de espacio: si las grabaciones pasan del límite, borra los vídeos más antiguos.
    // Nunca toca las partidas favoritas ni la que se está grabando, y conserva datos, notas y clips marcados.
    internal static class Storage
    {
        private static readonly object Gate = new object();

        public static void Enforce(AppSettings s, string recordingFolder = null)
        {
            if (!s.BorrarAntiguos || s.LimiteGB <= 0) return;
            lock (Gate)
            {
                try
                {
                    string root = s.Grabaciones;
                    if (!Directory.Exists(root)) return;
                    long limit = (long)s.LimiteGB * 1073741824L;
                    var dirs = new DirectoryInfo(root).EnumerateDirectories().ToList();
                    long total = dirs.Sum(d => SafeSize(d));
                    if (total <= limit) return;

                    var candidates = new List<Tuple<DirectoryInfo, string, FileInfo>>();
                    foreach (var d in dirs)
                    {
                        if (recordingFolder != null && string.Equals(d.FullName.TrimEnd('\\'), recordingFolder.TrimEnd('\\'), StringComparison.OrdinalIgnoreCase)) continue;
                        var video = new FileInfo(Path.Combine(d.FullName, "partida.mp4"));
                        if (!video.Exists) continue;
                        string fecha = d.Name;
                        bool favorite = false;
                        string summary = Path.Combine(d.FullName, "resumen.json");
                        if (File.Exists(summary))
                        {
                            try
                            {
                                using (var doc = JsonDocument.Parse(File.ReadAllText(summary)))
                                {
                                    favorite = J.Bool(doc.RootElement, "favorito");
                                    fecha = J.Str(doc.RootElement, "fecha") ?? fecha;
                                }
                            }
                            catch { }
                        }
                        if (!favorite) candidates.Add(Tuple.Create(d, fecha, video));
                    }
                    foreach (var c in candidates.OrderBy(c => c.Item2, StringComparer.Ordinal))
                    {
                        if (total <= limit) break;
                        long size = c.Item3.Length;
                        try
                        {
                            c.Item3.Delete();
                            total -= size;
                            ClientGames.UpdateSummary(c.Item1.FullName, new Dictionary<string, object> { ["video"] = false, ["mb"] = 0, ["videoBorrado"] = true });
                            Log.Info($"Límite de espacio: borrado el vídeo de {c.Item1.Name} ({size / 1048576} MB)");
                        }
                        catch (Exception ex) { Log.Error("No se pudo borrar " + c.Item3.FullName, ex); }
                    }
                }
                catch (Exception ex) { Log.Error("Error aplicando el límite de espacio", ex); }
            }
        }

        private static long SafeSize(DirectoryInfo d)
        {
            try { return d.EnumerateFiles().Sum(f => f.Length); } catch { return 0; }
        }
    }
}
