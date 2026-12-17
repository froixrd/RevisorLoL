using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Text.Json;
using System.Threading.Tasks;

namespace RevisorLoL
{
    // Clips de una partida: van en notas.json junto a las notas (son notas con inicio y fin, en segundos de partida).
    //   tipo "f8"     -> guardado con la tecla durante la partida (los últimos N segundos)
    //   tipo "auto"   -> creado solo al acabar: tus asesinatos, tus muertes y los objetivos de tu equipo
    //   tipo "manual" -> marcado en el reproductor
    internal static class Clips
    {
        private static readonly object FileLock = new object();

        private static List<Dictionary<string, object>> Load(string folder)
        {
            var list = new List<Dictionary<string, object>>();
            string path = Path.Combine(folder, "notas.json");
            if (!File.Exists(path)) return list;
            try
            {
                using (var doc = JsonDocument.Parse(File.ReadAllText(path)))
                {
                    if (doc.RootElement.ValueKind != JsonValueKind.Array) return list;
                    foreach (var n in doc.RootElement.EnumerateArray())
                    {
                        if (n.ValueKind != JsonValueKind.Object) continue;
                        var d = new Dictionary<string, object>();
                        foreach (var p in n.EnumerateObject()) d[p.Name] = p.Value.Clone();
                        list.Add(d);
                    }
                }
            }
            catch (Exception ex) { Log.Error("No se pudo leer " + path, ex); }
            return list;
        }

        private static void Save(string folder, List<Dictionary<string, object>> notes) =>
            ClientGames.WriteJson(Path.Combine(folder, "notas.json"), notes);

        private static string Str(Dictionary<string, object> d, string k)
        {
            if (!d.TryGetValue(k, out var v) || v == null) return null;
            if (v is JsonElement e) return e.ValueKind == JsonValueKind.String ? e.GetString() : null;
            return v as string;
        }

        private static double? Num(Dictionary<string, object> d, string k)
        {
            if (!d.TryGetValue(k, out var v) || v == null) return null;
            if (v is JsonElement e) return e.ValueKind == JsonValueKind.Number ? e.GetDouble() : (double?)null;
            return Convert.ToDouble(v, CultureInfo.InvariantCulture);
        }

        // Clip de la tecla: los últimos `seconds` segundos hasta el momento `g`.
        public static void AddHotkeyClip(string folder, double g, int seconds)
        {
            lock (FileLock)
            {
                var notes = Load(folder);
                double ini = Math.Max(0, Math.Round(g - seconds)), fin = Math.Round(g);
                notes.Add(new Dictionary<string, object>
                {
                    ["id"] = "k" + DateTime.UtcNow.Ticks.ToString(CultureInfo.InvariantCulture),
                    ["ini"] = ini,
                    ["fin"] = fin,
                    ["texto"] = "",
                    ["titulo"] = $"Clip {Hotkey.Label(seconds)}",
                    ["tipo"] = "f8"
                });
                Save(folder, notes);
            }
        }

        // Cambia los clips automáticos de la partida por los nuevos (las notas y los demás clips se respetan).
        public static void ReplaceAuto(string folder, List<Dictionary<string, object>> auto)
        {
            lock (FileLock)
            {
                var notes = Load(folder).Where(n => Str(n, "tipo") != "auto").ToList();
                notes.AddRange(auto);
                Save(folder, notes);
            }
        }

        // ---------- Clips automáticos ----------
        private sealed class Moment { public double G; public string Kind; public string Label; }

