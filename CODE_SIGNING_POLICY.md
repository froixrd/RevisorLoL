# Code signing policy / Política de firma de código

Free code signing provided by [SignPath.io](https://about.signpath.io), certificate by [SignPath Foundation](https://signpath.org).

*Firma de código gratuita proporcionada por SignPath.io, certificado de SignPath Foundation.*

## Qué se firma / What is signed

Solo `RevisorLoL.exe`, el programa compilado a partir de este repositorio. Las librerías de
terceros que van en el mismo `.zip` (ScreenRecorderLib, WebView2, System.Text.Json y demás)
no se firman con este certificado: llevan, si la tienen, la firma de sus autores.

Only `RevisorLoL.exe`, built from this repository, is signed. Third-party libraries shipped in
the same `.zip` are not signed with this certificate.

## Cómo se compila / How it is built

El `.exe` lo compila GitHub Actions (`.github/workflows/compilar.yml`) en un Windows de GitHub
a partir del código de la rama `main` de este repositorio público. Nadie compila ni firma a mano.

The executable is built by GitHub Actions on GitHub-hosted runners from the `main` branch of
this public repository. Nothing is built or signed manually.

## Equipo / Team roles

| Rol / Role | Persona / Person |
|---|---|
| Autor y revisor / Committer and reviewer | [froixrd](https://github.com/froixrd) |
| Aprueba cada firma / Approver | [froixrd](https://github.com/froixrd) |

Todos los miembros usan verificación en dos pasos en GitHub y en SignPath.
All team members use multi-factor authentication on GitHub and SignPath.

## Privacidad / Privacy policy

Este programa no envía información a ningún sistema en red salvo que lo pida el usuario o la
persona que lo instala o maneja.

This program will not transfer any information to other networked systems unless specifically
requested by the user or the person installing or operating it.

Detalle de las conexiones que hace / Connections it makes:

- `https://127.0.0.1:2999` y el cliente de League of Legends **en tu propio PC** (APIs locales
  del juego y del cliente), para detectar la partida, leer sus estadísticas y descargar el replay.
- `https://ddragon.leagueoflegends.com` (Riot Games), para descargar los iconos de campeones,
  objetos y hechizos.

Los vídeos, las estadísticas y las notas se guardan solo en tu PC.
Videos, stats and notes are stored only on your computer.
