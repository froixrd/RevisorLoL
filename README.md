# Revisor de partidas (League of Legends)

Programa para Windows que **graba tus partidas de League of Legends solo** y te deja
revisarlas después: el vídeo con sonido, los eventos de la partida sincronizados
(muertes, asesinatos, objetivos, torres), tus fases, la diferencia de oro con tu
rival, el mapa con las posiciones, el marcador completo, el orden de habilidades,
los objetos que compraste… y tus propias notas, clips y dibujos sobre el vídeo.

También trae las partidas que **no grabaste**: en *Biblioteca › Historial de LoL* salen tus
últimas 20 partidas. **Analizar** guarda sus datos al momento, y **Convertir a vídeo** descarga
el replay con el cliente de LoL, lo abre y lo graba siguiendo a tu campeón, para verlo en el
reproductor del programa con todo sincronizado. **Guardar vídeo** exporta el MP4 donde quieras
y **Guardar replay** el `.rofl`.

## Descargar y usar

1. Descarga [`dist/RevisorLoL.zip`](dist/RevisorLoL.zip) (botón *Download raw file*).
2. Clic derecho en el zip › **Propiedades** › marca **Desbloquear** › Aceptar.
   (Así Windows no avisa al abrirlo. Si te sale "Windows protegió su PC": *Más información* › *Ejecutar de todas formas*.)
3. Descomprímelo donde quieras (por ejemplo en `Documentos\RevisorLoL`) y abre **RevisorLoL.exe**.
4. Déjalo abierto o en la bandeja (junto al reloj) y juega: cada partida se graba sola
   y al terminar aparece en la biblioteca.

Requisitos: Windows 10 u 11 de 64 bits. Usa .NET Framework 4.8 y WebView2, que ya vienen
con Windows, y el *Visual C++ Redistributable x64* (casi todos los PC que juegan a LoL ya lo
tienen; si falta, el programa lo avisa y da el enlace de Microsoft).

## Cómo funciona

- **Detecta la partida** con la API que el propio juego abre en tu PC mientras juegas
  (`https://127.0.0.1:2999`). Las repeticiones, el modo espectador y TFT no se graban.
- **Graba** la pantalla donde está el juego (o solo su ventana) en MP4 H.264 con la gráfica
  (ScreenRecorderLib, Media Foundation), con el sonido del PC o solo el del juego, y opcionalmente tu micrófono.
- Cada segundo apunta el **reloj de la partida** junto al segundo de vídeo: los eventos y las
  estadísticas van sincronizados con el vídeo sin ajustar nada.
- Al terminar pide al **cliente de LoL** (con la sesión que ya tienes iniciada; no hace falta
  clave de Riot) las estadísticas completas y la línea de tiempo (oro y posiciones minuto a minuto).
- Cada partida se guarda en su carpeta (por defecto `Vídeos\RevisorLoL`): `partida.mp4`,
  `datos.json`, `resumen.json`, `notas.json`, los datos del cliente (`cliente-*.json`) y, si la
  convertiste desde el replay, una copia de `partida.rofl`.
- **Convertir replays**: el programa activa la *Replay API* del juego (`EnableReplayApi=1` en
  `Config\game.cfg` de tu instalación de LoL; la primera vez guarda una copia `game.cfg.revisor-copia`),
  pide al cliente que descargue y abra el replay, pone la cámara siguiendo a tu campeón y graba
  la ventana del replay de principio a fin. Tarda lo que dura la partida (o la mitad a 2×, sin
  sonido; se elige en Ajustes). Si estás jugando, espera a que acabes. LoL solo guarda los
  replays del parche actual: los de parches anteriores ya no se pueden convertir, pero sus datos sí.
- Los iconos de campeones, objetos, hechizos y runas, y el mapa, vienen de **Data Dragon**,
  el servicio público de Riot. Nada más sale de tu PC.
- La interfaz usa la tipografía [Archivo](https://github.com/Omnibus-Type/Archivo) (licencia OFL) y los
  iconos de [Lucide](https://lucide.dev) (licencia ISC), incluidos en el programa para que funcione sin internet.

## Compilar

GitHub lo compila solo al cambiar el código (`.github/workflows/compilar.yml`) y guarda
`dist/RevisorLoL.zip`; además prueba que la ventana abre y que el grabador graba unos segundos.
En tu PC: Visual Studio 2022 o el SDK de .NET 8, y `dotnet build -c Release -p:Platform=x64`.

Los errores se apuntan en `%AppData%\RevisorLoL\errores.log` (también desde *Ajustes › Ver registro de errores*).

---

Revisor de partidas no está respaldado por Riot Games y no refleja las opiniones de Riot Games
ni de nadie implicado oficialmente en la producción o gestión de sus propiedades. Riot Games y
todas las propiedades asociadas son marcas comerciales o registradas de Riot Games, Inc.

## Firma digital

El programa está preparado para firmarse con el programa gratuito de
[SignPath Foundation](https://signpath.org) para proyectos de código abierto. Cuando esté
activo, `RevisorLoL.exe` irá firmado y Windows dejará de mostrarlo como de "editor desconocido".
Detalles y política de privacidad: [CODE_SIGNING_POLICY.md](CODE_SIGNING_POLICY.md).

Free code signing provided by [SignPath.io](https://about.signpath.io), certificate by [SignPath Foundation](https://signpath.org).

## Licencia

[MIT](LICENSE) © 2026 froixrd. Usa librerías de terceros con sus propias licencias
(ScreenRecorderLib, WebView2, las fuentes Geist y Space Grotesk con licencia OFL y los
iconos Lucide con licencia ISC).