        private static List<Dictionary<string, object>> Build(List<Moment> moments, double duration)
        {
            var result = new List<Dictionary<string, object>>();
            var windows = moments.OrderBy(m => m.G).Select(m =>
            {
                double before = m.Kind == "kill" ? 10 : 15, after = m.Kind == "objective" ? 5 : 3;
                return new { Ini = Math.Max(0, m.G - before), Fin = duration > 0 ? Math.Min(duration, m.G + after) : m.G + after, M = m };
            }).ToList();
            int i = 0;
            while (i < windows.Count)
            {
                double ini = windows[i].Ini, fin = windows[i].Fin;
                var parts = new List<Moment> { windows[i].M };
                int j = i + 1;
                while (j < windows.Count && windows[j].Ini <= fin + 3) { fin = Math.Max(fin, windows[j].Fin); parts.Add(windows[j].M); j++; }
                result.Add(new Dictionary<string, object>
                {
                    ["id"] = "a" + result.Count.ToString(CultureInfo.InvariantCulture) + "_" + ((int)ini).ToString(CultureInfo.InvariantCulture),
                    ["ini"] = Math.Round(ini),
                    ["fin"] = Math.Round(fin),
                    ["texto"] = "",
                    ["titulo"] = Title(parts),
                    ["tipo"] = "auto"
                });
                i = j;
            }
            return result;
        }

        private static string Title(List<Moment> parts)
        {
            int kills = parts.Count(p => p.Kind == "kill"), deaths = parts.Count(p => p.Kind == "death");
            var bits = new List<string>();
            if (kills == 1) bits.Add("Asesinato");
            else if (kills == 2) bits.Add("Doble asesinato");
            else if (kills == 3) bits.Add("Triple asesinato");
            else if (kills == 4) bits.Add("Cuádruple asesinato");
            else if (kills >= 5) bits.Add($"{kills} asesinatos");
            foreach (var o in parts.Where(p => p.Kind == "objective").Select(p => p.Label).Distinct()) bits.Add(o);
            if (deaths > 0) bits.Add(deaths == 1 ? "muerte" : $"{deaths} muertes");
            if (bits.Count == 0) return "Clip";
            string s = string.Join(" y ", bits);
            return char.ToUpper(s[0], CultureInfo.GetCultureInfo("es-ES")) + s.Substring(1);
        }

        private static readonly Dictionary<string, string> LiveObjectives = new Dictionary<string, string>
        {
            ["DragonKill"] = "Dragón", ["BaronKill"] = "Barón", ["HeraldKill"] = "Heraldo", ["HordeKill"] = "Larvas", ["AtakhanKill"] = "Atakhan"
        };
        private static readonly Dictionary<string, string> ClientObjectives = new Dictionary<string, string>
        {
            ["DRAGON"] = "Dragón", ["BARON_NASHOR"] = "Barón", ["RIFTHERALD"] = "Heraldo", ["HORDE"] = "Larvas", ["ATAKHAN"] = "Atakhan"
        };

        // Partidas grabadas en directo: eventos del juego guardados en datos.json.
        public static List<Dictionary<string, object>> FromLive(string folder, AppSettings s)
        {
            var moments = new List<Moment>();
            double duration = 0;
            using (var doc = JsonDocument.Parse(File.ReadAllText(Path.Combine(folder, "datos.json"))))
            {
                var root = doc.RootElement;
                duration = J.Num(root, "duracion");
                var names = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);   // nombre -> equipo
                var mine = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
                string myTeam = null;
                var players = J.Arr(root, "jugadores");
                if (players != null)
                    foreach (var p in players.Value.EnumerateArray())
                    {
                        string team = J.Str(p, "equipo");
                        bool yo = J.Bool(p, "yo");
                        if (yo) myTeam = team;
                        foreach (string k in new[] { "nombre", "riotId", "invocador" })
                        {
                            string n = J.Str(p, k);
                            if (string.IsNullOrEmpty(n)) continue;
                            names[n] = team;
                            if (n.Contains("#")) names[n.Split('#')[0]] = team;
                            if (yo) { mine.Add(n); if (n.Contains("#")) mine.Add(n.Split('#')[0]); }
                        }
                    }
                var events = J.Arr(root, "eventos");
                if (events != null)
                    foreach (var e in events.Value.EnumerateArray())
                    {
                        string name = J.Str(e, "EventName");
                        double t = J.Num(e, "EventTime");
                        string killer = J.Str(e, "KillerName") ?? "", victim = J.Str(e, "VictimName") ?? "";
                        if (name == "ChampionKill")
                        {
                            if (s.ClipAsesinatos && mine.Contains(killer)) moments.Add(new Moment { G = t, Kind = "kill" });
                            if (s.ClipMuertes && mine.Contains(victim)) moments.Add(new Moment { G = t, Kind = "death" });
                        }
                        else if (s.ClipObjetivos && LiveObjectives.TryGetValue(name, out string label) &&
                                 myTeam != null && names.TryGetValue(killer, out string team) && team == myTeam)
                            moments.Add(new Moment { G = t, Kind = "objective", Label = label });
                    }
            }
            return Build(moments, duration);
        }

