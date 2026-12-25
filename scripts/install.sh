#!/usr/bin/env bash
# Instala CLIPPEO como servicio de usuario (systemd). Uso: scripts/install.sh
set -euo pipefail
APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
NODE="$(command -v node || true)"
for tool in node ffmpeg ffprobe python3 yt-dlp; do
  command -v "$tool" >/dev/null || { echo "Falta '$tool'. Instálalo y vuelve a ejecutar." >&2; exit 1; }
done
(cd "$APP_DIR" && [ -d node_modules ] || npm install --omit=dev)
mkdir -p "$HOME/.config/systemd/user" "$HOME/.config/clippeo"
[ -f "$HOME/.config/clippeo/env" ] || cat > "$HOME/.config/clippeo/env" <<'ENV'
# Opciones de CLIPPEO (descomenta para cambiar)
#CLIPPEO_PORT=4173
#WATCH_INTERVAL_SECONDS=45
#AUTO_INTERVAL_SECONDS=60
#CLIPPEO_DATA_DIR=/ruta/a/datos
ENV
sed -e "s|@APP_DIR@|$APP_DIR|g" -e "s|@NODE@|$NODE|g" -e "s|@PATH@|$PATH|g" \
  "$APP_DIR/systemd/clippeo.service.in" > "$HOME/.config/systemd/user/clippeo.service"
systemctl --user daemon-reload
systemctl --user enable --now clippeo.service
loginctl enable-linger "$USER" 2>/dev/null || echo "Aviso: no se pudo activar 'linger'; el servicio arrancará al iniciar sesión."
echo "CLIPPEO activo. Panel: http://127.0.0.1:4173  ·  Logs: journalctl --user -u clippeo -f"
