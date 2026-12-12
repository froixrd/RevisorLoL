using System.Text.Json;

namespace RevisorLoL
{
    // Lectura cómoda y tolerante del JSON del juego: si falta un campo devuelve el valor por defecto.
    internal static class J
    {
        public static JsonElement? Get(JsonElement e, params string[] path)
        {
            JsonElement cur = e;
            foreach (string p in path)
            {
                if (cur.ValueKind != JsonValueKind.Object || !cur.TryGetProperty(p, out var next)) return null;
                cur = next;
            }
            return cur;
        }

        public static string Str(JsonElement e, params string[] path)
        {
            var v = Get(e, path);
            if (v == null) return null;
            switch (v.Value.ValueKind)
            {
                case JsonValueKind.String: return v.Value.GetString();
                case JsonValueKind.Number: return v.Value.GetRawText();
                case JsonValueKind.True: return "true";
                case JsonValueKind.False: return "false";
                default: return null;
            }
        }

        public static double Num(JsonElement e, params string[] path)
        {
            var v = Get(e, path);
            if (v == null) return 0;
            if (v.Value.ValueKind == JsonValueKind.Number && v.Value.TryGetDouble(out double d)) return d;
            if (v.Value.ValueKind == JsonValueKind.String && double.TryParse(v.Value.GetString(),
                    System.Globalization.NumberStyles.Float, System.Globalization.CultureInfo.InvariantCulture, out d)) return d;
            return 0;
        }

        public static int Int(JsonElement e, params string[] path) => (int)System.Math.Round(Num(e, path));

        public static bool Bool(JsonElement e, params string[] path)
        {
            var v = Get(e, path);
            return v != null && v.Value.ValueKind == JsonValueKind.True;
        }

        public static JsonElement? Arr(JsonElement e, params string[] path)
        {
            var v = Get(e, path);
            return v != null && v.Value.ValueKind == JsonValueKind.Array ? v : null;
        }
    }
}