        // Partidas del cliente de LoL (por ejemplo, replays convertidos): línea de tiempo del cliente.
        public static List<Dictionary<string, object>> FromClient(string folder, AppSettings s)
        {
            var moments = new List<Moment>();
            string partida = Path.Combine(folder, "cliente-partida.json"), linea = Path.Combine(folder, "cliente-linea.json");
            if (!File.Exists(partida) || !File.Exists(linea)) return new List<Dictionary<string, object>>();
            string puuid = null;
            try { using (var d = JsonDocument.Parse(File.ReadAllText(Path.Combine(folder, "datos.json")))) puuid = J.Str(d.RootElement, "yoPuuid"); } catch { }
            int myId = 0, myTeam = 0;
            double duration;
            using (var g = JsonDocument.Parse(File.ReadAllText(partida)))
            {
                duration = J.Num(g.RootElement, "gameDuration");
                var ids = J.Arr(g.RootElement, "participantIdentities");
                if (ids != null)
                    foreach (var x in ids.Value.EnumerateArray())
                        if (puuid != null && J.Str(x, "player", "puuid") == puuid) myId = J.Int(x, "participantId");
                var parts = J.Arr(g.RootElement, "participants");
                if (parts != null)
                    foreach (var p in parts.Value.EnumerateArray())
                        if (J.Int(p, "participantId") == myId) myTeam = J.Int(p, "teamId");
            }
            if (myId == 0) return new List<Dictionary<string, object>>();
            using (var t = JsonDocument.Parse(File.ReadAllText(linea)))
            {
                var frames = J.Arr(t.RootElement, "frames");
                if (frames != null)
                    foreach (var f in frames.Value.EnumerateArray())
                    {
                        var evs = J.Arr(f, "events");
                        if (evs == null) continue;
                        foreach (var e in evs.Value.EnumerateArray())
                        {
                            string type = J.Str(e, "type");
                            double g = J.Num(e, "timestamp") / 1000.0;
                            if (type == "CHAMPION_KILL")
                            {
                                if (s.ClipAsesinatos && J.Int(e, "killerId") == myId) moments.Add(new Moment { G = g, Kind = "kill" });
                                if (s.ClipMuertes && J.Int(e, "victimId") == myId) moments.Add(new Moment { G = g, Kind = "death" });
                            }
                            else if (type == "ELITE_MONSTER_KILL" && s.ClipObjetivos && J.Int(e, "killerTeamId") == myTeam &&
                                     ClientObjectives.TryGetValue(J.Str(e, "monsterType") ?? "", out string label))
                                moments.Add(new Moment { G = g, Kind = "objective", Label = label });
                        }
                    }
            }
            return Build(moments, duration);
        }

        // Crea los clips automáticos de una partida con vídeo (sin fallar nunca).
        public static void GenerateAuto(string folder, AppSettings s, bool fromClient)
        {
            try
            {
                var auto = fromClient ? FromClient(folder, s) : FromLive(folder, s);
                ReplaceAuto(folder, auto);
                Log.Info($"{auto.Count} clips automáticos en {Path.GetFileName(folder)}");
            }
            catch (Exception ex) { Log.Error("No se pudieron crear los clips automáticos", ex); }
        }

