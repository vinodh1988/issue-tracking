#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
host="${1:?Usage: build-issue-board-detector.sh HOST-ID ACTOR-UUID}"
actor="${2:?Supply your Dynatrace actor UUID}"
service="${3:?Supply the tracking-api Smartscape SERVICE ID}"
[[ "$host" =~ ^HOST-[A-Fa-f0-9]{16}$ ]] || { echo 'Invalid HOST entity ID' >&2; exit 1; }
[[ "$actor" =~ ^[A-Fa-f0-9-]{36}$ ]] || { echo 'Invalid actor UUID' >&2; exit 1; }
[[ "$service" =~ ^SERVICE-[A-Fa-f0-9]{16}$ ]] || { echo 'Invalid SERVICE entity ID' >&2; exit 1; }
query=$(sed "s/__HOST__/$host/g" outage-detector.dql)
jq -n --arg query "$query" --arg service "$service" --arg actor "$actor" '
  def property($key; $value): {key:$key,value:$value};
  "Parcel tracking: Carrier outage" as $title |
  "The carrier adapter opened its simulated circuit. Tracking responses may return HTTP 503." as $description |
  {schemaId:"builtin:davis.anomaly-detectors",scope:"environment",value:{
    title:$title, description:$description, enabled:true, source:"Parcel tracking lab",
    analyzer:{name:"dt.statistics.ui.anomaly_detection.StaticThresholdAnomalyDetectionAnalyzer",input:[
      property("query";$query), property("threshold";"0"), property("alertCondition";"ABOVE"),
      property("alertOnMissingData";"false"), property("violatingSamples";"1"),
      property("slidingWindow";"3"), property("dealertingSamples";"2")
    ]},
    eventTemplate:{properties:[
      property("event.name";$title), property("event.description";$description),
      property("event.type";"ERROR_EVENT"), property("dt.davis.allow_merge";"false"),
      property("dt.smartscape_source.id";$service)
    ]},
    executionSettings:{actor:$actor,queryOffset:1}
  }}'
