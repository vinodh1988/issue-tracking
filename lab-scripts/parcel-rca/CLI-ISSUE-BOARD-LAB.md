# Parcel carrier outage to Issue Tracking

## What the lab demonstrates

Parcel traffic emits carrier circuit-open telemetry. A Dynatrace detector queries those logs and opens a service-level Davis error problem. A private workflow triggers on problem open, reads a Basic credential from Credential Vault, and sends a public-safe issue to the HTTPS board. The problem ID is the external ID, so retries preserve the original issue and its 15-minute stage clock.

## 1. Prepare your host and tenant

Use Bash on an Ubuntu VM with Docker, Git, Python 3, curl, jq, and dtctl 0.49.0. Install and configure OneAgent and the parcel telemetry prerequisites in the parcel project's INSTRUCTOR.md. Set your own tenant, VM IP, host entity ID, HTTPS hostname, and credential/workflow IDs. The hosted VM is softwares in store35, ap-south-1.

From Windows PowerShell, use your AWS CLI profile and an SSH key registered for your EC2 instance. For temporary EC2 Instance Connect, use the VM's real availability zone and Linux user.

    aws ec2-instance-connect send-ssh-public-key --profile YOUR_PROFILE --region YOUR_REGION --availability-zone YOUR_AZ --instance-id YOUR_INSTANCE --instance-os-user ubuntu --ssh-public-key file://YOUR_PUBLIC_KEY
    ssh -i YOUR_PRIVATE_KEY -o StrictHostKeyChecking=yes ubuntu@YOUR_VM_IP

For a fresh dtctl setup, use the Dynatrace CLI installation guide linked below. On the classroom VM dtctl is at ~/dynatrace/dtctl and is on the interactive Bash PATH. A platform token needs workflow read/write/run, Settings read/write for the two schemas used here, and Credential Vault entries read/write. The workflow actor also needs access to read its Vault entry, execute the JavaScript action, and query Davis problems and the parcel logs in Grail. Use your existing authorized token reference, then run the commands in Bash.

    export DTCTL_ENVIRONMENT='https://YOUR-ENV.apps.dynatrace.com'
    dtctl config set-context parcel-workflow --environment "$DTCTL_ENVIRONMENT" --token-ref YOUR_EXISTING_TOKEN_REF --safety-level readwrite-all
    dtctl --context parcel-workflow doctor
    dt() { dtctl --context parcel-workflow "$@"; }

For a session-only platform token, prompt with Bash read -rsp, export DTCTL_TOKEN, run doctor, then unset the variable when finished. Use the same actor for the owner-only Vault entry and workflow.

## 2. Start the applications

Clone https://github.com/vinodh1988/issue-tracking and follow its README deployment section. Configure trusted HTTPS, the shared reverse-proxy network, and PUBLIC_BASE_URL on your host. Generate the webhook secret once with openssl rand -hex 32 and keep it in the restricted .env file. Compose 1.29.2 syntax is documented in the repository. Verify the board from outside the VM.

    board='https://YOUR-ISSUE-BOARD-HOST'
    curl -fsS "$board/api/issues" | jq '.webhookUrl'
    curl -sS -o /dev/null -w '%{http_code}\n' -X POST "$board/webhooks/dynatrace"

Expect the board webhook URL and an unauthenticated HTTP 401. Start the parcel lab app and workload using the original parcel kit's Compose files. In this deployment the existing containers were available, so we used:

    docker start parcel-issue-tracker-tracker-1
    curl -fsS http://127.0.0.1:8092/health
    docker ps --format '{{.Names}} {{.Status}}'

The expected health response is {"status":"ok"}. For a fresh deployment use INSTRUCTOR.md for the tracker and telemetry overrides, and run the hosted continuous-traffic service or its controlled classroom traffic round. Wait for the health check to succeed before testing.

## 3. Verify or create the carrier-outage detector

    dt get settings --schema builtin:davis.anomaly-detectors -o json | jq '..|objects|select(.title? == "Parcel tracking: Carrier outage")|{title,enabled}'
    dt apply --help

