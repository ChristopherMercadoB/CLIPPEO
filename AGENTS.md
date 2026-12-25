# CLIPPEO: contexto para asistentes de IA

Este archivo explica el proyecto a un asistente de IA para que pueda entenderlo, explicarlo y modificarlo sin adivinar. La guía de uso para personas está en `README.md`. Si algo aquí contradice al código, manda el código.

## Resumen en una frase

Servicio local de Linux que vigila canales de Kick, graba sus directos, puntúa momentos con señales de audio, escena y chat, y guarda clips `.mp4` de 2 a 5 minutos, con un panel web en `127.0.0.1:4173`.

## Cómo explicarlo a una persona

"Le dices qué streamers de Kick te interesan. Cuando uno está en vivo, CLIPPEO graba el directo, busca los momentos en que sube el volumen o cambia la escena y guarda ese trozo como clip."

Precisiones que hay que respetar:

- No usa modelos de IA ni transcripción: son heurísticas sobre FFmpeg y la biblioteca estándar de Python.
- La puntuación no predice viralidad ni entiende lo que se dice.
- La señal de chat está implementada pero hoy no funciona (ver "Problemas conocidos").
- No publica ni sube clips a ningún sitio. Todo queda en disco.

## Flujo principal

```
watcher.js  --live-->  pipeline.js  -->  recorder.js (yt-dlp + ffmpeg, segmentos de 30 s)
                            |       -->  chat.js (actividad por segundo)
                            |
                     cada 60 s: une los últimos 12 min
                            v
                       autoclip.py  --JSON-->  pipeline.js  -->  data/state.json
                            |
                            v
                  data/clips/<usuario>/<usuario>-<epoch>.mp4
```

## Mapa de archivos

| Archivo | Responsabilidad |
|---|---|
| `server.js` | Punto de entrada. API HTTP, panel estático, estado persistente, integración opcional con OBS |
| `lib/pipeline.js` | Orquesta una sesión por creador en vivo y registra los clips |
| `lib/watcher.js` | Consulta `https://kick.com/api/v2/channels/<usuario>` y emite `live` / `offline` |
| `lib/recorder.js` | Graba, limpia segmentos antiguos y arma la ventana de análisis |
| `lib/chat.js` | Cliente del chat de Kick por Pusher |
| `autoclip.py` | Detector y recortador. Se ejecuta como proceso aparte e imprime JSON |
| `public/` | Panel web sin framework ni compilación |
| `extension/` | Extensión de Chrome (Manifest V3), solo para el modo OBS |
| `scripts/install.sh`, `systemd/` | Instalación como servicio de usuario |

Dependencia de Node: `obs-websocket-js`. Externas: `ffmpeg`, `ffprobe`, `python3`, `yt-dlp`. Requiere Node 22+. No hay pruebas automatizadas ni paso de compilación.

## Algoritmo del detector (`autoclip.py`)

1. Calcula por segundo: subida de volumen (RMS) sobre la voz habitual, cambios de escena (`scdet`) y chat.
2. Pesos audio / escena / chat: `0.35 / 0.15 / 0.50` con chat, `0.80 / 0.20 / 0` sin chat.
3. Puntuación 0-100: mitad el máximo de los 5 s siguientes, mitad el promedio de los 10 s siguientes.
4. Descarta si queda bajo el umbral, o si el pico está a menos de 75 s del final y el directo sigue.
5. Recorta desde 40 s antes del pico. Dura entre 120 y 300 s.

Elige como máximo un momento por análisis. Los tramos ya recortados se excluyen con 30 s de margen.

Constantes: `PRE_ROLL`, `POST_ROLL`, `MIN_LENGTH`, `MAX_LENGTH`, `PENDING_MARGIN` en `autoclip.py`; `WINDOW_SECONDS`, `COOLDOWN_PAD` en `lib/pipeline.js`; `SEGMENT_SECONDS` y `retainSeconds` (1200) en `lib/recorder.js`.

## API HTTP

`GET /api/state` devuelve estado, creadores, clips, ajustes, directos y el token. Las rutas `POST` exigen la cabecera `X-Clippeo-Token`.

| Ruta | Cuerpo | Efecto |
|---|---|---|
| `/api/creators` | `{name, slug}` | Agrega un creador |
| `/api/auto` | `{enabled, threshold}` | Activa o pausa la detección; umbral entero de 30 a 90. `enabled` es obligatorio: si falta, se pausa |
| `/api/activate` | `{creatorId}` | OBS: inicia el Replay Buffer para ese creador |
| `/api/browser` | `{url}` | OBS: activa el creador de esa URL de Kick |
| `/api/clip` | `{}` | OBS: guarda el Replay Buffer |

Errores: `400` con `{error}`, `401` si el token no coincide. No hay ruta para borrar creadores ni clips.

## Datos

`data/state.json`: `{version: 2, token, creators: [{id, name, slug}], clips: [...], activeCreatorId, auto: {enabled, threshold}}`. Cada clip automático guarda `creatorId`, `creatorName`, `path`, `createdAt`, `source: "auto"`, `score`, `duration` y `signals`.

`data/` no está en git. Contiene el token y videos: no lo publiques.

## Problemas conocidos

- **Chat:** la clave pública de Pusher en `lib/chat.js` está obsoleta. Falta implementar el proveedor nuevo de Kick.
- **Sensibilidad en el panel:** `public/app.js` no escucha cambios del selector; el valor solo se envía al pulsar Pausar o Reanudar, y el refresco de 4 s lo revierte.
- **Duración en el panel:** `public/app.js` dice "1 a 2 minutos", pero el detector recorta de 2 a 5.
- **Reinicios:** las exclusiones de tramos ya recortados viven en memoria, así que reiniciar durante un directo podría repetir un clip (deducido del código, no reproducido).

## Convenciones

- Interfaz, mensajes, comentarios y documentación en español.
- Módulos ES en Node; Python sin dependencias externas.
- El servidor escucha solo en `127.0.0.1`.
- El producto y sus principios están en `PRODUCT.md`. Partes de ese archivo describen el primer prototipo basado en OBS, que hoy es un modo opcional.
