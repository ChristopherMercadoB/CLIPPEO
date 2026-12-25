# CLIPPEO

Servicio en segundo plano que vigila a tus creadores de Kick, graba sus directos y guarda clips de **1 a 2 minutos** cuando detecta un momento fuerte. No necesita OBS, navegador ni ventanas abiertas.

## Cómo funciona

1. **Vigilante** (`lib/watcher.js`): consulta cada ~45 s si los creadores registrados están en vivo.
2. **Grabador** (`lib/recorder.js`): con `yt-dlp` + `ffmpeg` guarda el directo en segmentos de 30 s sin recodificar, conserva ~20 min y borra el resto.
3. **Detector** (`autoclip.py`): cada minuto analiza los últimos 6 min con señales de volumen (relativo a la voz habitual del streamer), cambios de escena y, cuando está disponible, actividad del chat. Si el mejor momento supera el umbral, recorta un clip de 60–120 s con ~25 s de contexto previo y espera a que la actividad baje.
4. **Panel** en <http://127.0.0.1:4173>: creadores, estado en vivo, clips y sensibilidad.

Los clips quedan en `data/clips/<creador>/` y se registran en `data/state.json`.

## Instalación (Linux)

Requisitos: `node` 22+, `ffmpeg`, `python3`, `yt-dlp`.

```bash
scripts/install.sh
```

Instala y arranca el servicio de usuario `clippeo`, que se reinicia solo si falla y arranca con la sesión. Logs: `journalctl --user -u clippeo -f`. Opciones en `~/.config/clippeo/env`.

Para probarlo sin instalar: `npm start`. Luego agrega creadores en el panel (usuario de Kick); no hay nada más que activar.

## Límites actuales

- **Chat desactivado.** Kick cambió su sistema de chat en tiempo real y la clave pública anterior ya no funciona (`lib/chat.js` lo detecta). Mientras tanto el detector usa solo audio y escena. Recuperar el chat requiere implementar el nuevo proveedor de Kick (`/v1/realtime/...`, Centrifugo); el detector ya acepta esa señal.
- **La puntuación estima momentos interesantes, no predice viralidad.** Ajusta la sensibilidad en el panel tras revisar clips reales. No entiende el significado del habla ni acciones solo visuales.
- La API pública de Kick no documenta límites de tasa; el vigilante usa backoff ante 403/429/5xx.
- Aún no hay edición vertical, subida a nube ni asignación a clippers.

## Modo OBS (opcional, heredado)

Con `CLIPPEO_OBS=1` se reactiva la conexión a OBS (obs-websocket, puerto 4455, Replay Buffer), el botón **Guardar clip** y la extensión de Chrome en `extension/`.
