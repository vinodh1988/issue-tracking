# Issue Tracking

A public, read-only issue board. An authenticated webhook creates issues.
Each issue spends 15 minutes in each of three stages, then reaches a permanent fourth-stage outcome.

| Time since creation | Stage |
| --- | --- |
| 0–15 minutes | Open |
| 15–30 minutes | Triaged |
| 30–45 minutes | In progress |
| 45 minutes and later | Solved, Unsolved, or Stalled (random) |

The board refreshes every five seconds. Issues and final outcomes are persisted to the local data directory.

## Run in Windows PowerShell

Requires Node.js 18 or later and no npm dependencies.

    cd 'D:\dynatrac\cli-project\issue-tracking'
    $env:WEBHOOK_SECRET = node -e "process.stdout.write(require('crypto').randomBytes(32).toString('hex'))"
    npm start

Open http://127.0.0.1:3000. Use the Copy URL button to get the webhook URL.

## Configure Dynatrace Workflows

1. Serve the app behind an HTTPS reverse proxy reachable from Dynatrace. Set PUBLIC_BASE_URL to the public HTTPS origin and WEBHOOK_SECRET to a stable secret from the hosting environment. Use a single process with a persistent data directory. Optional settings are HOST, PORT, DATA_DIR, and WEBHOOK_USER. The default listener is 127.0.0.1:3000.
2. Add the public hostname to Dynatrace External requests.
3. Create a Basic authentication credential in Credential Vault. The default username is dynatrace. Use WEBHOOK_SECRET as the password and grant access to the Workflows app and workflow actor.
4. Add an HTTP request action using POST https://YOUR-HOST/webhooks/dynatrace. Select the Vault credential under Authentication and set Content-Type to application/json.
5. Send this sample payload, then map the fields to your trigger. Use a stable Dynatrace problem ID as externalId and provide only public-safe field values.

```json
{"externalId":"DT-DEMO-001","title":"Checkout response time exceeded threshold","service":"Checkout"}
```

A successful first delivery returns 201 and created: true. A retry with the same ID returns 200 and created: false without resetting the timer. Missing or invalid credentials return 401. Invalid JSON or fields return 400.

[Dynatrace HTTP request action](https://docs.dynatrace.com/latest/operate/default-workflow-actions/http-request-workflow-action)

## Deploy with legacy `docker-compose`

The Compose file supports the standalone `docker-compose` command. It uses an existing external Docker network shared with an HTTPS reverse proxy and publishes no backend port to the host.

On the VM, create `.env` in the checkout with permissions restricted to your deployment user (`umask 077`). Keep this file on the VM.

```dotenv
PUBLIC_BASE_URL=https://your-public-host
PROXY_NETWORK=your-reverse-proxy-network
WEBHOOK_SECRET=your-generated-secret
```

Generate a secret with `openssl rand -hex 32`, then store the same value in the Dynatrace Credential Vault when configuring the workflow.

```sh
docker-compose config --quiet
docker-compose up -d --build
docker-compose ps
```

Configure the HTTPS reverse proxy to route the public hostname to `issue-tracking-app:3000`. With Caddy on the same Docker network, the site block is:

```caddyfile
https://your-public-host {
    reverse_proxy issue-tracking-app:3000
}
```

The named volume retains issue records across container replacements. After configuring DNS and trusted HTTPS, open the board in a browser and confirm that the copied webhook URL uses the same public hostname.

### softwares VM deployment

- Board: https://issue-tracking.13.234.109.70.sslip.io/
- Webhook: https://issue-tracking.13.234.109.70.sslip.io/webhooks/dynatrace
- Checkout: /home/ubuntu/dynatrace/cli-project/issue-tracking

The VM uses the existing docker/compose:1.29.2 image for the legacy
docker-compose command. Run this from the checkout to update the deployment:

```sh
git pull --ff-only
docker run --rm --pull=never \
  -e COMPOSE_API_VERSION=1.44 -e DOCKER_API_VERSION=1.44 \
  -v /var/run/docker.sock:/var/run/docker.sock \
  -v "$PWD:$PWD" -w "$PWD" docker/compose:1.29.2 up -d --build
```

The existing Caddy container provides HTTPS on port 443. Its route uses the
user-session-demo_default network. The VM keeps the credential in the
checkout's restricted .env file. Retain it across deployment updates.

## Root cause analysis on the board

Parcel deliveries include an optional analysis object. Submit
{"source":"davis","entityType":"SERVICE"} when Dynatrace provides the type
of a root-cause entity. Submit {"source":"parcel-simulation"} for the classroom
carrier circuit-open scenario when the delivery has no Davis root-cause entity.
The board labels the simulated cause and the confirmed entity type separately.
The public board stores no entity names, IDs, or raw problem details.

Replaying a delivery can add missing analysis or upgrade a simulation
annotation to a Davis entity type without resetting the status timer.

## One-command lab setup

Run from the Linux checkout with Docker and Compose available. On a fresh VM,
point public DNS to that VM and allow TCP 80 and 443 before running:

    PUBLIC_BASE_URL=https://your-board-host bash setup.sh

The script creates and retains its webhook secret and data volume, then
starts the board and a dedicated HTTPS proxy. For an existing reverse proxy,
use PROXY_NETWORK and configure the upstream route to issue-tracking-app:3000.
The script verifies HTTPS and the unauthenticated webhook response. Re-run it
with REBUILD_BOARD=1 to rebuild a running container after pulling code changes.

For the parcel lab, put lab-scripts/parcel-setup.sh beside the parcel
issue tracker's Dockerfile and workflow directory and run it with Bash.
The parcel source kit and the monitored-host prerequisites are documented
in the parcel CLI lab guide. The script installs the tracker, starts the
parcel traffic workload, and provisions the Dynatrace integration.

## Browse the issue register

Search by issue ID, title, or service. Refine the table by service and status.
The Created heading toggles newest or oldest first. Scroll to the bottom
or choose Show more issues to reveal the next 15 rows. The board refreshes
every five seconds, keeping your filters, table scroll position, and open
analysis sections. The Dynatrace webhook URL is below the table.

## Parcel root-cause evidence

The current Parcel detector attaches ERROR_EVENT to the tracking-api Smartscape service while its DQL remains scoped to the monitored host. Copy the four files in lab-scripts/parcel-rca into the Parcel checkout's workflow directory before using the updated parcel-setup.sh. An existing detector supplies its host and actor during migration. Set DT_SERVICE_ID explicitly when Smartscape returns more than one tracking-api service.

The workflow looks up the problem's actual Davis root-cause entity and counts distinct carrier requests that logged HTTP 503 near the problem start. The board labels log-backed evidence separately from a Davis finding. Replaying the same problem ID can enrich the issue without resetting its lifecycle. Raw log data, trace IDs and non-lab service names are excluded from the public board.

### Parcel settings file

Copy `lab-scripts/parcel.env.example` to `.env.parcel` next to the Parcel
`setup.sh`. Edit the context, host ID and actor UUID for your tenant. Supply
`ISSUE_BOARD_ENV` if your board is outside the default directory, and
`DT_SERVICE_ID` if multiple tracking-api services match. Write plain
`KEY=value` lines with absolute paths and no quotes. Run `bash setup.sh`
from the Parcel directory. Environment variables supplied on the command
line override the file. The platform token stays in dtctl and the webhook
secret stays in the board's .env.
