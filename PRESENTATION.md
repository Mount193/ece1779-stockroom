# Presentation notes: Slides 10 and 11

These notes cover only the two operations slides:

- **Slide 10:** container orchestration with Docker Swarm.
- **Slide 11:** infrastructure monitoring with DigitalOcean Metrics and Alerts.

The English scripts are written for speaking aloud, not for reading word-for-word. The technical statements were checked against this repository. Where the deployment can vary, the wording stays conservative.

## The two-slide story

Slide 10 answers **"How do we keep the API running?"**
Slide 11 answers **"How do we know the infrastructure is healthy?"**

Together they make one point: **we do not just deploy the application; we also operate it.**

| | Slide 10 | Slide 11 |
|---|---|---|
| Topic | Orchestration | Observability |
| Tool | Docker Swarm | DigitalOcean Metrics and Alerts |
| Problem | Keeping the API available under concurrent use | Finding infrastructure problems early |
| Value | Replication, load balancing, fault tolerance | Metrics, threshold alerts, early warning |
| Speaking time | About 45 seconds | About 40 seconds |

---

## Slide 10 — Container Orchestration

**On-slide keywords:** Replication · Fault tolerance · Load balancing · Rolling updates

**Target time:** about 45 seconds

### Speaker script

> So the next question is: once the app is deployed, how do we keep it running when several stores are using it at the same time?
>
> We use Docker Swarm for orchestration, and we run two replicas of our API service.
>
> Swarm spreads incoming requests across those replicas. If one container fails, the other one keeps serving users while Swarm restarts the failed task.
>
> It also supports rolling updates, so we can replace the containers one at a time instead of taking the whole API down.
>
> For us, the result is better concurrency and better fault tolerance at the API layer.

**中文提示：** 多个门店的员工可能同时使用系统，所以不能只依赖一个 API 容器。Swarm 帮我们分担请求、替换挂掉的容器，并且逐个更新容器。注意这里说的是 **API 层** 的容错，不是整个系统都没有单点故障。

### What is actually in the repository

| Item | Configuration | Where |
|---|---|---|
| API replicas | **2** | `stack.yaml` → `services.api.deploy.replicas` |
| Database replicas | **1** | `stack.yaml` → `services.db.deploy.replicas` |
| Gateway replicas | **1** | `stack.yaml` → `services.gateway.deploy.replicas` |
| API restart policy | `condition: any`, `delay: 4s` | `stack.yaml` |
| API health check | `GET /health/ready` every 10 seconds | `stack.yaml` |
| Public entry point | Caddy reverse proxy to `api:3000` | `deploy/Caddyfile.swarm` |
| Local Swarm command | `bash scripts/swarm.sh local` | `scripts/swarm.sh` |

The stack file does not override the update order, so Docker Swarm uses its default **stop-first, one-task-at-a-time** rolling update. One replica is replaced while the other keeps serving. That is **minimal interruption**, not a guarantee of zero downtime.

Replica placement also depends on the deployment. `stack.yaml` prefers to spread API tasks by the `inventory_zone` node label, but if both replicas run on the same Droplet, a Droplet failure still affects both.

### Architecture diagram

```mermaid
flowchart LR
  B["Store browsers<br/>staff and manager"] -->|HTTPS and WebSocket| G["Caddy gateway<br/>1 replica"]
  G -->|load balanced| A1["API replica 1"]
  G -->|load balanced| A2["API replica 2"]
  A1 --> DB[("PostgreSQL 16<br/>1 replica and volume")]
  A2 --> DB
```

This is a conceptual diagram, not a claim about the exact production topology. The replica counts come from `stack.yaml`; the number of Droplets is deployment-specific.

### The four words to remember

| Keyword | What it means here | What it does **not** mean |
|---|---|---|
| **Replication** | Two identical API tasks run behind one service. | The database is also replicated. It is not; it is a single replica. |
| **Fault tolerance** | If one API container fails, the other can still serve. | A whole-host failure is also covered. That depends on where the replicas run. |
| **Load balancing** | Swarm spreads requests across the API tasks. | Traffic is balanced across database nodes. There is only one database. |
| **Rolling updates** | API tasks are replaced one at a time. | Every component is guaranteed zero-downtime. The database and gateway are not replicated. |

---

## Slide 11 — Monitoring & Observability

**On-slide keywords:** Metrics · Threshold alert · Early warning · Investigation

**Target time:** about 40 seconds

### Speaker script

> Keeping the containers running is only half of the job. We also need to know whether the servers behind them are healthy.
>
> We use DigitalOcean Metrics and Alerts. The dashboard shows CPU, memory, disk usage, and disk I/O, so we can see how much load each Droplet is under.
>
> We also set a memory alert. If memory utilization stays above 80% for five minutes, DigitalOcean sends us an email.
>
> That gives us an early warning, so we can investigate before the server runs out of memory and store operations are affected.

**中文提示：** 光保证容器在运行还不够，还要知道服务器是不是快撑不住了。DigitalOcean 的面板提供 CPU、内存、磁盘等指标；我们另外配置了内存超过 80% 并持续 5 分钟的告警。告警只是让我们提前调查，并不会自动修复问题。

### What is actually configured

| Item | Configuration | Where |
|---|---|---|
| Metrics agent | Installs and starts `do-agent` on each Droplet | `scripts/monitor.sh` |
| Memory alert | `memory_utilization_percent` greater than **80** for **5 minutes** | `scripts/cloud-alert.sh` |
| Notification | Email to `ALERT_EMAIL` | `scripts/cloud-alert.sh` |
| Dashboard metrics | CPU, memory, disk usage, disk I/O, bandwidth | DigitalOcean control panel |
| Application health | `GET /health/live` and `GET /health/ready` | `src/server.js` |
| Low-stock alerts | Separate application-level alerts | `src/stock.js` |