In the hosted tenant the detector was already enabled. For a new tenant use the Dynatrace Automate alerts with API example linked below to create a settings object via CLI. Use schema builtin:davis.anomaly-detectors at environment scope. Substitute your host entity ID for __HOST__ in workflow/outage-detector.dql. Run that DQL with dtctl query first and verify that the one-minute matches series rises above zero during the outage phase. Configure a static threshold above zero, one violating sample across three minutes, two healthy samples to resolve, and a one-minute query offset to match the exported hosted detector. Set the event name exactly to Parcel tracking: Carrier outage, event type ERROR_EVENT, and enable problem creation. Resolve the tracking-api SERVICE ID in Smartscape and set it as dt.smartscape_source.id. Render the included detector template and apply it only if the detector is absent. The actor ID is the UUID returned by dt auth whoami; use the host entity ID observed in your logs.

    bash workflow/build-issue-board-detector.sh HOST-YOUR_ID YOUR_ACTOR_UUID SERVICE-YOUR_TRACKING_API_ID > workflow/detector.generated.json
    dt apply -f workflow/detector.generated.json --dry-run
    dt apply -f workflow/detector.generated.json

Repeat the read command to verify the enabled object. Reuse an existing matching detector to avoid producing duplicate problems.

## 4. Create the Basic auth credential by CLI

Set app_env to the absolute path of the issue board server's restricted .env file on the same VM. The password flows into jq and dtctl via stdin. The only stdout is the returned credential ID. If the named entry already exists, reuse its ID.

    app_env="$HOME/dynatrace/cli-project/issue-tracking/.env"
    dt describe api 'Credential vault' --operation 'POST /entries'
    dt exec api /platform/credential-vault/v1/entries -o json |
      jq -r '..|objects|select(.name?=="Parcel Issue Board webhook")|.id // empty'

    vault=$(sed -n 's/^WEBHOOK_SECRET=//p' "$app_env" |
      jq -Rn 'input as $password | {name:"Parcel Issue Board webhook",type:"USERNAME_PASSWORD",scopes:["APP_ENGINE"],ownerAccessOnly:true,allowContextlessRequests:true,user:"dynatrace",password:$password}' |
      dt exec api /platform/credential-vault/v1/entries -X POST -d @- -o json |
      jq -er '.id')
    printf '%s\n' "$vault"

The API creates with the field user and the JavaScript SDK reads username. The first incorrect create attempt returned HTTP 400 with "'user' must be defined." The owner-only entry is usable by the workflow actor that owns it.

## 5. Extend the outbound allowlist

Run from the parcel project directory. Use only the HTTPS hostname, without a scheme or path. Read the current singleton settings object; append the hostname while preserving enforcement and existing entries.

    host='YOUR-ISSUE-BOARD-HOST'
    schema=builtin:dt-javascript-runtime.allowed-outbound-connections
    setting=$(dt get settings --schema "$schema" -o json |
      jq -ec '[..|objects|select(.schemaId?=="builtin:dt-javascript-runtime.allowed-outbound-connections" and .objectId?)][0]')
    jq --arg host "$host" '{objectId,schemaId,scope,value:(.value | .allowedOutboundConnections.hostList |= ((. + [$host]) | unique))}' \
      <<< "$setting" > workflow/outbound.generated.json
    dt apply -f workflow/outbound.generated.json
    dt get settings --schema "$schema" -o json | jq '..|objects|.hostList? // empty'

Expect the new hostname alongside the earlier entries.

## 6. Create the workflow and verify the delivery

Copy the classroom workflow assets into the parcel project's workflow directory and set host_id to the HOST ID used by the detector. Render the private definition, create it once, then use its returned ID. Existing workflows should be updated with dt apply and an id on the rendered document.

    python3 workflow/build-issue-board.py --endpoint "$board/webhooks/dynatrace" \
      --vault-entry "$vault" --host "$host_id" --out workflow/issue-board.generated.json
    dt create workflow -f workflow/issue-board.generated.json
    id='YOUR_RETURNED_WORKFLOW_ID'
    dt get workflow "$id" -o json | jq '{title,trigger}'
    dt exec workflow "$id" --input '{"problem_id":"PARCEL-CLASSROOM-SMOKE"}' --timeout 75s --show-results
    dt exec workflow "$id" --input '{"problem_id":"PARCEL-CLASSROOM-SMOKE"}' --timeout 75s --show-results
    curl -fsS "$board/api/issues" | jq '.issues[] | select(.externalId=="PARCEL-CLASSROOM-SMOKE")'

