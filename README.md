# Revisor de partidas (League of Legends)

Programa para Windows que **graba tus partidas de League of Legends solo** y te deja
revisarlas después: el vídeo con sonido, los eventos de la partida sincronizados
(muertes, asesinatos, objetivos, torres), tus fases, la diferencia de oro con tu
rival, el mapa con las posiciones, el marcador completo, el orden de habilidades,
los objetos que compraste… y tus propias notas, clips y dibujos sobre el vídeo.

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
  `datos.json`, `resumen.json`, `notas.json` y los datos del cliente (`cliente-*.json`).
- Los iconos de campeones, objetos, hechizos y runas, y el mapa, vienen de **Data Dragon**,
  el servicio público de Riot. Nada más sale de tu PC.

## Compilar

GitHub lo compila solo al cambiar el código (`.github/workflows/compilar.yml`) y guarda
`dist/RevisorLoL.zip`; además prueba que la ventana abre y que el grabador graba unos segundos.
En tu PC: Visual Studio 2022 o el SDK de .NET 8, y `dotnet build -c Release -p:Platform=x64`.

Los errores se apuntan en `%AppData%\RevisorLoL\errores.log` (también desde *Ajustes › Ver registro de errores*).

---

Revisor de partidas no está respaldado por Riot Games y no refleja las opiniones de Riot Games
ni de nadie implicado oficialmente en la producción o gestión de sus propiedades. Riot Games y
todas las propiedades asociadas son marcas comerciales o registradas de Riot Games, Inc.
