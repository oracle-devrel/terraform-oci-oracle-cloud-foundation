#!/usr/bin/env bash
# Manage the FleetFlow local DDS application.
#
# Usage:
#   ./fleetflow.sh [start|stop|restart|status|verify]
#
# Application: 127.0.0.1:3000 by default.
# The application reads its local DDS configuration from .env.

set -Eeuo pipefail
PROJECT_DIR="$(cd -P "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
RUNTIME_DIR="$PROJECT_DIR/.fleetflow-runtime"
APP_PID_FILE="$RUNTIME_DIR/fleetflow-dds.pid"
APP_LOG_FILE="$RUNTIME_DIR/fleetflow-dds.log"
APP_PATTERN='server/start-dds-stack\.mjs'

log() { printf 'FleetFlow: %s\n' "$*"; }
fail() { printf 'FleetFlow: %s\n' "$*" >&2; exit 1; }
node_binary() { command -v node || fail 'Node.js is not available on PATH.'; }

process_cwd() {
  lsof -a -p "$1" -d cwd -Fn 2>/dev/null | awk '/^n/ { sub(/^n/, ""); print; exit }'
}

# Only manage matching processes started in the relevant project directory.
managed_pids() {
  local dir="$1" pattern="$2" pid_file="$3" pid command
  if [[ -r "$pid_file" ]]; then
    read -r pid < "$pid_file" || true
    if [[ "$pid" =~ ^[0-9]+$ ]] && kill -0 "$pid" 2>/dev/null; then
      command="$(ps -p "$pid" -o command= 2>/dev/null || true)"
      if [[ "$(process_cwd "$pid")" == "$dir" ]] && [[ "$command" =~ $pattern ]]; then printf '%s\n' "$pid"; fi
    fi
  fi
  while IFS= read -r pid; do
    [[ "$pid" =~ ^[0-9]+$ ]] || continue
    if kill -0 "$pid" 2>/dev/null && [[ "$(process_cwd "$pid")" == "$dir" ]]; then printf '%s\n' "$pid"; fi
  done < <(pgrep -f "$pattern" 2>/dev/null || true)
}

runtime_pids() { managed_pids "$1" "$2" "$3" | awk '!seen[$0]++'; }
prepare_runtime() { mkdir -p "$RUNTIME_DIR"; chmod 700 "$RUNTIME_DIR"; }
owns_port() { lsof -nP -a -p "$1" -iTCP:"$2" -sTCP:LISTEN -t 2>/dev/null | awk 'NF { found=1 } END { exit !found }'; }