Expect SUCCESS, created true on the first successful run, false on replay, and one board issue. To verify automation independently, run a controlled carrier outage using INSTRUCTOR.md and let any older problem close first. Then find the new problem in Grail and use the problem ID to locate the corresponding board issue.

    dt query 'fetch dt.davis.problems, from:-2h | filter event.name == "Parcel tracking: Carrier outage" | fields event.id, display_id, event.status, event.start'
    dt get workflow-executions --help
    dt get workflow-executions --workflow "$id"

An API-launched smoke run proves delivery but does not exercise the problem trigger. A real correlated problem and its associated workflow execution verify that part. Use an isolated classroom tenant or workload.

## Hosted execution record

- Existing tracker restarted and health returned HTTP 200.
- Existing carrier-outage detector was enabled, so no duplicate was created.
- Workflow ae365fad-75b0-4ca2-b2c1-bf357d780ff1 was created by dtctl.
- The initial workflow smoke run exposed the SDK field mismatch. We rebuilt the JSON and updated the same workflow with dtctl apply, using username on the read response.
- The corrected workflow created PARCEL-CLASSROOM-SMOKE. A second run returned created:false. The board API showed one issue with that ID.

- The running parcel simulation produced four HTTP 503 responses in its outage phase. The matching logs reached Grail and Dynatrace opened P-26121041. Automatic workflow execution ddbfbaad-b2d6-4a9e-84cd-e726678ede0a showed trigger Event and state SUCCESS. The public board API returned one Open issue for P-26121041.
- The class kit's clean-tenant detector JSON was rendered and checked against the hosted schema shape. The enabled hosted detector was reused, so a second live detector was unnecessary.

## References

- https://docs.dynatrace.com/docs/platform/dtctl
- https://docs.dynatrace.com/docs/dynatrace-intelligence/anomaly-detection/set-up-anomaly-detectors-via-api
- https://docs.dynatrace.com/latest/operate/trigger/event-trigger
- https://developer.dynatrace.com/develop/sdks/client-credential-vault/v1/
- https://github.com/vinodh1988/issue-tracking



## 7. Verify root cause and supporting evidence

Run the current setup.sh to update the existing detector and workflow. It
resolves tracking-api in Smartscape. Set DT_SERVICE_ID to your tracking-api
SERVICE ID if more than one matches. For the manual path, the workflow
accepts ERROR and legacy CUSTOM_ALERT opening events. The detector generates
ERROR_EVENT on tracking-api while keeping the monitored host as the filter
for the outage logs.

After the next outage, query the Davis problem and check the matching board
issue. The workflow looks up the problem in Grail and counts distinct
carrier-adapter HTTP 503 requests with a circuit-open log near its start.
The board shows Davis root cause when Dynatrace supplies an entity, or
Correlated failure evidence when matching logs are present. The webhook
omits raw logs and request IDs. If the logs have not arrived yet, replay the
same problem ID to recheck the evidence without resetting the issue clock.

    dt query 'fetch dt.davis.problems, from:-2h | filter event.name == "Parcel tracking: Carrier outage" | fields display_id, event.category, smartscape.affected_entities, root_cause.smartscape_entity' -o json
    dt exec workflow "$id" --input '{"problem_id":"YOUR_EXISTING_PARCEL_PROBLEM_ID"}' --timeout 75s --show-results
    curl -fsS "$board/api/issues" | jq '.issues[] | select(.analysis) | {externalId,createdAt,status,analysis}'

Hosted verification on December 10, 2026: the board received service error
P-261210172 automatically with three matching failed requests. Dynatrace
returned an empty root-cause field for that problem. Replaying the earlier
problem P-261210162 attached four failed requests to its existing issue.

https://docs.dynatrace.com/latest/intelligence/causal-ai-rca-in-ot

### Parcel settings file

Copy `lab-scripts/parcel.env.example` to `.env.parcel` next to the Parcel
`setup.sh`. Edit the context, host ID and actor UUID for your tenant. Supply
`ISSUE_BOARD_ENV` if your board is outside the default directory, and
`DT_SERVICE_ID` if multiple tracking-api services match. Write plain
`KEY=value` lines with absolute paths and no quotes. Run `bash setup.sh`
from the Parcel directory. Environment variables supplied on the command
line override the file. The platform token stays in dtctl and the webhook
secret stays in the board's .env.
