#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
for tool in docker openssl curl; do command -v "$tool" >/dev/null; done
compose() {
  if command -v docker-compose >/dev/null; then docker-compose "$@"
  elif docker image inspect docker/compose:1.29.2 >/dev/null 2>&1; then
    docker run --rm --pull=never -e COMPOSE_API_VERSION=1.44 -e DOCKER_API_VERSION=1.44 \
      -v /var/run/docker.sock:/var/run/docker.sock -v "$PWD:$PWD" -w "$PWD" docker/compose:1.29.2 "$@"
  else docker compose "$@"; fi
}
if [[ ! -s .env ]]; then
  : "${PUBLIC_BASE_URL:?Set PUBLIC_BASE_URL=https://your-public-host before first run}"
  [[ "$PUBLIC_BASE_URL" =~ ^https://[a-zA-Z0-9.-]+$ ]] || { echo 'Use a public HTTPS origin without a path.' >&2; exit 1; }
  (umask 077; printf 'PUBLIC_BASE_URL=%s\nPROXY_NETWORK=%s\nWEBHOOK_SECRET=%s\n' \
    "$PUBLIC_BASE_URL" "${PROXY_NETWORK:-issue-tracking-public}" "$(openssl rand -hex 32)" > .env)
fi
origin=$(sed -n 's/^PUBLIC_BASE_URL=//p' .env)
network=$(sed -n 's/^PROXY_NETWORK=//p' .env)
[[ "$origin" =~ ^https://[a-zA-Z0-9.-]+$ && "$network" =~ ^[a-zA-Z0-9_.-]+$ ]] || { echo 'Invalid origin or proxy network in .env.' >&2; exit 1; }
export PUBLIC_BASE_URL="$origin" PROXY_NETWORK="$network"
unset WEBHOOK_SECRET
docker network inspect "$network" >/dev/null 2>&1 || docker network create "$network" >/dev/null
compose config --quiet
running=$(docker ps -q --filter label=com.docker.compose.project=issue-tracking --filter label=com.docker.compose.service=board)
if [[ -z "$running" || "${REBUILD_BOARD:-0}" == 1 ]]; then
  compose build board
  compose stop board
  compose rm -f board
  compose up -d --no-deps board
fi
if [[ "$network" == issue-tracking-public ]]; then
  install -d -m 0700 .lab-runtime
  printf '%s {\n    reverse_proxy issue-tracking-app:3000\n}\n' "$origin" > .lab-runtime/Caddyfile
  if docker container inspect issue-tracking-https >/dev/null 2>&1; then
    docker start issue-tracking-https >/dev/null
    docker exec issue-tracking-https caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile
  else
    docker run -d --name issue-tracking-https --restart unless-stopped --network "$network" \
      -p 80:80 -p 443:443 -v "$PWD/.lab-runtime/Caddyfile:/etc/caddy/Caddyfile:ro" \
      -v issue-tracking-caddy-data:/data caddy:2 >/dev/null
  fi
fi
curl -fsS --retry 12 --retry-delay 5 --retry-all-errors --max-time 10 "$origin/api/issues" >/dev/null
code=$(curl -sS --max-time 10 -o /dev/null -w '%{http_code}' -X POST "$origin/webhooks/dynatrace")
[[ "$code" == 401 ]]
printf 'Board: %s/\nWebhook: %s/webhooks/dynatrace (unauthenticated request rejected)\n' "$origin" "$origin"
