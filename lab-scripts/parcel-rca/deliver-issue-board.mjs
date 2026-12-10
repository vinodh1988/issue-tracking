import { execution } from "@dynatrace-sdk/automation-utils";
import { credentialVaultEntriesClient } from "@dynatrace-sdk/client-credential-vault";

const title = "Parcel tracking: Carrier outage";
const queryApi = "/platform/storage/query/v1";
const experimentServices = ["carrier-adapter", "tracking-service", "tracking-api"];

async function readJson(response, operation) {
  if (!response.ok) throw new Error(operation + " returned HTTP " + response.status);
  return response.json();
}

async function query(statement) {
  let response = await readJson(await fetch(queryApi + "/query:execute", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ query: statement, requestTimeoutMilliseconds: 5000, pollingPromiseSeconds: 15 }),
  }), "Grail query");
  for (let attempt = 0; !response.result && response.requestToken && attempt < 6; attempt++) {
    response = await readJson(await fetch(queryApi + "/query:poll?request-timeout-milliseconds=5000&request-token="
      + encodeURIComponent(response.requestToken)), "Grail poll");
  }
  return response.result?.records ?? [];
}

async function collectAnalysis(event, externalId) {
  let problem = event;
  if (/^P-[0-9]+$/.test(externalId)) {
    try {
      const records = await query(`fetch dt.davis.problems, from:-24h
| filter display_id == "${externalId}" and event.name == "${title}"
| fields event.start, root_cause.smartscape_entity
| limit 1`);
      if (records.length) problem = { ...event, ...records[0] };
    } catch {
      // Initial problem events can still carry root-cause or timing information.
    }
  }

  const root = problem["root_cause.smartscape_entity"] ?? event["root_cause.smartscape_entity"];
  const entityType = typeof root?.type === "string" ? root.type.toUpperCase() : "";
  const entityName = experimentServices.includes(root?.name) ? root.name : undefined;
  let failedRequests;
  const started = Date.parse(problem["event.start"] ?? event["event.start"]);
  if (Number.isFinite(started)) {
    const from = new Date(started - 120000).toISOString();
    const to = new Date(started + 120000).toISOString();
    try {
      const rows = await query(`fetch logs, bucket:"default_logs", from:-24h
| filter timestamp >= toTimestamp("${from}") and timestamp <= toTimestamp("${to}")
| filter toString(dt.smartscape.host) == __HOST__
| filter container.name == "dynatrace-log-project-carrier-adapter-1"
| filter contains(content, "service=carrier-adapter") and contains(content, "event=carrier_circuit_open")
| fieldsAdd marker = indexOf(content, "{\\"lab\\":\\"parcel-tracking-lab\\"")
| filter marker >= 0
| fieldsAdd payload = substring(content, from:marker)
| parse payload, "JSON:entry"
| filter toString(entry[event]) == "carrier_circuit_open" and toLong(entry[status]) == 503
| summarize failedRequests = countDistinct(toString(entry[request_id])), by:{run=toString(entry[run_id])}
| sort failedRequests desc
| limit 1`);
      const count = Number(rows[0]?.failedRequests);
      if (Number.isInteger(count) && count > 0 && count <= 500) failedRequests = count;
    } catch {
      // Evidence is optional so a temporary query failure does not block alert delivery.
    }
  }

  if (/^[A-Z][A-Z0-9_]{0,49}$/.test(entityType)) {
    return { source: "davis", entityType, entityName, failedRequests };
  }
  return failedRequests ? { source: "parcel-telemetry", failedRequests } : { source: "parcel-simulation" };
}

export default async function () {
  const { params = {}, input } = await execution();
  const event = params.event ?? {};
  if (event["event.name"] && event["event.name"] !== title) throw new Error("Unexpected problem event");
  const externalId = event.display_id ?? event["event.id"] ?? input?.problem_id;
  if (typeof externalId !== "string" || !externalId.trim()) throw new Error("Missing problem ID");
  const analysis = await collectAnalysis(event, externalId);
  const entry = await credentialVaultEntriesClient.getCredentialVaultEntryDetails({ entryId: __VAULT_ENTRY__ });
  if (!entry.username || !entry.password) throw new Error("Webhook Basic credential unavailable");
  const response = await fetch(__ENDPOINT__, {
    method: "POST", redirect: "error",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Basic " + btoa(entry.username + ":" + entry.password),
    },
    body: JSON.stringify({ externalId, title, service: "Parcel tracking", analysis }),
  });
  const receipt = await readJson(response, "Issue board");
  return { externalId, created: receipt.created, status: receipt.issue.status, analysis: receipt.issue.analysis };
}
