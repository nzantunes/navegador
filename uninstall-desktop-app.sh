#!/usr/bin/env bash
# Remove apenas o aplicativo desktop Electron instalado no PC (atalhos, launcher, ícones e perfis ~/.config),
# mantendo intactos o código-fonte, a chave Android (keystore/), o túnel cloudflared e o servidor headless na porta 8080.
set -euo pipefail

PROJECT_DIR="/home/nain/Área de trabalho/navegador"

echo "=== [1/4] Fechando o aplicativo desktop Electron e o supervisor antigo ==="
pkill -TERM -f "papaleguas-watchdog\.js" 2>/dev/null || true
pkill -TERM -f "electron --no-sandbox" 2>/dev/null || true
sleep 1.5
pkill -KILL -f "electron --no-sandbox" 2>/dev/null || true

echo "=== [2/4] Removendo atalhos, launcher, ícones e perfis ~/.config do app desktop ==="
rm -f \
  "$HOME/.local/share/applications/papaleguas-browser.desktop" \
  "$HOME/.local/share/applications/papaleguas-tor.desktop" \
  "$HOME/Área de trabalho/Papaléguas Super Navegador.desktop" \
  "$HOME/.local/bin/papaleguas-browser" \
  "$HOME/.local/share/icons/papaleguas-tor.png" \
  "$HOME/.local/share/icons/hicolor/512x512/apps/papaleguas-tor.png"

rm -rf \
  "$HOME/.local/share/papaleguas-browser" \
  "$HOME/.config/papaleguas-tor" \
  "$HOME/.config/navegador" \
  "$HOME/.config/papaleguas_prefs"

update-desktop-database "$HOME/.local/share/applications" 2>/dev/null || true

echo "=== [3/4] Subindo o servidor Papaléguas em modo headless (Zero Electron) ==="
cd "$PROJECT_DIR"
rm -f "$PROJECT_DIR/papaleguas/data/supervisor.pid"
PAPALEGUAS_HEADLESS=1 bash "$PROJECT_DIR/start-persistent.sh" start

echo "=== [4/4] Verificando status ==="
for _ in 1 2 3 4 5 6 7 8 9 10; do
  if curl -fsS "http://127.0.0.1:8080/api/ping" >/dev/null 2>&1; then
    break
  fi
  sleep 1
done

echo ""
echo "✅ Aplicativo desktop removido do PC!"
echo "• Processos Electron ativos: $(pgrep -cf 'electron --no-sandbox' || echo 0)"
echo "• Servidor headless (8080):  $(curl -sS -o /dev/null -w 'HTTP %{http_code}' http://127.0.0.1:8080/api/ping || echo 'off')"
echo "• Túnel cloudflared:         $(pgrep -cf 'cloudflared.*tunnel' || echo 0) processo(s)"
echo "• Site no ar:                https://papaleguas.app"
