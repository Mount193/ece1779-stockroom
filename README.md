# Stockroom | ECE1779 multi-store inventory

Stockroom lets staff record sales and deliveries, managers spot low stock, and the owner review changes across stores. To see how it works, sign in as a Downtown employee in one browser and a manager in another. When the employee records a sale, the manager sees the new balance and can trace it back to the employee and transaction number.

**Team demo:** [Open Stockroom](https://ece1779-stockroom-demo.duckdns.org). Use the credentials from the private team demo guide for the hosted site. Each local installation generates its own passwords.

[Run locally](#run-locally) · [Try the two-browser demo](#try-the-two-browser-demo) · [Run the tests](#run-the-tests) · [Find your part of the code](#team-code-guide) · [Local Swarm](#local-swarm) · [Presentation notes](PRESENTATION.md) · [Troubleshooting](#troubleshooting)

## Run locally

### 1. Prepare the environment

Use Bash in WSL2 Ubuntu, macOS Terminal, or Linux. You need a running Docker Engine with Docker Compose v2, Python 3, and curl. Docker supplies Node.js and PostgreSQL. On Windows, start Docker Desktop, enable your Ubuntu distribution under **Settings → Resources → WSL Integration**, and run the commands below in the Ubuntu terminal. If needed, check the distribution version in PowerShell with `wsl -l -v`.

Extract `ECE1779_Stockroom.zip` and open the **`inventory-lab` directory containing `compose.yaml`**. For example, if the ZIP is in your Windows Downloads folder, replace `YOUR_WINDOWS_NAME` with your actual Windows user folder:

```bash
mkdir -p ~/ece1779-labs
cd ~/ece1779-labs
unzip "/mnt/c/Users/YOUR_WINDOWS_NAME/Downloads/ECE1779_Stockroom.zip"
cd inventory-lab
```

Check the tools from that directory. Docker should report both a client and a server.

```bash
docker version
docker compose version
python3 --version
```

### 2. Start the application

On a **fresh checkout**, run the setup script once:

```bash
bash scripts/setup.sh
```

It writes your local configuration to `.env` and generates credentials in `.local/`. Keep these files for subsequent runs. If port 8080 is already in use, choose another port on first setup with `bash scripts/setup.sh --port 8090` and use that port in the examples below.

```bash
docker compose config --quiet
docker compose up -d --build
docker compose ps
curl -fsS http://localhost:8080/health/ready
```

Expect four services: `db`, `api-a`, `api-b`, and `gateway`. Once the application is ready, the health endpoint returns JSON such as `{"instance":"api-a","ok":true}`. The instance may also be `api-b`.

### 3. Sign in

Read the generated passwords on your machine, then open [the local app](http://localhost:8080) using the same hostname and port as `PUBLIC_ORIGIN` in `.env`.

```bash
cat .local/accounts.json
```

| Username | Role and starting access | What to try |
|---|---|---|
| `staff` | Staff, Downtown | Receive stock, record a sale or write off damaged units. |
| `north` | Staff, North | Check that searches, history and alerts show only North records. |
| `manager` | Manager, both stores | Adjust stock, change a store threshold or transfer units between stores. |
| `owner` | Owner, all stores | Create or archive products and assign stores to users. |

The first startup creates the four accounts, Downtown and North, and one product, `CAB-001` (USB-C Cable). To pause the app, use `docker compose down`. To resume it from the same directory, use `docker compose up -d`. The PostgreSQL named volume retains the inventory and transaction history.

## Try the two-browser demo

These numbers assume a fresh local database. On a previously used database, record the current quantities first.

| Step | Action | Expected result |
|---|---|---|
| 1 | Sign in as `manager` in a normal window. Open **Inventory** and find `CAB-001`. | Downtown has **12**, with a threshold of **10**. North has **8**, with a threshold of **5**. |
| 2 | Open a private window or second browser and sign in as `staff`. Under **Record movement**, select Downtown’s cable, choose **SALE**, enter **3** units and a reason, then submit once. | The staff window shows a transaction number. Write it down. |
| 3 | Watch the manager window without refreshing. Open **Stock alerts**, then **Transaction history**. | Downtown changes to **9**. North stays at **8**. One Downtown alert opens. The transaction number identifies a sale by `staff` with a balance change of **12 → 9**. |
| 4 | Sign in as `north` using a separate session. | North’s inventory is visible. The Downtown sale and its alert are outside this account’s scope. |
| 5 | As `staff` or `manager`, record a **RECEIVE** of **1** at Downtown. | The balance reaches **10**. The alert moves to **Recovered**. Receive **2** more if you want to restore the initial quantity of **12**. |

Two regular tabs share a session cookie. Separate browser profiles let two different users stay signed in. The **Live** label identifies the API replica holding each WebSocket connection. Automated test 10 connects directly to two different replicas to verify cross-replica delivery.

For a catalog test, sign in as `owner`, add a SKU under **Management → Product catalog**, and add it to a store under **Store inventory** before recording its first receipt. A transfer requires active stock records at both stores. A product with a nonzero balance must be cleared before it can be archived.

## Run the tests

### Integration suite

From `inventory-lab/`, run:

```bash
bash scripts/test.sh
```

The script starts a separate Compose project with a temporary PostgreSQL database. The test runner starts two API processes, creates its own accounts and fixtures, and cleans up when it finishes. You can run it while the regular demo is open. A passing run reports **13 scenarios**, **14 tests** including the parent test, and **0 failures**.

| Cases in `test/integration.test.js` | What a passing result demonstrates |
|---|---|
| 01–03 | A login on replica A works on B. A sale updates the correct store and records the user and balances. |
| 04–05 | With 5 units available, two concurrent sales of 4 produce one success and a final balance of 1. Retrying one sale with the same request ID deducts stock once. |
| 06–07 | A transfer updates both stores or rolls back both changes. An alert closes at the threshold and reopens on a later drop. |
| 08–09 | Role, store and request-origin checks work. Catalog edits, thresholds, adjustments, write-offs, archiving and reactivation work through the API. |
| 10–12 | A write on A reaches a manager connected to B. Reconnection recovers current data. Removing a store assignment or logging out changes access for an open connection. |
| 13 | Replacing an API process preserves the session and recorded transactions. Startup does not repeat the initial stock entries. |

### Persistence on your local Compose deployment

First record at least one manual movement using the browser. Wait until nobody else is changing the stock, then run:

```bash
bash scripts/persistence.sh
```

The script saves the latest manual transaction and current balance, replaces the `db` container while retaining its volume, and compares the records. **Pass condition:** the container ID changes, the transaction and balance match, and the script prints `PASS`. You can inspect the movement rows directly:

```bash
docker compose exec -T db psql -U inventory -d inventory -c \
  "SELECT transaction_id, location_id, delta, qty_before, qty_after FROM stock_movements ORDER BY transaction_id DESC, location_id LIMIT 8"
```

## Team code guide

The responsibilities below follow the project proposal. Use them to find the code for your part, review changes with the right teammate, and choose a test that exercises the handoff.

### Mingyu Xie | Backend API, authentication and store access

| File | Contents |
|---|---|
| [src/server.js](src/server.js) | Starts Express, serves the web client, registers the API and health endpoints, and configures the PostgreSQL session store. Login verifies the password, regenerates the session ID and stores the user ID. Logout destroys the session and signals connected clients. The request middleware checks the origin on writes and adds a request ID to API logs. |
| [src/access.js](src/access.js) | `hashPassword()` and `matches()` handle salted scrypt password hashes. `actor()` loads the current role and assigned stores. `role()` checks permission for an action and `scope()` checks permission for a particular store. |
| [src/routes.js](src/routes.js) | Implements inventory search, product and store-stock management, transaction submission and history, alerts, and owner-only store assignments. Read `filters()` for scoped queries, `write()` for transaction setup, and the `POST /transactions` handler for submitting a movement. These routes have the `/api` prefix. |

**Handoff.** Yuan’s browser calls `POST /api/transactions`. Mingyu’s route obtains the current user and calls Anojan’s `recordStock()`. The API returns **201** for a new transaction and **200** for an identical retry. The same access rules apply to open WebSocket connections. **Review tests 01, 08 and 12** for shared login, denied operations and permission changes.

### Anojan Sabaratnam | Data model, stock transactions and low-stock rules

| File | Contents |
|---|---|
| [db/001.sql](db/001.sql) | Defines the schema and constraints. `inventory` holds the current quantity per product and store. `stock_transactions` records each business operation; `stock_movements` records its effect on each store. A transfer has one transaction ID and two movement rows. A partial unique index limits each product and store to one open alert. |
| [src/bootstrap.js](src/bootstrap.js) | `bootstrap()` coordinates first startup with a PostgreSQL advisory lock. `seed()` creates accounts, store assignments, the sample cable and its opening receipts. The initialization flag prevents duplicate opening balances on restart. |
| [src/db.js](src/db.js) | Configures the PostgreSQL connection pool. `transaction()` uses one client for begin, commit and rollback. Validation helpers are shared with the API. `notice()` sends events on the `inventory_events` channel. |
| [src/stock.js](src/stock.js) | `parseOperation()` validates the five movement types. `recordStock()` checks permissions, handles request IDs, locks inventory rows in store-ID order, checks balances, writes movement history and calls `syncAlert()`. Receipts, sales, write-offs, adjustments and transfers use the same transaction path. |

**Handoff.** A sale from 12 to 9 changes the balance, writes the audit entry, opens an alert at a threshold of 10 and queues a notification in one database transaction. A failed sale rolls back those changes. Yuan’s listeners receive the notification after a successful commit. **Review tests 03–07** for history, concurrent sales, retries, transfers and threshold boundaries.

### Yuan Zhang (Zack) | Browser interface and real-time updates

| File | Contents |
|---|---|
| [public/index.html](public/index.html) and [public/style.css](public/style.css) | Define the login screen, inventory table, movement form, transaction history, alerts and management forms. The stylesheet handles the layout, forms, tables and smaller screens. |
| [public/app.js](public/app.js) | `api()` sends HTTP requests. `configure()` sets up actions and store choices for the signed-in user. The movement form sends a request ID so a network retry can reuse it. `refresh()` reads and redraws the active view. Browser-side `connect()` opens the WebSocket and restores the view after reconnection. |
| [src/realtime.js](src/realtime.js) | Runs on **each API replica**. Its dedicated PostgreSQL connection listens for inventory events. The WebSocket handshake checks the origin and the login session. `dispatch()` verifies the recipient’s current session and store access before sending an event. The module also handles heartbeats and listener recovery. |

**Handoff.** A manager connected to B can see a sale handled by A because both replicas listen to the database. B sends a change signal to the authorized browser, which fetches fresh inventory through Mingyu’s API. A North-only user receives no Downtown signal. **Review tests 10–12**, then repeat the two-browser demo to see the UI behavior.

### Harry Guan | Containers, Swarm, persistent storage and monitoring

| Files | Contents |
|---|---|
| [Dockerfile](Dockerfile), [compose.yaml](compose.yaml), [deploy/Caddyfile.local](deploy/Caddyfile.local) | Build one Node application image, run it as `api-a` and `api-b`, and start PostgreSQL with a named volume. Caddy exposes one local address and distributes requests between both APIs. |
| [stack.yaml](stack.yaml), [deploy/stack.local.yaml](deploy/stack.local.yaml), [deploy/Caddyfile.swarm](deploy/Caddyfile.swarm) | Define the replicated API service, single database, ingress gateway, networks, secrets and storage. Local Swarm uses its own named volume. Cloud Swarm places PostgreSQL on the labeled node with the attached block volume and serves HTTPS through Caddy. |
| [scripts/setup.sh](scripts/setup.sh), [scripts/setup.py](scripts/setup.py), [scripts/swarm.sh](scripts/swarm.sh) | Generate local credentials once and deploy the local or cloud Swarm stack. The cloud path checks the volume mount, prepares the data directory, creates missing secrets and labels the database node. |
| [scripts/monitor.sh](scripts/monitor.sh), [scripts/cloud-alert.sh](scripts/cloud-alert.sh) | Install or check the DigitalOcean agent and create a Droplet memory alert for usage above 80% for five minutes. Store managers’ low-stock alerts are handled separately in `src/stock.js`. |
| [compose.test.yaml](compose.test.yaml), [scripts/test.sh](scripts/test.sh), [scripts/persistence.sh](scripts/persistence.sh) | Provide the isolated integration environment and the database-container replacement check used by the whole team. |

**Handoff.** The infrastructure supplies the database, signing secret, public origin and common entry point to both API replicas. For a deployment review, show the two running API tasks, record a transaction, replace the database container or task, and retrieve the same transaction ID. **Review test 13** for API-process replacement and use the persistence script for the local database check.

**Shared work.** All four members can run the integration suite, report failures with a transaction or request ID, and record their actual changes in Git. [package.json](package.json) defines the app and test commands; [package-lock.json](package-lock.json) pins the dependencies. The project’s AI assistance and verification record is in [ai-session.md](ai-session.md).

## API quick reference

| Purpose | Endpoints |
|---|---|
| Session | `POST /api/auth/login`, `GET /api/auth/me`, `POST /api/auth/logout` |
| Catalog | `GET/POST /api/products`, `PATCH/DELETE /api/products/:id` |
| Store stock | `GET/POST /api/inventory`, `PATCH/DELETE /api/inventory/:locationId/:productId` |
| Movements and alerts | `GET/POST /api/transactions`, `GET /api/alerts` |
| Store assignments | `GET /api/users`, `PUT /api/users/:id/locations` |
| Service and live updates | `GET /health/live`, `GET /health/ready`, WebSocket `/ws` |

The inventory list supports `q`, `lowOnly`, `locationId`, `productId`, `offset` and `limit`. History and alerts support store and product filters and pagination. Alerts also accept `status=open`, `closed` or `all`. Movement quantities are positive integers; `type` determines whether units are added or removed.

**Optional local API exercise.** In Bash, log in as Downtown staff and intentionally submit the same sale twice. Start with at least three Downtown units. The second submission should return the original transaction ID and `replay: true`.

```bash
set -a
. ./.env
set +a
cookiejar=$(mktemp)
python3 -c 'import json; print(json.dumps({"username":"staff","password":json.load(open(".local/accounts.json"))["staff"]}))' |
  curl -fsS -c "$cookiejar" -H "Origin: $PUBLIC_ORIGIN" -H "Content-Type: application/json" \
    --data-binary @- "$PUBLIC_ORIGIN/api/auth/login"

operation=$(python3 -c 'import uuid,json; print(json.dumps(dict(type="SALE",productId=1,locationId=1,quantity=3,requestId=str(uuid.uuid4()),reason="API retry check")))')
for attempt in 1 2; do
  curl -fsS -b "$cookiejar" -H "Origin: $PUBLIC_ORIGIN" -H "Content-Type: application/json" \
    --data-binary "$operation" "$PUBLIC_ORIGIN/api/transactions"
  echo
done
rm "$cookiejar"
```

## Local Swarm

Use this on a local Docker host when you want to demonstrate Swarm orchestration. The default endpoint is [localhost:8081](http://localhost:8081), and the Swarm database has a separate volume from the Compose demo.

1. Run `docker info --format '{{.Swarm.LocalNodeState}}'`. If it returns `inactive`, run `docker swarm init`. For an existing local swarm, verify manager access with `docker node ls`.
2. After first-time credential setup, run the commands below from the project root:

```bash
bash scripts/swarm.sh local
docker stack services inventory
docker service ps inventory_api
curl -fsS http://localhost:8081/health/ready
```

Expect `inventory_api` at **2/2**, `inventory_db` at **1/1** and `inventory_gateway` at **1/1** after startup. To exercise task replacement on this local stack, record a sale, run `docker service update --force inventory_api`, inspect the new task IDs, then retrieve the same sale. End the local exercise with `docker stack rm inventory`; the named volume and external secrets persist.

## Cloud deployment and monitoring

The team demo runs at [ece1779-stockroom-demo.duckdns.org](https://ece1779-stockroom-demo.duckdns.org). Teammates testing their own copy can complete the local sections above. For a separate cloud deployment:

1. Prepare an Ubuntu DigitalOcean Droplet with Docker and an attached, mounted Volume in the same region. Point a hostname at the public IP. Allow public HTTP/HTTPS, restrict SSH to administrators and allow Swarm traffic only between trusted cluster nodes.
2. Build and push a versioned image for the target architecture, for example `docker buildx build --platform linux/amd64 -t ghcr.io/your-github-user/stockroom:v1 --push .` after registry login. Use a registry account with pull access on the manager for private images.
3. Initialize the manager with `docker swarm init --advertise-addr MANAGER_PRIVATE_IP` on a new host. For a second node, use the worker join command from the manager and label the worker with `docker node update --label-add inventory_zone=worker WORKER_NODE_NAME`.
4. On the manager, unpack the source, run first-time credential setup and supply the three environment variables below. Substitute your own image, hostname and **actual Volume mount point**. The deployment script places PostgreSQL data in the volume’s `pgdata` directory.

```bash
export API_IMAGE=ghcr.io/your-github-user/stockroom:v1
export DOMAIN=stock.example.com
export VOLUME_MOUNT=/mnt/YOUR_VOLUME
mountpoint "$VOLUME_MOUNT"
bash scripts/swarm.sh cloud
docker stack services inventory
docker service ps inventory_api
curl -fsS "https://$DOMAIN/health/ready"
```

5. On each Droplet, run `bash scripts/monitor.sh` and inspect the provider’s CPU, memory and disk graphs. An authenticated `doctl` user can set `DROPLET_IDS` and `ALERT_EMAIL`, then run `bash scripts/cloud-alert.sh` once to create the memory alert.
6. For a cloud persistence demonstration, record a sale and its transaction ID. During a quiet window, run `docker service update --force inventory_db`. Wait for readiness and retrieve the original sale and balance. Record the before/after task IDs and the volume mount. The single database and its storage node remain points of failure.

## Troubleshooting

| Symptom | Check |
|---|---|
| Docker reports only a client or cannot connect to the daemon | Start Docker Desktop or Docker Engine. On Windows, confirm WSL integration for the Ubuntu distribution you are using. |
| Port 8080 is occupied | For an existing setup, set both `APP_PORT=8090` and `PUBLIC_ORIGIN=http://localhost:8090` in `.env`, then run `docker compose up -d`. |
| Login returns `ORIGIN_FORBIDDEN` | Open the exact URL in `PUBLIC_ORIGIN`. When making a write with curl, supply a matching `Origin` header. |
| The gateway returns 502 or readiness fails | Run `docker compose ps` and `docker compose logs --tail=80 db api-a api-b gateway`. Check DB health, API startup and credential configuration. |
| Two windows show the same user | Use a normal window and a private window, or two browser profiles. |
| Stock starts at a different quantity on the second run | Check history for earlier movements. For a clean exercise, unpack a fresh copy, choose a different port and set a unique `COMPOSE_PROJECT_NAME` for that copy before startup. |
| A Swarm task stays pending | Inspect `docker service ps --no-trunc inventory_api` and `docker service ps --no-trunc inventory_db`. Check registry access, image architecture, database node label and volume mount. |

## Verification and course handoff

During prototype verification, the 13 integration scenarios passed against PostgreSQL 16 with two Node API processes. A four-session Chromium check exercised the sale, live manager update, North-only access, alerts and history. Restarting PostgreSQL preserved the recorded sale and both API listeners recovered. Use the commands above to collect results from your own Docker or cloud deployment.

For the course handoff, add the team’s actual contributions, deployment evidence, lessons learned and recording to the final report. See the [ECE1779 project handout](https://www.eecg.utoronto.ca/~cying/courses/ece1779-cloud/project/handout/).

## Video Demo

The team recording link will be added here after recording.
