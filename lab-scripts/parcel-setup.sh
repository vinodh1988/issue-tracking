#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
# Read plain KEY=value entries. Explicit environment variables take precedence.
config=${PARCEL_SETUP_ENV:-.env.parcel}
if [[ -f "$config" ]]; then
  while IFS= read -r line || [[ -n "$line" ]]; do
    line=${line%$'\r'}
    case "$line" in ''|\#*) continue ;; esac
    key=${line%%=*}
    value=${line#*=}
    case "$key" in
      DTCTL_CONTEXT|DTCTL_BIN|ISSUE_BOARD_ENV|DT_HOST_ID|DT_ACTOR_ID|DT_SERVICE_ID|PARCEL_STACK_DIR|TRACKER_SECRET_DIR|ISSUE_BOARD_VAULT_NAME|TRAFFIC_RECOVERY_SECONDS|RUN_SMOKE) ;;
      *) printf 'Unknown Parcel setting in %s: %s\n' "$config" "$key" >&2; exit 1 ;;
    esac
    [[ "$line" == *=* ]] || { printf 'Expected KEY=value for %s in %s\n' "$key" "$config" >&2; exit 1; }
    if [[ ! -v "$key" ]]; then export "$key=$value"; fi
  done < "$config"
elif [[ -n "${PARCEL_SETUP_ENV:-}" ]]; then
  printf 'Parcel settings file not found: %s\n' "$config" >&2
  exit 1