app_config() {
  local node_bin
  node_bin="$(node_binary)"
  (cd "$PROJECT_DIR" && "$node_bin" --input-type=module -e '
    try {
      const { loadConfig } = await import("./server/dds-gateway.mjs");
      const config = loadConfig();
      if (!config.usesLocalDirectAuthentication || config.authDisabled) throw new Error("Local DDS authentication must be enabled (FLEETFLOW_DDS_AUTH_MODE=local-direct).");
      console.log(config.port);
    } catch (error) {
      console.error(`FleetFlow configuration: ${error.message}`);
      process.exitCode = 1;
    }
  ' | tail -n 1) || fail 'application configuration preflight failed; check the local .env file.'
}

app_port() {
  local node_bin
  node_bin="$(node_binary)"
  (cd "$PROJECT_DIR" && "$node_bin" --input-type=module -e '
    import { existsSync } from "node:fs";
    const settingsFile = process.env.DDS_ENV_FILE || ".env";
    if (process.env.DDS_ENV_FILE || existsSync(settingsFile)) process.loadEnvFile(settingsFile);
    const port = Number(process.env.PORT || 3000);
    if (!Number.isInteger(port) || port < 1 || port > 65535) process.exit(1);
    console.log(port);
  ') || fail 'PORT must be a valid port in the application .env file.'
}

stop_service() {
  local label="$1" dir="$2" pattern="$3" pid_file="$4" pids pid attempt listen_port check_status
  pids="$(runtime_pids "$dir" "$pattern" "$pid_file")"
  if [[ -z "$pids" ]]; then
    rm -f "$pid_file"
    log "$label is not running."
    return 0
  fi
  log "stopping $label..."
  while IFS= read -r pid; do [[ -n "$pid" ]] && kill -TERM "$pid" 2>/dev/null || true; done <<< "$pids"
  for attempt in {1..20}; do
    if [[ -z "$(runtime_pids "$dir" "$pattern" "$pid_file")" ]]; then
      rm -f "$pid_file"
      log "$label stopped."
      return 0
    fi
    sleep 1
  done
  fail "$label did not stop within 20 seconds; inspect the process before retrying."
}

status_service() {
  local label="$1" dir="$2" pattern="$3" pid_file="$4" log_file="$5" pids
  pids="$(runtime_pids "$dir" "$pattern" "$pid_file")"
  [[ -n "$pids" ]] || { log "$label is not running."; return 1; }
  log "$label is running (PID$(printf '%s\n' "$pids" | awk 'NR>1 { multi=1 } END { if (multi) printf "s" }'): $(printf '%s\n' "$pids" | paste -sd ', ' -))."
  [[ -f "$log_file" ]] && log "log: $log_file"
  return 0
}

verify_app() {
  local port response node_bin
  port="$(app_port)"
  response="$(curl --fail --silent --show-error --max-time 5 "http://127.0.0.1:$port/health")" || fail "application health check failed on port $port."
  node_bin="$(node_binary)"
  printf '%s' "$response" | "$node_bin" -e '
    let s=""; process.stdin.on("data", x=>s+=x); process.stdin.on("end",()=>{try{const h=JSON.parse(s); if(h.status!=="ok" || h.authentication!=="local-direct-users" || h.deepDataSecurity!=="local-dds-pools") process.exit(1)}catch{process.exit(1)}});
  ' || fail 'the application is not reporting local DDS authentication and pools.'
  log "application health and local DDS pools verified on port $port."
}

start_app() {
  local port node_bin pid attempt
  [[ -f "$PROJECT_DIR/package.json" && -f "$PROJECT_DIR/server/start-dds-stack.mjs" ]] || fail 'application files are missing.'
  [[ -d "$PROJECT_DIR/node_modules" ]] || fail 'dependencies are missing; run npm ci first.'
  [[ -f "$PROJECT_DIR/dist/index.html" ]] || fail 'the browser application is not built; run npm run build first.'
  node_bin="$(node_binary)"
  port="$(app_config)"
  [[ "$port" =~ ^[0-9]+$ ]] || fail 'application configuration returned an invalid port.'
  log 'local DDS configuration verified.'
  prepare_runtime
  stop_service 'application' "$PROJECT_DIR" "$APP_PATTERN" "$APP_PID_FILE"
  (cd "$PROJECT_DIR"; nohup "$node_bin" server/start-dds-stack.mjs >> "$APP_LOG_FILE" 2>&1 & printf '%s\n' "$!" > "$APP_PID_FILE")
  read -r pid < "$APP_PID_FILE"
  for attempt in {1..20}; do
    if ! kill -0 "$pid" 2>/dev/null; then rm -f "$APP_PID_FILE"; fail "application exited during startup; inspect $APP_LOG_FILE"; fi
    if owns_port "$pid" "$port" && curl --fail --silent --max-time 1 "http://127.0.0.1:$port/health" >/dev/null 2>&1; then verify_app; log "application started (PID $pid). Open http://127.0.0.1:$port"; return 0; fi
    sleep 1
  done
  fail "application did not become healthy within 20 seconds; inspect $APP_LOG_FILE."
}

case "${1:-start}" in
  start|restart) start_app ;;
  stop) stop_service 'application' "$PROJECT_DIR" "$APP_PATTERN" "$APP_PID_FILE" ;;
  status) status_service 'application' "$PROJECT_DIR" "$APP_PATTERN" "$APP_PID_FILE" "$APP_LOG_FILE" ;;
  verify) verify_app ;;
  -h|--help|help) sed -n '2,8p' "$0" ;;
  *) fail "unknown command '$1'. Use start, stop, restart, status or verify." ;;
esac
