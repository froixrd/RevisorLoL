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
