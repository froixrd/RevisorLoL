using System;
using System.IO;

namespace RevisorLoL
{
    // Registro de errores en %AppData%\RevisorLoL\errores.log (se recorta solo si crece mucho).
    internal static class Log
    {
        private static readonly object Lock = new object();

        public static string FilePath => Path.Combine(AppSettings.Folder, "errores.log");

        public static void Info(string message) => Write("INFO", message, null);

        public static void Error(string message, Exception ex = null) => Write("ERROR", message, ex);

        private static void Write(string level, string message, Exception ex)
        {
            try
            {
                lock (Lock)
                {
                    Directory.CreateDirectory(AppSettings.Folder);
                    var fi = new FileInfo(FilePath);
                    if (fi.Exists && fi.Length > 2_000_000)
                    {
                        string old = FilePath + ".1";
                        if (File.Exists(old)) File.Delete(old);
                        File.Move(FilePath, old);
                    }
                    File.AppendAllText(FilePath,
                        $"{DateTime.Now:yyyy-MM-dd HH:mm:ss} [{level}] {message}{(ex != null ? Environment.NewLine + ex : "")}{Environment.NewLine}");
                }
            }
            catch { /* el registro nunca debe tumbar el programa */ }
        }
    }
}