Only the **memory** alert is created by the script. CPU, disk usage, and disk I/O are visible on the dashboard, but this repository does not create threshold alerts for them.

Monitoring is at the **Droplet** level, not the container level. It tells us about host pressure, not which API task is using the memory.

### Dashboard example

The numbers in the slide are illustrative, not live measurements:

| Metric | Example value |
|---|---|
| CPU | 32% |
| Memory | 65% |
| Disk usage | 41% |

If the slide says **"Memory threshold exceeded"**, treat that as a mock alert. Either label it **"illustrative"** on the slide, or replace it with a real screenshot from the DigitalOcean dashboard after removing personal information.

### Architecture diagram

```mermaid
flowchart LR
  D1["Droplet 1<br/>do-agent"] --> M["DigitalOcean Metrics"]
  D2["Droplet 2<br/>do-agent"] --> M
  M --> G["Dashboard<br/>CPU, memory, disk"]
  M -->|memory above 80% for 5 min| A["Email alert"]
  A --> T["Team investigates"]
```

If the deployment has one Droplet, show one box instead of two. The point is the flow: agent → metrics → dashboard or alert → human action.

---

## How the two slides connect

You can bridge the slides with one sentence:

> Swarm gives us redundancy at the API layer, and monitoring tells us when the infrastructure is under pressure. Neither one alone is enough.

This also makes the business context clear: the system supports multiple stores and warehouses, so downtime or resource exhaustion affects real staff and real inventory work.

---

## Likely questions and short answers

These are limited to orchestration and monitoring. Questions about transaction locking or WebSocket propagation belong to the backend and real-time sections.

| Question | Short answer |
|---|---|
| Why Docker Swarm instead of Kubernetes? | Swarm is built into Docker and gives us replication, service discovery, and rolling updates with much less operational overhead. Kubernetes is more capable, but it would be heavier for this project. |
| What happens if one API container crashes? | Swarm's restart policy replaces it, and the other replica continues serving requests in the meantime. |
| What happens if the whole Droplet fails? | If both API replicas are on that Droplet, the API is unavailable until the node recovers. We can add nodes and use placement constraints to spread the replicas. |
| Is the whole system highly available? | Not fully. The API layer has two replicas, but the database and gateway each have one replica, and the database volume is on one node. We say the API layer has improved fault tolerance, not that the system has no single points of failure. |
| Does the system scale automatically? | No. The stack file fixes the API at two replicas. We can scale manually with `docker service scale inventory_api=N`, but automatic scaling would require additional tooling. |
| What happens when memory usage is too high? | DigitalOcean sends an email after memory stays above 80% for five minutes. We then inspect the metrics and logs and decide what to change; there is no automatic remediation. |
| What do you monitor? | DigitalOcean provides host-level CPU, memory, disk usage, disk I/O, and bandwidth metrics. The application also exposes `/health/live` and `/health/ready`. |
| Why alert on memory but not CPU or disk? | The script currently creates only the memory alert. CPU and disk are still visible on the dashboard, and more alert policies can be added without changing the application. |
| Is the monitoring data live? | The dashboard is live. The values on the slide are illustrative, and the alert screenshot is a mock unless it is replaced with a real one. |
| Is this production-ready? | It is a course prototype that demonstrates the operating patterns. A production deployment would also need database high availability, backups, multiple nodes, centralized logging, and stronger secret management. |

---

## Claims to avoid

The earlier draft used a few phrases that are stronger than the implementation supports. Use the safer wording instead.

| Avoid saying | Why it is risky | Say instead |
|---|---|---|
| "This eliminates single points of failure." | The database, gateway, and storage node are still single points of failure. | "This reduces single points of failure at the API layer." |
| "Updates have zero downtime." | The stack uses the default stop-first rolling update. The database and gateway are not replicated. | "Updates cause minimal service interruption." |
| "The system automatically scales." | The API replica count is fixed in `stack.yaml`. | "The system supports manual scaling and handles more concurrency with replicas." |
| "We monitor everything." | The dashboard covers host metrics, but only the memory alert is configured in this repository. | "We monitor host-level CPU, memory, disk, and I/O, and we alert on memory." |
| "The whole system is highly available." | Only the API layer has replication. | "The API layer has improved fault tolerance; full high availability needs more work." |
| "We run a multi-node cluster." | Node count depends on the actual deployment. | "We run two API replicas; the number of nodes depends on the deployment." |

---

## Before the presentation

1. Run `docker stack services inventory` and confirm `inventory_api` is **2/2**, `inventory_db` is **1/1**, and `inventory_gateway` is **1/1**.
2. Run `docker service ps inventory_api` once so you are comfortable reading the task list.
3. Run `curl -fsS http://localhost:8081/health/ready` and note which instance answers.
4. If you show a dashboard screenshot, label the values as illustrative or use a real screenshot with personal information removed.
5. Rehearse the caveats. Saying "the database is still a single replica" makes the answer more credible, not weaker.

### Useful commands

```bash
# Local Swarm deployment
bash scripts/swarm.sh local
docker stack services inventory
docker service ps inventory_api
curl -fsS http://localhost:8081/health/ready

# Monitoring setup on a Droplet
bash scripts/monitor.sh

# Create the memory alert (requires doctl authentication)
export DROPLET_IDS=...
export ALERT_EMAIL=...
bash scripts/cloud-alert.sh
```

---

## One-sentence takeaway

**Swarm gives us a more resilient API layer, and DigitalOcean monitoring gives us early warning when the infrastructure is under pressure, so the team can operate the system instead of only deploying it.**
