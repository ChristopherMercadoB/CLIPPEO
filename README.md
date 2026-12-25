# CLIPPEO

Servicio en segundo plano que vigila a tus creadores de Kick, graba sus directos y guarda clips de **2 a 5 minutos** cuando detecta un momento fuerte. No necesita OBS, navegador ni ventanas abiertas.

> ¿Eres un asistente de IA? Lee [AGENTS.md](AGENTS.md) para entender la arquitectura y explicar el proyecto.

## Contenido

- [Requisitos](#requisitos)
- [Instalación](#instalación)
- [Primer uso](#primer-uso)
- [El panel](#el-panel)
- [Cómo se generan los clips](#cómo-se-generan-los-clips)
- [Configuración](#configuración)
- [Administrar el servicio](#administrar-el-servicio)
- [Modo OBS y extensión de Chrome (opcional)](#modo-obs-y-extensión-de-chrome-opcional)
- [Problemas comunes](#problemas-comunes)
- [Desinstalar](#desinstalar)
- [Límites actuales](#límites-actuales)

## Requisitos

Linux, con:

| Herramienta | Para qué |
|---|---|
| Node.js 22 o superior (incluye `npm`) | Servidor y panel |
| `ffmpeg` y `ffprobe` | Grabar y recortar |
| `python3` | Detector de momentos (solo biblioteca estándar) |
| `yt-dlp` | Obtener la URL del directo |

El instalador usa systemd (servicio de usuario). Sin systemd puedes ejecutarlo con `npm start`.

En Ubuntu o Debian:

```bash
sudo apt install ffmpeg python3 pipx
pipx install "yt-dlp[default,curl-cffi]"
pipx ensurepath   # abre una terminal nueva después
```

El Node de los repositorios del sistema puede ser antiguo. Instala la versión 22 o superior con [nvm](https://github.com/nvm-sh/nvm) o desde [nodejs.org](https://nodejs.org) y compruébalo con `node --version`.

## Instalación

```bash
git clone https://github.com/ChristopherMercadoB/CLIPPEO.git
cd CLIPPEO
scripts/install.sh
```

El script:

1. Comprueba que estén las herramientas requeridas.
2. Instala las dependencias de Node si falta `node_modules/`.
3. Crea `~/.config/clippeo/env` con las opciones (si no existe).
4. Instala y arranca el servicio de usuario `clippeo`, que se reinicia si falla.
5. Intenta activar *linger* para que arranque sin que inicies sesión.

El servicio apunta a la carpeta donde clonaste el repositorio. Si la mueves o cambias de versión de Node, vuelve a ejecutar `scripts/install.sh` y luego `systemctl --user restart clippeo`.

### Probar sin instalar

```bash
npm install
npm start
```

Se detiene con `Ctrl+C`. No lo ejecutes a la vez que el servicio: ambos usan el puerto 4173.

## Primer uso

1. Abre <http://127.0.0.1:4173>.
2. En **Creadores**, escribe un nombre y el usuario de Kick (la parte final de `kick.com/usuario`, sin la URL) y pulsa **Agregar creador**.
3. Deja el servicio corriendo. No hay que activar nada más: la detección viene encendida.
4. En menos de un minuto, si el creador está en vivo, aparecerá **En vivo · Grabando**.
5. Los clips aparecen en **Clips guardados** y en `data/clips/<usuario>/`.

El primer clip tarda varios minutos: hace falta tener al menos 2 minutos de video grabado y que haya pasado algo de tiempo después del momento detectado.

## El panel

| Elemento | Qué hace |
|---|---|
| Indicador superior | **Vigilando directos**, **N en vivo · grabando** o **Sin conexión con Kick** |
| Último análisis | Puntuación del último momento evaluado (0 a 100) o el error si falló |
| **Pausar / Reanudar detección** | Pausa la creación de clips. Los directos se siguen grabando |
| **Sensibilidad** | Puntuación mínima para guardar un clip (ver abajo) |
| **Creadores** | Alta de creadores y su estado |
| **Clips guardados** | Los 30 más recientes, con fecha, duración, puntuación y ruta del archivo |
| **Conexión local** | Token para la extensión de Chrome o para usar la API |

### Sensibilidad

| Opción | Puntuación mínima | Resultado |
|---|---|---|
| Alta | 55 | Más clips, con más falsos positivos |
| Equilibrada (predeterminada) | 65 | Punto de partida recomendado |
| Selectiva | 75 | Solo momentos muy marcados |

**Cómo cambiarla:** elegir una opción no la guarda por sí solo. Selecciónala y pulsa enseguida **Pausar detección** (antes de unos 4 segundos, o el selector vuelve al valor anterior). Después pulsa **Reanudar detección**.

## Cómo se generan los clips

1. **Vigilante** (`lib/watcher.js`): consulta cada ~45 s si cada creador está en vivo. Da el directo por terminado tras dos consultas seguidas sin señal.
2. **Grabador** (`lib/recorder.js`): guarda el directo (hasta 720p cuando Kick lo ofrece) en segmentos de 30 s sin recodificar. Conserva unos 20 minutos y borra lo anterior.
3. **Detector** (`autoclip.py`): cada 60 s analiza los últimos 12 minutos. Puntúa subidas de volumen respecto a la voz habitual, cambios de escena y actividad del chat cuando está disponible.
4. **Recorte**: si el mejor momento supera la sensibilidad, incluye unos 40 s previos y sigue hasta que la actividad baja. El clip dura entre 2 y 5 minutos.

Al terminar el directo se hace un último análisis y se borra la grabación temporal. **Los clips no se borran automáticamente**, así que revisa el espacio en disco.

### Dónde quedan los archivos

| Ruta | Contenido |
|---|---|
| `data/clips/<usuario>/` | Clips finales (`.mp4`) |
| `data/state.json` | Creadores, lista de clips, ajustes y token |
| `data/rec/<usuario>/` | Grabación temporal del directo |
| `data/tmp/` | Archivos de trabajo del detector |

No compartas `data/state.json`: contiene el token.

## Configuración

Edita `~/.config/clippeo/env` y reinicia con `systemctl --user restart clippeo`.

| Variable | Predeterminado | Descripción |
|---|---|---|
| `CLIPPEO_PORT` | `4173` | Puerto del panel |
| `WATCH_INTERVAL_SECONDS` | `45` | Cada cuánto se consulta si hay directo |
| `AUTO_INTERVAL_SECONDS` | `60` | Cada cuánto se analiza la grabación |
| `CLIPPEO_DATA_DIR` | `data/` del repositorio | Carpeta de datos y clips |
| `CLIPPEO_OBS` | desactivado | `1` activa el modo OBS |
| `OBS_URL` | `ws://127.0.0.1:4455` | Dirección de obs-websocket |
| `OBS_PASSWORD` | se lee de la configuración de OBS | Contraseña de obs-websocket |

`npm start` no lee ese archivo. Pasa las variables en la línea de comandos:

```bash
CLIPPEO_PORT=5000 npm start
```

La extensión de Chrome siempre usa el puerto 4173.

El panel escucha solo en `127.0.0.1`, así que no es accesible desde otros equipos.

## Administrar el servicio

```bash
systemctl --user status clippeo      # estado
systemctl --user restart clippeo     # reiniciar
systemctl --user stop clippeo        # detener
systemctl --user start clippeo       # arrancar
journalctl --user -u clippeo -f      # logs en vivo
```

### Quitar un creador

El panel todavía no tiene un botón para eliminar. Hazlo a mano:

1. `systemctl --user stop clippeo`
2. En `data/state.json`, borra su objeto dentro de `creators` sin dejar comas sobrantes.
3. `systemctl --user start clippeo`

### Actualizar

```bash
git pull
npm install --omit=dev
systemctl --user restart clippeo
```

## Modo OBS y extensión de Chrome (opcional)

No hace falta para los clips automáticos. Sirve para guardar a mano el Replay Buffer de OBS.

1. En OBS, activa el **Buffer de repetición** en *Ajustes → Salida* y usa MP4 como formato.
2. Agrega una captura de la ventana donde ves el directo.
3. Activa el servidor en *Herramientas → Ajustes del servidor WebSocket* (puerto 4455).
4. Pon `CLIPPEO_OBS=1` en `~/.config/clippeo/env` y reinicia el servicio. Si no conecta, define también `OBS_PASSWORD`.
5. En Chrome, abre `chrome://extensions`, activa **Modo de desarrollador**, pulsa **Cargar descomprimida** y elige la carpeta `extension/`.
6. En el panel pulsa **Copiar token**, pégalo en la extensión y pulsa **Guardar token**.
7. Abre en Kick el canal de un creador ya agregado. CLIPPEO inicia el Replay Buffer para ese creador.
8. Pulsa **Guardar clip** en el panel o **Guardar clip ahora** en la extensión.

Los clips manuales se guardan en la carpeta de grabaciones configurada en OBS, no en `data/clips/`.

## Problemas comunes

Empieza por los logs: `journalctl --user -u clippeo -n 50`.

| Síntoma | Qué revisar |
|---|---|
| `Falta 'yt-dlp'` al instalar | Instálalo, ejecuta `pipx ensurepath` y abre otra terminal |
| El panel no abre | `systemctl --user status clippeo`. Comprueba que el puerto no esté ocupado |
| El creador aparece **Sin directo** estando en vivo | Revisa que el usuario esté bien escrito. Espera un minuto |
| **Sin conexión con Kick** o `Kick respondió 403/429` | Kick está limitando las consultas. El vigilante espera más y reintenta solo |
| `sin URL de stream` | Actualiza `yt-dlp`: `pipx upgrade yt-dlp` |
| En vivo pero sin clips | Mira la puntuación en **Último análisis**. Si queda por debajo del mínimo, baja la sensibilidad |
| `proveedor de chat no disponible` | Esperado por ahora (ver abajo) |
| `OBS no está conectado` | Revisa el servidor WebSocket, `CLIPPEO_OBS=1` y `OBS_PASSWORD` |

## Desinstalar

```bash
systemctl --user disable --now clippeo
rm ~/.config/systemd/user/clippeo.service
systemctl --user daemon-reload
rm -r ~/.config/clippeo
```

Los clips siguen en `data/`. Bórrala solo si ya no los quieres. Si no usas *linger* para otros servicios: `loginctl disable-linger "$USER"`.

## Límites actuales

- **Chat desactivado.** Kick cambió su sistema de chat en tiempo real y la clave pública anterior ya no funciona (`lib/chat.js` lo detecta). Mientras tanto el detector usa solo audio y escena. Recuperarlo requiere implementar el nuevo proveedor de Kick (`/v1/realtime/...`, Centrifugo); el detector ya acepta esa señal.
- **La puntuación estima momentos interesantes, no predice viralidad.** No entiende el significado del habla ni acciones solo visuales.
- La API pública de Kick no documenta límites de tasa.
- Aún no hay edición vertical, subida a la nube ni asignación a clippers.
