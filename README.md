# Stockroom | Multi-store inventory management

A staff member records a sale at Downtown. A manager watching from another browser sees the balance change, can see whether stock has fallen below its threshold, and can trace the change to the employee and transaction. Stockroom provides this shared view while keeping each employee's access within their assigned stores.

**[Open the deployed application](https://ece1779-stockroom-demo.duckdns.org)** · [Run locally](#development-guide) · [Try the two-browser workflow](#user-guide) · [Video demo](#video-demo)

## Team information

| Name | U of T student number | Preferred email |
|---|---|---|
| Anojan Sabaratnam | 1004403246 | a.sabaratnam@mail.utoronto.ca |
| Harry Guan | 1006971911 | haoran.guan@mail.utoronto.ca |
| Mingyu Xie | 1013943360 | mason.xie@mail.utoronto.ca |
| Yuan Zhang | 1013515322 | zackyuan.zhang@mail.utoronto.ca |

## Motivation and objectives

A retailer that tracks each store in a separate spreadsheet may discover a shortage only after a customer asks for an item. When two employees edit the same balance, it is also hard to reconstruct which sale, delivery or correction produced the final count. We chose a two-store inventory system because its correctness can be checked against concrete outcomes: an item cannot be sold twice, a transfer must affect both stores together, and a manager should be able to explain every change in stock.

Our objectives were to maintain an auditable balance for each product and location, notify authorized users when that balance changes, and preserve the records when application or database containers are replaced. The store manager needs to know when a product runs low. The system operator needs to know when the host itself is under pressure. We implemented a separate alert for each audience.

## Technical stack and architecture

| Component | What it does in Stockroom | Where to inspect it |
|---|---|---|
| Browser and Caddy 2 | The browser uses HTTP for reads and writes and a WebSocket for change notifications. Caddy provides one entry point. Local Compose uses round-robin routing across two API containers. In the cloud, Caddy terminates HTTPS and forwards requests to the Swarm API service. | [Web client](public/app.js), [local gateway](deploy/Caddyfile.local), [cloud gateway](deploy/Caddyfile.swarm) |
| Node.js, Express and WebSockets | The API authenticates requests, checks role and store access, records stock operations and delivers events to signed-in clients. Both API replicas use the same PostgreSQL session store. | [HTTP server](src/server.js), [access checks](src/access.js), [live updates](src/realtime.js) |
| PostgreSQL 16 | Stores users, sessions, per-store inventory, transactions, movements and alerts. Row locks protect stock during concurrent writes. PostgreSQL notifications reach listeners on both API replicas after the transaction commits. | [Schema](db/001.sql), [stock operations](src/stock.js) |
| Docker, Compose and Swarm | Compose runs Caddy, two copies of the API image and PostgreSQL locally. The cloud stack declares two API tasks, one gateway and one database task. The database task is constrained to the node with the mounted DigitalOcean Volume. | [Dockerfile](Dockerfile), [Compose](compose.yaml), [Swarm stack](stack.yaml), [deployment script](scripts/swarm.sh) |
| DigitalOcean Monitoring | A Droplet agent supplies host metrics. The alert setup script defines an email alert for memory usage above 80% for five minutes. | [Agent setup](scripts/monitor.sh), [alert configuration](scripts/cloud-alert.sh) |

### What happens when a sale is recorded

1. The browser submits the product, store, quantity and a request ID. The receiving API replica loads the signed-in user and checks access to the store.
2. PostgreSQL locks the relevant inventory row. Within one transaction, the API updates the balance, records the movement and employee, updates the low-stock alert and queues a change notification. An identical retry by the same user returns the original transaction ID.
3. When PostgreSQL commits, listeners on both API replicas receive the notification. Each replica checks its connected users' current sessions and store assignments before sending a WebSocket event. The manager's browser then fetches the current balance through the API.

This is how the two advanced features work together. **Real-time updates** reach a manager connected to a different replica. **Authentication and authorization** apply both when a user requests inventory and when the server decides who may receive a live update. Passwords are stored as salted scrypt hashes. In the cloud, the database password, session-signing secret and demo-account bootstrap passwords are provided through Docker Swarm secrets.

## User guide

### Hosted demo accounts

Sign in to the [live Stockroom site](https://ece1779-stockroom-demo.duckdns.org) with one of the accounts below.

| Username | Password | Store access | What to try |
|---|---|---|---|
| `staff` | `JBGFWJopotb44cApYYVAS94w` | Downtown | Record a sale, receipt or write-off. Look up the transaction number in **Transaction history**. |
| `manager` | `ROBayPtWzFAxQriqNSwN8GuA` | Downtown and North | Watch a Downtown sale appear without refreshing, change a store's low-stock threshold, or transfer units between stores. |
| `north` | `TS7EVW2yJACBIrYdocjxbxIE` | North only | Open **Inventory** and **Transaction history**. Check that the North records are visible and the Downtown sale is outside this user's scope. |
| `owner` | `cjQqlPTYwV6wBKQhvbyMgbBR` | All stores | Open **Management** to add a catalog item or assign a store to a user. |

For local testing, the same four usernames have passwords generated by `scripts/setup.sh`. Read them from `.local/accounts.json` in your checkout after following the [development guide](#development-guide).

### Follow one sale through both browsers

Use a regular window and a private window, or two browser profiles, so each user has a separate session. The numbers below apply to a freshly initialized local database. On the shared deployment, note the starting balance and threshold first.

| Step | Action | What to look for |
|---|---|---|
| 1 | Sign in as `manager` and search **Inventory** for `CAB-001` (USB-C Cable). | Downtown starts at **12** units with a threshold of **10**. North starts at **8** with a threshold of **5**. |
| 2 | In the second window, sign in as `staff`. Under **Record movement**, choose the Downtown cable, select **SALE**, enter **3** units and a reason, and submit once. | The staff window shows a transaction number. Keep it for the history and persistence checks. |
| 3 | Watch the manager's inventory without refreshing. Open **Stock alerts**, then **Transaction history**. | Downtown changes to **9**, North remains at **8**, and one Downtown alert opens. The sale's transaction number identifies the employee and the **12 → 9** movement. |
| 4 | As `staff`, record a **RECEIVE** of **1** unit. In the manager window, select **Recovered** under **Stock alerts**. | The balance reaches the threshold of **10** and the alert closes. |

### Check access and manage stock

- **Role permissions.** In separate `owner` and `staff` sessions, open `/api/users` on the same application origin. The owner receives the user list (HTTP 200). Staff receives `ROLE_FORBIDDEN` (HTTP 403). This check exercises the backend directly.
- **Store permissions.** Sign in as `north` and inspect inventory and transaction history. The Downtown sale is outside this user's scope. As `owner`, use **Management → Store access** to edit assignments. An open client receives a resync signal when access changes.
- **Transfers and adjustments.** As `manager`, select **TRANSFER** under **Record movement**, choose a destination and enter the units. Both stores need active records for the product. Use the transaction number to find the debit and credit. For **ADJUST**, select a direction and give a reason.
- **Catalog and thresholds.** As `owner`, add a SKU in **Management → Product catalog**, then add it to a location in **Store inventory** before recording a receipt. A manager or owner can change that store's threshold. Clear outstanding stock before archiving the product.

## Development guide

### Local setup and database initialization

Use Bash on Linux, macOS or WSL2 with Git, Python 3, curl, a running Docker Engine and Docker Compose v2. On Windows, start Docker Desktop and enable WSL integration for the distribution where you run these commands.

```bash
git clone https://github.com/Mount193/ece1779-stockroom.git
cd ece1779-stockroom
bash scripts/setup.sh
docker compose config --quiet
docker compose up -d --build
docker compose ps
```

Run `setup.sh` once per fresh checkout. It creates `.env` and four random account passwords in `.local/accounts.json`. These files stay on your machine. Local execution and testing require no team-supplied credentials. If port 8080 is occupied, use `bash scripts/setup.sh --port 8090` for the initial setup and substitute that port in the local URLs below.

Once `db`, `api-a`, `api-b` and `gateway` are up, check readiness and read the local passwords privately:

```bash
curl -fsS http://localhost:8080/health/ready
cat .local/accounts.json
```

Open [localhost:8080](http://localhost:8080) and sign in. Readiness returns `ok: true` and an API instance ID after the API can query PostgreSQL and its notification listener is ready. If startup takes longer, check `docker compose ps` and `docker compose logs --tail=60 db api-a api-b gateway`.

On first startup an API process applies [the SQL migration](db/001.sql), creates the demo accounts and stores, and records the opening inventory. A PostgreSQL advisory lock serializes initialization across replicas. A migration record and a seed flag prevent repeated opening balances. Compose keeps the database in the named `pgdata` volume. Use `docker compose down` to stop the app while retaining the volume and `docker compose up -d` to resume.

### Run the integration suite

```bash
bash scripts/test.sh
```

This starts an isolated Compose project with a temporary PostgreSQL database and two API processes. It cleans up after the run and can run alongside the demo.

**Verification on December 5, 2026.** We ran the repository's unchanged `npm test` suite at commit `d193454` using Node.js 24.22.3, PostgreSQL 16.16 and two local API processes. All **13 scenarios passed**. The Node test runner counted **14 tests including the parent test, 0 failures and 0 skipped**. This run exercised the application and database directly. The command above reproduces the suite using Docker, and the separate database-container replacement check is described below.

The [test cases](test/integration.test.js) cover the following behaviors.

| Cases | What a passing result establishes |
|---|---|
| 01–03 | One login works across replicas. A sale updates the correct location and records its actor and before/after balances. |
| 04–07 | With five units left, two concurrent orders for four produce one sale and a final balance of one. An identical retry deducts once. Transfers commit both sides or roll both back. Alerts close at the threshold and reopen after a later drop. |
| 08–09 | Role, location and origin checks apply on the server. Authorized users can manage products, thresholds and adjustments. |
| 10–12 | A write on replica A reaches a manager connected to B. The browser can recover current data after reconnecting, and changes to permissions or sessions affect an open connection. |
| 13 | Replacing an API process preserves the session and transaction and leaves opening balances intact. |

### Run the operations script tests

These tests use fake `docker`, `curl` and `doctl` commands, so they do not need a running Swarm stack or a DigitalOcean account:

```bash
bash tests/verify-swarm.test.sh
bash tests/cloud-alert.test.sh
```

The first covers the Swarm health-check pass and failure paths: replica counts, readiness, non-manager execution and a missing service. The second covers alert input validation: Droplet IDs, email, threshold, window and the arguments passed to `doctl`.

### Verify database persistence locally

Use the local Compose installation for this check. You will record one stock movement, replace the PostgreSQL container and look up the same movement again. Keep the inventory for that item unchanged during the check so you can compare its current balance as well as its transaction history.

**1. Record a transaction you can recognize.** In the local app, sign in as `staff`, select Downtown's `CAB-001`, choose **RECEIVE**, and record **2** units with the reason `Persistence check`. Write down the transaction number shown in the app.

**2. Capture the original container, volume and data.** From the repository root, run these commands. Save the container ID and the name of the volume mounted at `/var/lib/postgresql/data`.

```bash
docker compose ps -q db
docker inspect --format '{{range .Mounts}}{{println .Name .Destination}}{{end}}' "$(docker compose ps -q db)"
```

In the command below, replace the example ID `17` with the transaction number from step 1. Save the output. You should see one Downtown row for `CAB-001` with a delta of `2`. The before and after quantities depend on your starting stock.

```bash
docker compose exec -T db psql -U inventory -d inventory -c '
  SELECT m.transaction_id, p.sku, l.name AS store, m.delta,
         m.qty_before, m.qty_after, i.quantity AS current_stock
  FROM stock_movements AS m
  JOIN products AS p ON p.id = m.product_id
  JOIN locations AS l ON l.id = m.location_id
  JOIN inventory AS i ON i.product_id = m.product_id AND i.location_id = m.location_id
  WHERE m.transaction_id = 17
  ORDER BY l.name'
```

**3. Recreate the database container.** The first command replaces only the local `db` container and reattaches the existing Compose volume. Run the readiness command until PostgreSQL reports `accepting connections`.

```bash
docker compose up -d --no-deps --force-recreate db
docker compose exec -T db pg_isready -U inventory -d inventory
```

**4. Compare the results.** Repeat the two Docker inspection commands and the SQL query from step 2, using the **same transaction number**. The check passes when the container ID changes, the volume name stays the same, and the query returns the same transaction, SKU, store, delta and balances. This shows that the new PostgreSQL container read the inventory and transaction history written by the old one.

## Deployment information

**Live application:** [Stockroom on DigitalOcean](https://ece1779-stockroom-demo.duckdns.org). **Readiness:** [public health endpoint](https://ece1779-stockroom-demo.duckdns.org/health/ready). On December 5, 2026, this endpoint returned HTTP 200 with `ok: true`.

### Inspect or reproduce the Swarm deployment

On the deployed Swarm manager, the following read-only commands show the running services and the nodes hosting the API tasks:

```bash
docker stack services inventory
docker service ps inventory_api --filter desired-state=running
docker service ps inventory_db --filter desired-state=running
```

The target replica counts are **2 API, 1 PostgreSQL and 1 Caddy**. Compare those targets with the running counts. Swarm routes traffic addressed to the API service to its tasks. Repeated readiness requests can reveal different instance IDs. Task placement can be checked in the `NODE` column.

For a one-command read-only check, run `bash scripts/verify-swarm.sh`. It checks the manager state, expected replica counts, readiness and distinct API instances, then prints the current API tasks. The [operations verification record](docs/operations-verification.md) documents the observed results, the rolling replacement test and the container-failure test.

To reproduce the cloud deployment on your own infrastructure:

1. Set up an Ubuntu DigitalOcean Droplet with Docker. Attach and mount a DigitalOcean Volume in the same region. Point a domain at the public IP and permit inbound HTTP/HTTPS. On a new manager, initialize Swarm with `docker swarm init --advertise-addr <manager-private-IP>`.
2. Build and push an image tag that this manager can pull. From the project root, for example, run `docker buildx build --platform linux/amd64 -t ghcr.io/<account>/stockroom:v1 --push .` with your registry account. Clone the repo onto the manager and run the local credential setup there once.
3. On that manager, substitute your own image, domain and actual mount point below. The script checks the mount, prepares its `pgdata` directory, labels the database node, creates missing Swarm secrets, and deploys the stack.

```bash
export API_IMAGE=ghcr.io/your-account/stockroom:v1
export DOMAIN=stock.example.com
export VOLUME_MOUNT=/mnt/your-volume
mountpoint "$VOLUME_MOUNT"
bash scripts/swarm.sh cloud
docker stack services inventory
curl -fsS "https://$DOMAIN/health/ready"
```

For a local Swarm rehearsal, use an initialized local manager, run `bash scripts/swarm.sh local` and open [localhost:8081](http://localhost:8081). The local Swarm stack uses a separate database volume from the Compose workflow.

### Monitor host resources

On each Droplet, `bash scripts/monitor.sh` installs the DigitalOcean monitoring agent if needed and checks its service status. Use `bash scripts/monitor.sh --check` for a read-only agent check. In DigitalOcean, open the Droplet's **Insights** to inspect CPU, memory and disk trends. To create the team's memory-alert policy on your own resources, authenticate `doctl`, set `DROPLET_IDS` and `ALERT_EMAIL`, and run `bash scripts/cloud-alert.sh` once. Run `bash scripts/cloud-alert.sh --help` for the inputs; the script validates the Droplet IDs, email, threshold and window before calling `doctl`. Verify the active threshold, window and target Droplet under **Monitoring -> Resource Alerts**. The inventory application's low-stock alerts measure units at a store and appear in its **Stock alerts** view.

## AI Assistance & Verification (Summary)

We used AI to brainstorm and help implement live inventory updates and role- and store-based access control. One design question was who should receive a stock change. Our API checks each subscriber's session and store access before sending a WebSocket event. The browser then fetches the current balance. We tested delivery between API replicas and checked that changes to a user's permissions affect an open connection. [Integration tests](test/integration.test.js)

AI helped us trace a missed live update on DigitalOcean. Staff could record a receipt, and refreshing the manager’s page showed the correct balance. The AI-suggested check of the **Live** badge established only that the WebSocket had opened. The manager received the initial `ready` message and then nothing when stock changed.

We traced the failure to the old API replicas’ PostgreSQL listeners. A temporary listener inside an API container received `inventory.changed` for transaction **#14**, confirming that PostgreSQL published the event. In `pg_stat_activity`, neither old replica had its expected `inventory-listener-*` session to relay the event to browsers. We replaced the API tasks with `docker service update --force inventory_api` and verified that each new replica had its own `LISTEN inventory_events` session. In the recorded retest, staff entered receipt **#16** and the manager’s Downtown balance rose from **12 to 14** without a refresh. [AI interaction record](ai-session.md)

## Individual contributions

The project proposal divided responsibility for four parts of Stockroom. The table follows that division of work and links each area to its implementation.

| Team member | Responsibilities | Relevant files |
|---|---|---|
| Anojan Sabaratnam | Database schema and transaction history, concurrency control for stock changes, and low-stock detection. | [Database schema](db/001.sql) · [Stock movements and alert rules](src/stock.js) |
| Harry Guan | Docker containers and the deployment environment, DigitalOcean deployment, Docker Swarm orchestration, and monitoring. | [Local Compose configuration](compose.yaml) · [Swarm stack](stack.yaml) · [Swarm health check](scripts/verify-swarm.sh) · [Operations script tests](tests/) · [Monitoring setup](scripts/monitor.sh) · [Verification record](docs/operations-verification.md) |
| Mingyu Xie | Backend REST APIs for inventory operations, user authentication, and role- and store-based access control. | [Inventory routes](src/routes.js) · [Login and sessions](src/server.js) · [Authorization](src/access.js) |
| Yuan Zhang | Browser interface for inventory workflows, WebSocket integration, and delivery of real-time notifications to users. | [Browser interface](public/app.js) · [WebSocket event delivery](src/realtime.js) |

All four members shared responsibility for planning the interfaces between components, integrating and testing the system, preparing documentation, and delivering the final presentation. The [Git history](https://github.com/Mount193/ece1779-stockroom/commits/main/) provides additional context for individual changes.

## Lessons learned and concluding remarks

The same sale gave us three different things to verify. Its transaction ID lets us follow the stock change into history. Watching a second authorized browser tests event delivery. Retrieving the same transaction after replacing the database container tests persistence. Each observation answers a different question about the system.

Keeping sessions and inventory in PostgreSQL lets either API replica serve a signed-in user and gives us a single place to enforce transaction rules. It also leaves the database and its storage node as a shared dependency. A second API replica can take over application traffic, but losing the database host still interrupts inventory operations. A follow-up evaluation would measure database restore time and check how quickly clients recover after a host outage.

## Video Demo

[Watch the Stockroom demo (4 min 59 sec)](./video_demo.mp4)

| Start | What to watch |
|---|---|
| 0:00 | Open the deployed site as a manager and a staff member. The Swarm service list shows two running API replicas, one PostgreSQL task and one Caddy gateway. |
| 0:47 | Staff receives two units of `CAB-001` at Downtown. The manager's open inventory updates from **12 to 14** without a refresh. The receipt is transaction **#16**. |
| 1:36 | Both users open `/api/products`. The manager receives the catalog and staff receives `ROLE_FORBIDDEN`, showing that the API enforces the role check. |
| 2:08 | Trace PostgreSQL's data directory to the attached DigitalOcean Volume and query transaction #16. Swarm then replaces the database task. The new container has a different ID, mounts the same volume and returns the same transaction and balance. The readiness check succeeds and the manager can still see the receipt in transaction history. |
| 4:38 | Inspect the Droplet's load and memory graphs and discuss the brief interruption when the single database instance restarts. |
