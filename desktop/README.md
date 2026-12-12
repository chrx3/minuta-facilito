# Minuta Facilito para escritorio

App nativa liviana (Rust + [Rune](https://github.com/anomalyco/rune), interfaz por GPU) que graba
una reunión y genera la minuta con el **mismo backend** que la web, sin cambiarlo:

- Inicia sesión con tu cuenta de la web (Cognito, `USER_SRP_AUTH`). La sesión queda en el llavero
  del sistema (Administrador de credenciales en Windows, Llavero en macOS); "Cerrar sesión" la borra
  y revoca el token.
- Graba dos pistas: **Yo** (micrófono) y **Ellos** (todo lo que suena en el equipo: Zoom, Meet,
  Teams…). En Windows usa WASAPI loopback; en macOS 14.2+ un *process tap* de Core Audio.
- Corta la voz igual que la web (mismos parámetros de `src/lib/audio.ts`), sube cada bloque WAV a S3
  con credenciales temporales del identity pool y, al terminar, llama a `processMeeting`.
  El audio solo vive en memoria hasta subirse; nunca se escribe en disco.
- Muestra tus reuniones recientes con su estado y tus tareas por columna (se actualiza cada 30 s, y
  cada 5 s mientras una minuta se está generando).

No forma parte del build de la web: es un workspace de Cargo propio en `desktop/`.

## Requisitos

- Rust vía [rustup](https://rustup.rs). La versión exacta (1.99.1) está fijada en
  `rust-toolchain.toml` y rustup la instala sola la primera vez.
- **Windows 10/11**: las *Build Tools for Visual Studio* con la carga de trabajo
  "Desarrollo para el escritorio con C++" (compilador MSVC + Windows SDK).
- **macOS 13+** (grabar a "Ellos" requiere macOS 14.2+): Xcode Command Line Tools
  (`xcode-select --install`).
- Una copia del `amplify_outputs.json` del entorno al que te vas a conectar (ver "Configuración").

## Configuración

La app necesita los ids y URLs del backend (user pool, app client, identity pool, AppSync, bucket).
No son secretos, pero no se versionan: se generan a partir de un `amplify_outputs.json` con
`import-config`, que escribe `minuta-facilito.json`.

La app busca ese archivo, en orden:

1. la ruta de la variable `MINUTA_FACILITO_CONFIG`;
2. junto al ejecutable (`minuta-facilito.exe` / dentro del `.app`);
3. el directorio actual;
4. el directorio de configuración del usuario:
   `%APPDATA%\MinutaFacilito\minuta-facilito.json` en Windows,
   `~/Library/Application Support/MinutaFacilito/minuta-facilito.json` en macOS.

Para **producción** (lo normal), consigue el `amplify_outputs.json` de la rama `main`:

```sh
npx ampx generate outputs --app-id d32v0mfvwuzke0 --branch main --out-dir salida
```

(o descárgalo desde la consola de Amplify, rama `main` › *Deployed backend resources*). El botón
"Abrir en la web" apunta a producción salvo que pases `--web-url`.

## Windows, paso a paso

En **PowerShell** (no hace falta ser administrador):

```powershell
# 1. Instala Rust (una vez). Acepta las opciones por defecto: toolchain MSVC.
winget install Rustlang.Rustup
# Si no tienes las Build Tools de Visual Studio con C++:
winget install Microsoft.VisualStudio.2022.BuildTools --override "--quiet --wait --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended"
# Cierra y vuelve a abrir PowerShell para que tome el PATH.

# 2. Entra a la app
git clone <este repositorio>
cd minuta-facilito\desktop
git checkout desktop

# 3. Genera la configuración de producción (queda en %APPDATA%\MinutaFacilito\)
cargo run --release -- import-config C:\ruta\a\amplify_outputs.json

# 4. Ejecuta la app
cargo run --release
```

La primera compilación tarda varios minutos (descarga y compila Rune y el SDK de AWS); las
siguientes son rápidas. El ejecutable queda en `desktop\target\release\minuta-facilito.exe`: puedes
copiarlo a otra carpeta junto con `minuta-facilito.json` y abrirlo con doble clic.

Al grabar:

- **Yo** es el micrófono predeterminado de Windows; **Ellos** es todo lo que suena por la salida
  de audio predeterminada. Elige en Windows el micrófono y la salida correctos antes de grabar.
- Usa audífonos: sin ellos el micrófono vuelve a captar a los demás por los parlantes.
- La primera vez se abre "Antes de grabar": revisa el micrófono y hace una prueba de nivel de ambas
  pistas sin subir nada. Vuelve a abrirla cuando quieras con **Permisos y audio**.
- Si cambias de salida o de micrófono a mitad de la reunión (o se desconectan los audífonos), la
  app reconecta sola ("Reconectando…") y sigue grabando sin perder el orden de los tramos.
- Los tramos se suben cuando cambia quien habla o cada 30 s de voz: al principio es normal ver 0.
- Si el micrófono no entrega audio, la app lo avisa a los 5 s: revisa *Configuración › Privacidad y
  seguridad › Micrófono* ("Permitir que las aplicaciones de escritorio accedan al micrófono").
- Si Windows muestra SmartScreen al abrir el `.exe` descargado de CI, elige "Más información ›
  Ejecutar de todas formas" (el ejecutable no está firmado).

## macOS

```sh
cd desktop
cargo run --release -- import-config /ruta/a/amplify_outputs.json
./scripts/macos-bundle.sh            # crea dist/Minuta Facilito.app (firma ad hoc)
open "dist/Minuta Facilito.app"
```

Ejecuta la app desde el bundle: macOS solo pide permiso de micrófono y de "Grabación de audio del
sistema" a una app que declara para qué los usa. En "Antes de grabar", **Permitir** muestra el
diálogo del micrófono y **Probar audio** el de grabación de audio del sistema: acepta ambos.

Con audífonos Bluetooth, abrir su micrófono los pasa al perfil manos libres y cambia la frecuencia
de la salida; la app espera ese cambio antes de grabar a los demás y, si ocurre después, reconecta.

El bundle se firma ad hoc: tras reconstruirlo, macOS puede tratarlo como otra app. Si un permiso
aparece concedido pero la prueba queda en silencio, reinícialo y vuelve a abrir la app:

```sh
tccutil reset Microphone app.minutafacilito.desktop
tccutil reset AudioCapture app.minutafacilito.desktop
```
Si copias `minuta-facilito.json` a `desktop/` antes de empaquetar, queda dentro del `.app`.

## Comandos útiles

```sh
cargo run -- import-config <amplify_outputs.json> [--out RUTA] [--web-url URL]
cargo run -- record-test 15       # graba 15 s (Yo + Ellos) y muestra niveles y bloques; no sube nada
cargo run -- permissions          # estado del permiso de micrófono y de audio del sistema
MINUTA_EMAIL=… MINUTA_PASSWORD=… cargo run -- selftest prueba.wav
                                  # login, sube el WAV como reunión, processMeeting y espera la minuta
cargo test                        # port del segmentador, SRP y pruebas de la interfaz sin ventana
cargo clippy --all-targets
```

`selftest` crea una reunión real: úsalo contra el sandbox (el `amplify_outputs.json` de la raíz del
repo), que tiene una cuota diaria de reuniones procesadas.

Las builds de depuración incluyen las herramientas de Rune para revisar la interfaz sin ventana:

```sh
BIN=target/debug/minuta-facilito    # o $CARGO_TARGET_DIR/debug/minuta-facilito
$BIN --list-scenes
$BIN --scene recording --theme light --snap grabando.png --settle
$BIN --scene tasks --tree arbol.json
```

## CI

`.github/workflows/desktop.yml` compila cuando cambia `desktop/`: en Windows corre clippy, tests y
`cargo build --release`, y sube `minuta-facilito.exe` como artifact; en macOS sube
`Minuta-Facilito-macOS.zip`. Si defines el secreto `MINUTA_FACILITO_CONFIG_JSON` con el contenido de
un `minuta-facilito.json`, se incluye junto al ejecutable.

## Cómo está armada

| Archivo | Qué hace |
| --- | --- |
| `src/audio/dsp.rs` | Port de `SpeechSegmenter`, `TurnMerger`, `resample`, `encodeWav`, `chunkPath` |
| `src/audio/capture.rs` | Captura con cpal (micrófono + loopback), mezcla a mono y rellena silencios por reloj para que los `startMs` de "Ellos" no se corran (el loopback de WASAPI no entrega paquetes mientras nada suena) |
| `src/backend/srp.rs`, `cognito.rs` | SRP de Cognito, refresh, revoke, identity pool |
| `src/backend/session.rs` | Tokens, credenciales temporales, subida a S3, llavero |
| `src/backend/appsync.rs` | GraphQL: proyectos, reuniones, tareas, `createMeeting`, `updateMeeting`, `processMeeting` |
| `src/app.rs` | Estado y acciones (grabar, subir, reintentar, refrescar) |
| `src/ui.rs`, `src/theme.rs` | Vista en Rune con los tokens de `src/styles/tokens.css` |

Rune está fijado a un commit de la rama `dev` (ver `Cargo.toml`), con el bloque `[patch.crates-io]`
que Rune exige repetir. Para actualizarlo, cambia el `rev` en **todas** las líneas a la vez y sigue
"Bumping Rune" en `crates/rune/README.md` de Rune.
