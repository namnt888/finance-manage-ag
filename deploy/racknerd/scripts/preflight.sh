#!/usr/bin/env bash
set -Eeuo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENV_FILE="${ENV_FILE:-"$ROOT/.env"}"
COMPOSE_FILE="${COMPOSE_FILE:-"$ROOT/compose.yaml"}"

failures=0
warnings=0

fail() {
  printf 'ERROR: %s\n' "$*" >&2
  failures=$((failures + 1))
}

warn() {
  printf 'WARN: %s\n' "$*" >&2
  warnings=$((warnings + 1))
}

ok() {
  printf 'OK: %s\n' "$*"
}

if [[ ! -f "$ENV_FILE" ]]; then
  fail "$ENV_FILE is missing; copy .env.example to .env and fill the required values"
else
  mode="$(stat -c '%a' "$ENV_FILE" 2>/dev/null || stat -f '%Lp' "$ENV_FILE")"
  [[ "$mode" == "600" ]] || fail "$ENV_FILE must be chmod 600 (current mode: $mode)"
  set -a
  # shellcheck disable=SC1090
  . "$ENV_FILE"
  set +a
fi

required_vars=(
  CADDY_IMAGE
  CLOUDFLARED_IMAGE
  CLOUDFLARE_TUNNEL_TOKEN
  PUBLIC_GATEWAY_HOSTNAME
)
for name in "${required_vars[@]}"; do
  if [[ -z "${!name:-}" ]]; then
    fail "$name is required in $ENV_FILE"
  fi
done

if [[ "${CLOUDFLARE_TUNNEL_TOKEN:-}" == *"replace-with"* ]]; then
  fail "CLOUDFLARE_TUNNEL_TOKEN still contains the example placeholder"
fi
if [[ "${PUBLIC_GATEWAY_HOSTNAME:-}" == *"your-domain.example"* ]] \
  || [[ "${PUBLIC_GATEWAY_HOSTNAME:-}" == *"://"* ]] \
  || [[ "${PUBLIC_GATEWAY_HOSTNAME:-}" == */* ]]; then
  fail "PUBLIC_GATEWAY_HOSTNAME must be a hostname only, without protocol or path"
fi
if [[ "${CADDY_IMAGE:-}" == *":latest"* || "${CLOUDFLARED_IMAGE:-}" == *":latest"* ]]; then
  fail "container images must be pinned; do not deploy a :latest tag"
fi

if command -v docker >/dev/null 2>&1 && docker compose version >/dev/null 2>&1; then
  ok "Docker Compose is available"
  if [[ -f "$ENV_FILE" ]]; then
    docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE" --profile foundation config --quiet \
      || fail "Docker Compose configuration is invalid"
  fi
else
  fail "Docker Engine with the Compose plugin is required"
fi

if [[ -r /proc/meminfo ]]; then
  memory_kb="$(awk '/MemTotal:/ {print $2; exit}' /proc/meminfo)"
  memory_mb=$((memory_kb / 1024))
  [[ "$memory_mb" -ge 2300 ]] || warn "host has ${memory_mb}MB RAM; Phase 1 targets 2.5GB and later phases need careful profile limits"
  swap_kb="$(awk '/SwapTotal:/ {print $2; exit}' /proc/meminfo)"
  swap_mb=$((swap_kb / 1024))
  [[ "$swap_mb" -ge 1024 ]] || warn "swap is ${swap_mb}MB; add 1-2GB swap before enabling Open WebUI/PostgreSQL"
  ok "memory ${memory_mb}MB, swap ${swap_mb}MB"
fi

cpu_count="$(getconf _NPROCESSORS_ONLN 2>/dev/null || nproc 2>/dev/null || echo 1)"
[[ "$cpu_count" -ge 2 ]] || warn "host exposes ${cpu_count} vCPU; 2 vCPU is the tested target"

disk_bytes="$(df -Pk "$ROOT" | awk 'NR==2 {print $4}')"
disk_mb=$((disk_bytes / 1024))
[[ "$disk_mb" -ge 20000 ]] || warn "only ${disk_mb}MB free under $ROOT; keep at least 20GB free before database/backup phases"
ok "host capacity: ${cpu_count} vCPU, ${disk_mb}MB free disk"

if git -C "$ROOT" ls-files --error-unmatch .env >/dev/null 2>&1; then
  fail "deploy/racknerd/.env must never be tracked by Git"
else
  ok ".env is not tracked by Git"
fi

printf '\nPreflight summary: %d error(s), %d warning(s)\n' "$failures" "$warnings"
if ((failures > 0)); then
  exit 1
fi