fi
for tool in docker curl openssl python3 jq git; do command -v "$tool" >/dev/null; done
dtctl_bin=${DTCTL_BIN:-}
if [[ -z "$dtctl_bin" ]]; then dtctl_bin=$(command -v dtctl || printf '%s/dynatrace/dtctl' "$HOME"); fi
ctx=${DTCTL_CONTEXT:-parcel-workflow}
dt() { "$dtctl_bin" --context "$ctx" "$@"; }
compose() {
  if command -v docker-compose >/dev/null; then docker-compose "$@"
  elif docker image inspect docker/compose:1.29.2 >/dev/null 2>&1; then
    docker run --rm --pull=never -e COMPOSE_API_VERSION=1.44 -e DOCKER_API_VERSION=1.44 \
      -e TRACKER_SECRET_DIR -e TRAFFIC_RECOVERY_SECONDS -e LAB_OTLP_TRACES_ENDPOINT -e LAB_OTLP_TRACES_HEADERS \
      -v /var/run/docker.sock:/var/run/docker.sock -v "$PWD:$PWD" -w "$PWD" docker/compose:1.29.2 "$@"
  else docker compose "$@"; fi
}
ensure_service() {
  local project=$1 service=$2 existing
  shift 2
  existing=$(docker ps -aq --filter "label=com.docker.compose.project=$project" --filter "label=com.docker.compose.service=$service" | head -1)
  if [[ -n "$existing" ]]; then
    if [[ $(docker inspect -f '{{.State.Running}}' "$existing") != true ]]; then docker start "$existing" >/dev/null; fi
  else compose -p "$project" "$@" up -d --build "$service"; fi
}
board_env=${ISSUE_BOARD_ENV:-$HOME/dynatrace/cli-project/issue-tracking/.env}
[[ -r "$board_env" ]] || { echo 'Run the Issue Tracking setup first and set ISSUE_BOARD_ENV to its .env path.' >&2; exit 1; }
board=$(sed -n 's/^PUBLIC_BASE_URL=//p' "$board_env")
[[ "$board" =~ ^https://[a-zA-Z0-9.-]+$ ]] || { echo 'Invalid PUBLIC_BASE_URL in the board .env.' >&2; exit 1; }
curl -fsS --max-time 15 "$board/api/issues" >/dev/null
dt doctor
state=$(mktemp -d)
trap 'rm -f "$state"/*.json; rmdir "$state"' EXIT
settings_schema=builtin:davis.anomaly-detectors
host_name=${board#https://}
alert_title='Parcel tracking: Carrier outage'
workflow_title='Parcel Carrier Outage to Issue Board'
render_detector() {
  local service_id=${DT_SERVICE_ID:-}
  if [[ -z "$service_id" ]]; then
    service_id=$(dt query 'smartscapeNodes SERVICE | filter name == "tracking-api" | fields id' -o json |
      jq -er '.records | if length==1 then .[0].id else error("Set DT_SERVICE_ID to the tracking-api Smartscape service ID") end')
  fi
  bash workflow/build-issue-board-detector.sh "$DT_HOST_ID" "$DT_ACTOR_ID" "$service_id" > "$state/detector.json"
}
export TRACKER_SECRET_DIR=${TRACKER_SECRET_DIR:-/etc/parcel-issue-tracker}
if ! docker ps -aq --filter label=com.docker.compose.project=parcel-issue-tracker --filter label=com.docker.compose.service=tracker | grep -q .; then
  sudo -n install -d -m 0750 -o root -g 10001 "$TRACKER_SECRET_DIR"
  sudo -n bash -c 'set -eu; umask 077; for name in class-password webhook-token; do
    file="$1/$name"; [[ -s "$file" ]] || openssl rand -hex 32 > "$file"
    chown root:10001 "$file"; chmod 0440 "$file"; done' _ "$TRACKER_SECRET_DIR"
fi
ensure_service parcel-issue-tracker tracker -f docker-compose.legacy.yml
curl -fsS --retry 8 --retry-all-errors --max-time 6 http://127.0.0.1:8092/health | jq -e '.status=="ok"'
vault_name=${ISSUE_BOARD_VAULT_NAME:-Parcel Issue Board webhook}
vault=$(dt exec api /platform/credential-vault/v1/entries -o json |
  jq -r --arg name "$vault_name" '[..|objects|select(.name?==$name)|.id][0] // empty')
if [[ -z "$vault" ]]; then
  vault=$(sed -n 's/^WEBHOOK_SECRET=//p' "$board_env" |
    jq -Rn --arg name "$vault_name" 'input as $password | {name:$name,type:"USERNAME_PASSWORD",scopes:["APP_ENGINE"],ownerAccessOnly:true,allowContextlessRequests:true,user:"dynatrace",password:$password}' |
    dt exec api /platform/credential-vault/v1/entries -X POST -d @- -o json | jq -er '.id')
fi
schema=builtin:dt-javascript-runtime.allowed-outbound-connections
setting=$(dt get settings --schema "$schema" -o json | jq -ec --arg schema "$schema" '[..|objects|select(.schemaId?==$schema and .objectId?)][0] // error("Missing outbound settings object")')
if ! jq -e --arg host "$host_name" '.value.allowedOutboundConnections.hostList | index($host)' <<< "$setting" >/dev/null; then
  jq --arg host "$host_name" '{objectId,schemaId,scope,value:(.value | .allowedOutboundConnections.hostList += [$host])}' \
    <<< "$setting" > "$state/outbound.json"
  dt apply -f "$state/outbound.json"
fi
detector=$(dt get settings --schema "$settings_schema" -o json |
  jq -c --arg title "$alert_title" '[..|objects|select(.value.title?==$title and .objectId?)][0] // empty')
if [[ -z "$detector" ]] ||
   ! jq -e '.value.enabled and any(.value.eventTemplate.properties[]; .key=="event.type" and .value=="ERROR_EVENT")' <<< "$detector" >/dev/null; then
  if [[ -n "$detector" ]]; then
    DT_HOST_ID=${DT_HOST_ID:-$(jq -r '.value.analyzer.input[]|select(.key=="query")|.value' <<< "$detector" | grep -m1 -oE 'HOST-[A-Fa-f0-9]{16}')}
    DT_ACTOR_ID=${DT_ACTOR_ID:-$(jq -r '.value.executionSettings.actor // empty' <<< "$detector")}
  fi
  : "${DT_HOST_ID:?Set DT_HOST_ID to the monitored host entity ID to create this detector}"
  : "${DT_ACTOR_ID:?Set DT_ACTOR_ID to the workflow actor UUID to create this detector}"
  render_detector
  if [[ -n "$detector" ]]; then
    jq -e --arg host "$DT_HOST_ID" 'any(.value.analyzer.input[]; .key=="query" and (.value|contains($host)))' <<< "$detector" >/dev/null
    jq --arg id "$(jq -r .objectId <<< "$detector")" '. + {objectId:$id}' "$state/detector.json" > "$state/update-detector.json"
    dt apply -f "$state/update-detector.json"
  else dt apply -f "$state/detector.json"; fi
elif [[ -n "${DT_HOST_ID:-}" ]]; then
  jq -e --arg host "$DT_HOST_ID" 'any(.value.analyzer.input[]; .key=="query" and (.value|contains($host)))' <<< "$detector" >/dev/null ||
    { echo 'Existing detector is assigned to another host.' >&2; exit 1; }
fi
host_id=${DT_HOST_ID:-$(jq -r '.value.analyzer.input[] | select(.key=="query") | .value' <<< "$detector" | grep -m1 -oE 'HOST-[A-Fa-f0-9]{16}' || true)}
: "${host_id:?Set DT_HOST_ID to the monitored parcel host}"
python3 workflow/build-issue-board.py --host "$host_id" --endpoint "$board/webhooks/dynatrace" --vault-entry "$vault" --out "$state/workflow.json"
workflow_id=$(dt get workflows -o json | jq -r --arg title "$workflow_title" '[.[]|select(.title==$title)|.id][0] // empty')
if [[ -n "$workflow_id" ]]; then
  jq --arg id "$workflow_id" '. + {id:$id}' "$state/workflow.json" > "$state/update-workflow.json"
  dt apply -f "$state/update-workflow.json"
else
  dt create workflow -f "$state/workflow.json"
  workflow_id=$(dt get workflows -o json | jq -er --arg title "$workflow_title" '[.[]|select(.title==$title)|.id][0]')
fi
dt get workflow "$workflow_id" -o json | jq -e '.isDeployed and .trigger.eventTrigger.isActive' >/dev/null
if [[ "${RUN_SMOKE:-0}" == 1 ]]; then
  smoke_id=$(printf '%s' "$workflow_title" | sha256sum | cut -c1-12)
  dt exec workflow "$workflow_id" --input "{\"problem_id\":\"SETUP-SMOKE-$smoke_id\"}" --timeout 75s --show-results
  curl -fsS "$board/api/issues" | jq -e --arg id "SETUP-SMOKE-$smoke_id" 'any(.issues[]; .externalId==$id)' >/dev/null
fi
printf 'Workflow %s is active. Board: %s/\n' "$workflow_id" "$board"
export TRAFFIC_RECOVERY_SECONDS=${TRAFFIC_RECOVERY_SECONDS:-420}
pushd "$HOME" >/dev/null
parcel_stack=${PARCEL_STACK_DIR:-$HOME/dynatrace-log-project}
[[ -d "$parcel_stack" ]] || git clone https://github.com/vinodh1988/dynatrace-log-project.git "$parcel_stack"
cd "$parcel_stack"
install -d .lab-runtime
{ printf 'version: "2.4"\n'; sed '/^name:/d' docker-compose.yml; } > .lab-runtime/compose.yml
ensure_service dynatrace-log-project continuous-traffic --project-directory "$PWD" -f "$PWD/.lab-runtime/compose.yml"
docker ps --filter label=com.docker.compose.project=dynatrace-log-project --format '{{.Names}} {{.Status}}'
popd >/dev/null
