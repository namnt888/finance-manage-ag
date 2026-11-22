#!/usr/bin/env bash
set -Eeuo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENV_FILE="${ENV_FILE:-"$ROOT/.env"}"
COMPOSE_FILE="${COMPOSE_FILE:-"$ROOT/compose.yaml"}"

if [[ ! -f "$ENV_FILE" ]]; then
  echo "ERROR: $ENV_FILE is missing" >&2
  exit 1
fi

set -a
# shellcheck disable=SC1090
. "$ENV_FILE"
set +a

compose=(docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE" --profile foundation)

"${compose[@]}" ps
running="$("${compose[@]}" ps --status running --services)"
for service in caddy cloudflared; do
  grep -qx "$service" <<<"$running" || {
    echo "ERROR: $service is not running" >&2
    "${compose[@]}" logs --tail=80 "$service"
    exit 1
  }
done

port="${GATEWAY_LOOPBACK_PORT:-8080}"
for attempt in $(seq 1 20); do
  body="$(curl --fail --silent --show-error --max-time 5 "http://127.0.0.1:${port}/healthz" 2>/dev/null || true)"
  if [[ "$body" == "ok" ]]; then
    echo "OK: Caddy loopback health endpoint returned ok"
    break
  fi
  if [[ "$attempt" -eq 20 ]]; then
    echo "ERROR: Caddy health endpoint did not become ready" >&2
    exit 1
  fi
  sleep 2
done

root_body="$(curl --fail --silent --show-error --max-time 5 "http://127.0.0.1:${port}/")"
[[ "$root_body" == *'"phase":1'* ]] || {
  echo "ERROR: Phase 1 gateway response is unexpected" >&2
  exit 1
}

echo "OK: Phase 1 services are running"
echo "NEXT: verify ${PUBLIC_GATEWAY_HOSTNAME} shows the same JSON through Cloudflare Tunnel"
echo "SECURITY: never print CLOUDFLARE_TUNNEL_TOKEN in smoke output"
