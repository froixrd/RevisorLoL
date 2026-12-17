using System;
using System.IO;
using System.Text.Json;
using System.Text.Json.Serialization;
using Microsoft.Win32;

namespace RevisorLoL
{
    // Ajustes en %AppData%\RevisorLoL\config.json
    internal sealed class AppSettings
    {
        private static readonly JsonSerializerOptions JsonOptions = new JsonSerializerOptions { WriteIndented = true };
        private const string RunKey = @"Software\Microsoft\Windows\CurrentVersion\Run";
        private const string RunValue = "RevisorLoL";

        public static string Folder =>
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "RevisorLoL");

        private static string FilePath => Path.Combine(Folder, "config.json");

        public string CarpetaGrabaciones { get; set; }
        public bool GrabacionAutomatica { get; set; } = true;
        public int Fps { get; set; } = 60;
        public int CalidadMbps { get; set; } = 10;
        public bool LimitarA1080p { get; set; } = true;
        public bool GrabarSonido { get; set; } = true;
        public bool SoloSonidoDelJuego { get; set; }
        public bool GrabarMicrofono { get; set; }
        public string QueGrabar { get; set; } = "pantalla";   // "pantalla" | "ventana"
        public int VelocidadConversion { get; set; } = 1;      // 1 = vídeo perfecto, 2 = el doble de rápido
        public bool MinimizarAlCerrar { get; set; } = true;

        // Grabación avanzada
        public string Codec { get; set; } = "h264";            // "h264" | "hevc"
        public bool CodificacionHardware { get; set; } = true;
        public int LimiteGB { get; set; }                       // 0 = sin límite
        public bool BorrarAntiguos { get; set; }                // al pasar el límite, borra los vídeos más antiguos (no los favoritos)

        // Clips
        public string TeclaClip { get; set; } = "F8";           // F6..F12 o "" (desactivada)
        public int SegundosClip { get; set; } = 30;             // 15 | 30 | 60
        public bool ClipAsesinatos { get; set; } = true;
        public bool ClipMuertes { get; set; } = true;
        public bool ClipObjetivos { get; set; } = true;
        public int[] Ventana { get; set; }

        public static string CarpetaPorDefecto =>
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.MyVideos), "RevisorLoL");

        [JsonIgnore]
        public string Grabaciones => string.IsNullOrWhiteSpace(CarpetaGrabaciones) ? CarpetaPorDefecto : CarpetaGrabaciones;

        public static AppSettings Load()
        {
            AppSettings s;
            try
            {
                s = File.Exists(FilePath)
                    ? JsonSerializer.Deserialize<AppSettings>(File.ReadAllText(FilePath), JsonOptions) ?? new AppSettings()
                    : new AppSettings();
            }
            catch (Exception ex)
            {
                Log.Error("No se pudo leer config.json", ex);
                s = new AppSettings();
            }
            s.Normalize();
            return s;
        }

        public void Normalize()
        {
            if (Fps != 30 && Fps != 60) Fps = 60;
            if (CalidadMbps < 2) CalidadMbps = 2;
            if (CalidadMbps > 40) CalidadMbps = 40;
            if (QueGrabar != "ventana") QueGrabar = "pantalla";
            if (VelocidadConversion != 2) VelocidadConversion = 1;
            if (Codec != "hevc") Codec = "h264";
            if (LimiteGB < 0) LimiteGB = 0;
            if (LimiteGB > 10000) LimiteGB = 10000;
            if (SegundosClip != 15 && SegundosClip != 60) SegundosClip = 30;
            var keys = new[] { "F6", "F7", "F8", "F9", "F10", "F11", "F12", "" };
            if (TeclaClip == null || Array.IndexOf(keys, TeclaClip) < 0) TeclaClip = "F8";
        }

        public void Save()
        {
            try
            {
                Directory.CreateDirectory(Folder);
                string tmp = FilePath + ".tmp";
                File.WriteAllText(tmp, JsonSerializer.Serialize(this, JsonOptions));
                if (File.Exists(FilePath)) File.Delete(FilePath);
                File.Move(tmp, FilePath);
            }
            catch (Exception ex) { Log.Error("No se pudo guardar config.json", ex); }
        }

        // Arrancar con Windows (minimizado en la bandeja).
        public static bool IniciarConWindows
        {
            get
            {
                try
                {
                    using (var key = Registry.CurrentUser.OpenSubKey(RunKey))
                        return key?.GetValue(RunValue) is string;
                }
                catch { return false; }
            }
            set
            {
                try
                {
                    using (var key = Registry.CurrentUser.CreateSubKey(RunKey))
                    {
                        if (value) key.SetValue(RunValue, "\"" + System.Windows.Forms.Application.ExecutablePath + "\" --minimizado");
                        else key.DeleteValue(RunValue, false);
                    }
                }
                catch (Exception ex) { Log.Error("No se pudo cambiar el inicio con Windows", ex); }
            }
        }
    }
}