        // ---------- Lista de todos los clips (para la biblioteca) ----------
        public static List<Dictionary<string, object>> ListAll(string root)
        {
            var all = new List<Dictionary<string, object>>();
            if (!Directory.Exists(root)) return all;
            foreach (var dir in Directory.EnumerateDirectories(root))
            {
                string notesPath = Path.Combine(dir, "notas.json"), summaryPath = Path.Combine(dir, "resumen.json");
                if (!File.Exists(notesPath) || !File.Exists(summaryPath)) continue;
                Dictionary<string, object> summary;
                try
                {
                    using (var d = JsonDocument.Parse(File.ReadAllText(summaryPath)))
                    {
                        summary = new Dictionary<string, object>();
                        foreach (var p in d.RootElement.EnumerateObject()) summary[p.Name] = p.Value.Clone();
                    }
                }
                catch { continue; }
                foreach (var n in Load(dir))
                {
                    double? ini = Num(n, "ini"), fin = Num(n, "fin");
                    if (ini == null || fin == null || fin <= ini) continue;
                    all.Add(new Dictionary<string, object>
                    {
                        ["carpeta"] = Path.GetFileName(dir),
                        ["id"] = Str(n, "id"),
                        ["ini"] = ini,
                        ["fin"] = fin,
                        ["titulo"] = Str(n, "titulo") ?? (string.IsNullOrWhiteSpace(Str(n, "texto")) ? "Clip" : Str(n, "texto")),
                        ["texto"] = Str(n, "texto") ?? "",
                        ["tipo"] = Str(n, "tipo") ?? "manual",
                        ["partida"] = summary
                    });
                }
            }
            return all;
        }

        // ---------- Exportar un trozo del vídeo a MP4 (con el editor de vídeo de Windows) ----------
        public static async Task ExportAsync(string source, double from, double to, string dest, IProgress<double> progress)
        {
            // Windows solo acepta rutas completas con barras invertidas.
            source = Path.GetFullPath(source);
            dest = Path.GetFullPath(dest);
            var file = await Windows.Storage.StorageFile.GetFileFromPathAsync(source).AsTask().ConfigureAwait(false);
            var clip = await Windows.Media.Editing.MediaClip.CreateFromFileAsync(file).AsTask().ConfigureAwait(false);
            var total = clip.OriginalDuration;
            var start = TimeSpan.FromSeconds(Math.Max(0, from));
            var end = TimeSpan.FromSeconds(Math.Max(from + 0.5, to));
            if (end > total) end = total;
            if (start >= end) throw new InvalidOperationException("El clip está fuera del vídeo.");
            clip.TrimTimeFromStart = start;
            clip.TrimTimeFromEnd = total - end;
            var composition = new Windows.Media.Editing.MediaComposition();
            composition.Clips.Add(clip);

            string dir = Path.GetDirectoryName(dest);
            Directory.CreateDirectory(dir);
            var folder = await Windows.Storage.StorageFolder.GetFolderFromPathAsync(dir).AsTask().ConfigureAwait(false);
            var output = await folder.CreateFileAsync(Path.GetFileName(dest), Windows.Storage.CreationCollisionOption.ReplaceExisting).AsTask().ConfigureAwait(false);
            var profile = composition.CreateDefaultEncodingProfile();
            var op = composition.RenderToFileAsync(output, Windows.Media.Editing.MediaTrimmingPreference.Precise, profile);
            if (progress != null) op.Progress = (info, p) => progress.Report(p / 100.0);
            var result = await op.AsTask().ConfigureAwait(false);
            if (result != Windows.Media.Transcoding.TranscodeFailureReason.None)
                throw new InvalidOperationException("Windows no pudo crear el clip (" + result + ").");
        }
    }

    // Tecla para guardar clips (registrada para todo Windows, también dentro del juego).
    internal static class Hotkey
    {
        public static int VirtualKey(string name)
        {
            if (string.IsNullOrEmpty(name) || name[0] != 'F') return 0;
            return int.TryParse(name.Substring(1), out int n) && n >= 1 && n <= 24 ? 0x70 + n - 1 : 0;   // VK_F1 = 0x70
        }

        public static string Label(int seconds) => seconds >= 60 ? $"del último minuto" : $"de {seconds} s";
    }
}
