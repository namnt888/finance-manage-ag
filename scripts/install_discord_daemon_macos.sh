#!/usr/bin/env bash
set -euo pipefail

# Generate and optionally install macOS launchd service for the Discord Gateway Daemon.
# Usage:
#   bash scripts/install_discord_daemon_macos.sh            # Print generated plist + instructions
#   bash scripts/install_discord_daemon_macos.sh --install  # Write plist & load into launchd
#   bash scripts/install_discord_daemon_macos.sh --uninstall
#   bash scripts/install_discord_daemon_macos.sh --status

LABEL="com.finance-manage-ag.discord-daemon"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
DAEMON_SCRIPT="${REPO_ROOT}/scripts/discord_gateway_daemon.mjs"
NODE_BIN="$(command -v node || true)"
LAUNCH_AGENTS_DIR="${HOME}/Library/LaunchAgents"
PLIST_PATH="${LAUNCH_AGENTS_DIR}/${LABEL}.plist"
LOG_DIR="${HOME}/Library/Logs"
OUT_LOG="${LOG_DIR}/finance-manage-ag-discord-daemon.out.log"
ERR_LOG="${LOG_DIR}/finance-manage-ag-discord-daemon.err.log"

if [[ -z "${NODE_BIN}" ]]; then
  echo "Error: node binary not found in PATH. Install Node 22+ first." >&2
  exit 1
fi

render_plist() {
  cat <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${NODE_BIN}</string>
    <string>${DAEMON_SCRIPT}</string>
  </array>
  <key>WorkingDirectory</key>
  <string>${REPO_ROOT}</string>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>ThrottleInterval</key>
  <integer>10</integer>
  <key>StandardOutPath</key>
  <string>${OUT_LOG}</string>
  <key>StandardErrorPath</key>
  <string>${ERR_LOG}</string>
</dict>
</plist>
EOF
}

ACTION="${1:---print}"

case "${ACTION}" in
  --print)
    render_plist
    echo "" >&2
    echo "# Preview only. To install and start as a LaunchAgent:" >&2
    echo "#   bash scripts/install_discord_daemon_macos.sh --install" >&2
    ;;
  --install)
    mkdir -p "${LAUNCH_AGENTS_DIR}" "${LOG_DIR}"
    render_plist > "${PLIST_PATH}"
    chmod 644 "${PLIST_PATH}"
    UID_NUM="$(id -u)"
    launchctl bootout "gui/${UID_NUM}/${LABEL}" 2>/dev/null || true
    if launchctl bootstrap "gui/${UID_NUM}" "${PLIST_PATH}" 2>/dev/null; then
      launchctl kickstart -k "gui/${UID_NUM}/${LABEL}" 2>/dev/null || true
    else
      launchctl unload "${PLIST_PATH}" 2>/dev/null || true
      launchctl load -w "${PLIST_PATH}"
    fi
    echo "Installed and started ${LABEL}"
    echo "  Plist: ${PLIST_PATH}"
    echo "  Logs:  ${OUT_LOG}"
    echo "         ${ERR_LOG}"
    ;;
  --uninstall)
    UID_NUM="$(id -u)"
    launchctl bootout "gui/${UID_NUM}/${LABEL}" 2>/dev/null || launchctl unload "${PLIST_PATH}" 2>/dev/null || true
    rm -f "${PLIST_PATH}"
    echo "Uninstalled ${LABEL} (${PLIST_PATH})"
    ;;
  --status)
    launchctl list | grep -F "${LABEL}" || echo "${LABEL} is not loaded"
    ;;
  *)
    echo "Usage: $0 [--print|--install|--uninstall|--status]" >&2
    exit 1
    ;;
esac
