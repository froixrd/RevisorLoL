using System;
using System.Runtime.InteropServices;

namespace RevisorLoL
{
    internal static class NativeMethods
    {
        public const int HWND_BROADCAST = 0xffff;

        // Mensaje propio: "muéstrate" (lo manda una segunda copia del programa al abrirse).
        public static readonly int WM_MOSTRAR = RegisterWindowMessage("RevisorLoL_Mostrar");

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        public static extern int RegisterWindowMessage(string lpString);

        [DllImport("user32.dll")]
        [return: MarshalAs(UnmanagedType.Bool)]
        public static extern bool PostMessage(IntPtr hWnd, int msg, IntPtr wParam, IntPtr lParam);

        [DllImport("user32.dll")]
        [return: MarshalAs(UnmanagedType.Bool)]
        public static extern bool SetForegroundWindow(IntPtr hWnd);

        public const int WM_HOTKEY = 0x0312;
        public const int MOD_NOREPEAT = 0x4000;

        [DllImport("user32.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        public static extern bool RegisterHotKey(IntPtr hWnd, int id, int fsModifiers, int vk);

        [DllImport("user32.dll")]
        [return: MarshalAs(UnmanagedType.Bool)]
        public static extern bool UnregisterHotKey(IntPtr hWnd, int id);

        [DllImport("dwmapi.dll")]
        public static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int attrValue, int attrSize);

        // Barra de título oscura (Windows 10 2004+ / 11).
        public static void UseDarkTitleBar(IntPtr hwnd)
        {
            try
            {
                int on = 1;
                if (DwmSetWindowAttribute(hwnd, 20, ref on, sizeof(int)) != 0)
                    DwmSetWindowAttribute(hwnd, 19, ref on, sizeof(int));
                // Windows 11: barra de título y borde del mismo color que la app (#110F18, en formato 0x00BBGGRR).
                int color = 0x00180F11;
                DwmSetWindowAttribute(hwnd, 35, ref color, sizeof(int));
                DwmSetWindowAttribute(hwnd, 34, ref color, sizeof(int));
            }
            catch { }
        }
    }
}
