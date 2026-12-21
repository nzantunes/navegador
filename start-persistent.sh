#!/usr/bin/env bash
# ==============================================================================
# Papaléguas 24/7 Persistent Runner
# Mantém o Papaléguas ativo mesmo fechando a tampa do notebook.
# Reinicia automaticamente o servidor se travar ou cair.
# ==============================================================================

PROJECT_DIR="/home/nain/Área de trabalho/navegador"
PID_FILE="$PROJECT_DIR/papaleguas/data/supervisor.pid"
INHIBIT_PID_FILE="$PROJECT_DIR/papaleguas/data/lid-inhibit.pid"
LOG_FILE="$PROJECT_DIR/papaleguas/data/supervisor.log"
INHIBIT_WHO="Papaleguas-Supervisor"

cd "$PROJECT_DIR" || exit 1

# Garante permissões do GNOME para nunca suspender na tampa
apply_power_settings() {
    gsettings set org.gnome.settings-daemon.plugins.power lid-close-ac-action 'nothing' 2>/dev/null
    gsettings set org.gnome.settings-daemon.plugins.power lid-close-battery-action 'nothing' 2>/dev/null
    gsettings set org.gnome.settings-daemon.plugins.power sleep-inactive-ac-type 'nothing' 2>/dev/null
    gsettings set org.gnome.settings-daemon.plugins.power sleep-inactive-battery-type 'nothing' 2>/dev/null
}

# Verifica se já há bloqueio ativo no systemd-logind (tampa + sleep + idle)
is_lid_inhibited() {
    systemd-inhibit --list --no-pager 2>/dev/null | grep -q "$INHIBIT_WHO"
}

# Mantém bloqueio real no systemd-logind contra suspensão por tampa fechada (AC e bateria)
ensure_lid_inhibit() {
    mkdir -p "$(dirname "$INHIBIT_PID_FILE")"
    if is_lid_inhibited; then
        return 0
    fi
    if [ -f "$INHIBIT_PID_FILE" ]; then
        local old_pid
        old_pid=$(cat "$INHIBIT_PID_FILE" 2>/dev/null)
        if [ -n "$old_pid" ] && kill -0 "$old_pid" 2>/dev/null; then
            kill "$old_pid" 2>/dev/null || true
        fi
        rm -f "$INHIBIT_PID_FILE"
    fi
    if command -v systemd-inhibit >/dev/null 2>&1; then
        nohup setsid systemd-inhibit \
            --what=handle-lid-switch:sleep:idle \
            --who="$INHIBIT_WHO" \
            --why="Manter servidor Papaleguas 24/7 ativo mesmo com tampa fechada" \
            --mode=block \
            sleep infinity </dev/null >/dev/null 2>&1 &
        local inh_pid=$!
        echo "$inh_pid" > "$INHIBIT_PID_FILE"
        sleep 0.3
        if is_lid_inhibited; then
            echo "🔒 Bloqueio systemd-inhibit ativo (PID: $inh_pid — tampa/sleep/idle bloqueados na tomada e bateria)."
            return 0
        fi
    fi
    echo "⚠️  Não foi possível ativar systemd-inhibit automaticamente."
    return 1
}

stop_lid_inhibit() {
    if [ -f "$INHIBIT_PID_FILE" ]; then
        local inh_pid
        inh_pid=$(cat "$INHIBIT_PID_FILE" 2>/dev/null)
        if [ -n "$inh_pid" ] && kill -0 "$inh_pid" 2>/dev/null; then
            kill "$inh_pid" 2>/dev/null || true
        fi
        rm -f "$INHIBIT_PID_FILE"
    fi
    pkill -f "systemd-inhibit.*--who=$INHIBIT_WHO" 2>/dev/null || true
}

start() {
    apply_power_settings
    ensure_lid_inhibit

    if [ -f "$PID_FILE" ]; then
        PID=$(cat "$PID_FILE")
        if kill -0 "$PID" 2>/dev/null; then
            echo "✅ Papaléguas Supervisor já está em execução (PID: $PID)."
            exit 0
        fi
    fi

    echo "🛡️  Proteção de tampa do notebook configurada (não suspende ao fechar)."
    echo "🚀 Iniciando o Supervisor 24/7 com auto-reinício..."

    mkdir -p "$(dirname "$PID_FILE")"

    # Inicia o supervisor completamente desacoplado da sessão de terminal (setsid) em modo headless (Zero Electron)
    PAPALEGUAS_HEADLESS="${PAPALEGUAS_HEADLESS:-1}" setsid node bin/papaleguas-watchdog.js </dev/null >> "$LOG_FILE" 2>&1 &

    # Garante que o Cloudflare Tunnel oficial para papaleguas.app esteja ativo
    if ! pgrep -f "cloudflared.*tunnel" > /dev/null; then
        echo "🌐 Conectando Cloudflare Tunnel para papaleguas.app..."
        setsid bash ./start_tunnel.sh </dev/null >> "$PROJECT_DIR/papaleguas/data/cloudflared.log" 2>&1 &
    fi

    sleep 1
    if [ -f "$PID_FILE" ]; then
        SUPERVISOR_PID=$(cat "$PID_FILE")
    else
        SUPERVISOR_PID=$!
    fi

    echo "✅ Papaléguas Supervisor ativo em segundo plano (PID: $SUPERVISOR_PID)."
    echo "📄 Logs em: $LOG_FILE"
    echo "🌍 Domínio oficial ativo: https://papaleguas.app"
    echo "📱 Conexões externas mantidas via Cloudflare (https://papaleguas.app)."
}

stop() {
    stop_lid_inhibit
    if [ -f "$PID_FILE" ]; then
        PID=$(cat "$PID_FILE")
        echo "🛑 Parando o Supervisor (PID: $PID)..."
        kill "$PID" 2>/dev/null
        rm -f "$PID_FILE"
        fuser -k 8080/tcp 2>/dev/null
        pkill -f "electron --no-sandbox" 2>/dev/null
        rm -f /home/nain/.config/papaleguas-tor/Singleton* 2>/dev/null
        pkill -f "cloudflared.*tunnel" 2>/dev/null
        pkill -9 -f "ngrok.*http" 2>/dev/null
        echo "✅ Papaléguas, Túnel e Supervisor finalizados."
    else
        echo "ℹ️ Nenhum supervisor em execução encontrado."
    fi
}

status() {
    if [ -f "$PID_FILE" ]; then
        PID=$(cat "$PID_FILE")
        if kill -0 "$PID" 2>/dev/null; then
            echo "🟢 Supervisor está ATIVO (PID: $PID)."
        else
            echo "🔴 Supervisor parou (PID antigo: $PID)."
        fi
    else
        echo "⚪ Supervisor desligado."
    fi
    if is_lid_inhibited; then
        echo "🔒 Proteção de tampa fechada: ATIVA (systemd-inhibit block em handle-lid-switch:sleep:idle)."
    else
        echo "⚠️  Proteção de tampa fechada: INATIVA (execute ./start-persistent.sh inhibit)."
    fi
    node bin/papaleguas-watchdog.js status
}

logs() {
    tail -n 40 -f "$LOG_FILE"
}

case "$1" in
    start)
        start
        ;;
    inhibit)
        apply_power_settings
        ensure_lid_inhibit
        ;;
    stop)
        stop
        ;;
    restart)
        stop
        sleep 2
        start
        ;;
    status)
        status
        ;;
    logs)
        logs
        ;;
    *)
        echo "Uso: $0 {start|stop|restart|status|logs|inhibit}"
        echo "Executando start por padrão..."
        start
        ;;
esac
