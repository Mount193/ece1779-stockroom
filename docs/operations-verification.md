# Swarm and monitoring verification record

This note records the checks used to verify the orchestration and monitoring work
on the Stockroom deployment. It is evidence for the final report, not a substitute
for the full development guide in the repository README.

## Environment

| Item | Value |
|---|---|
| Orchestrator | Docker Swarm mode |
| Local rehearsal | Docker Desktop, single-node Swarm manager |
| Cloud target | DigitalOcean Droplet with an attached DigitalOcean Volume |
| Stack name | `inventory` |
| Local gateway | `http://localhost:8081` |
| Services | 2 API replicas, 1 PostgreSQL task, 1 Caddy gateway |

The local stack uses the `deploy/stack.local.yaml` override, which replaces the
cloud bind mount with the `inventory_localpg` named volume. The cloud stack uses
`${DB_DATA_PATH}` on the mounted DigitalOcean Volume. In both cases PostgreSQL
writes its data directory outside the container, so replacing the database task
does not discard the data.

## Replica and readiness checks

The read-only verification script can be run from a Swarm manager:

```bash
bash scripts/verify-swarm.sh
```

Observed result during the final rehearsal:

```text
Swarm manager: active
Stack:         inventory
Gateway:       http://localhost:8081

OK:   inventory_api is 2/2
OK:   inventory_db is 1/1
OK:   inventory_gateway is 1/1

OK:   readiness {"instance":"98c37ba8ff4b","ok":true}
INFO: distinct API instances observed: 2

Current API tasks:
inventory_api.1 Running docker-desktop
inventory_api.2 Running docker-desktop

RESULT: PASS
```

The two distinct instance IDs show that repeated readiness requests reached both
API replicas through the gateway. The script is read-only: it does not deploy,
restart or update any service.

Manual equivalents:

```bash
docker stack services inventory
docker service ps inventory_api --filter desired-state=running
curl -fsS http://localhost:8081/health/ready
```

## Rolling replacement check

The API service uses `Parallelism: 1`, `Order: stop-first` and a 5-second monitor
window. During rehearsal, the service was replaced with:

```bash
docker service update --force inventory_api
```

Swarm replaced the API tasks one at a time. The service returned to `2/2`, the
readiness endpoint continued to return `ok: true`, and both replicas answered.
This is a rolling replacement of stateless API containers, not a zero-downtime
guarantee: a request already in flight to the task being stopped can fail.

The single PostgreSQL task and the single Caddy gateway are not replicated. A
database restart briefly interrupts writes, and the gateway is a single point of
entry. The deployment therefore provides API redundancy, not full high
availability.

## Container-failure check

One running API container was removed during rehearsal. Swarm marked the task as
failed, created a replacement, and the service converged back to `2/2`. The
readiness endpoint returned `ok: true` after convergence.

The service task history still contains the failed and shutdown entries from
these deliberate tests. That history is useful evidence, but it is not the
current desired state. Use the following command to show only running tasks:

```bash
docker service ps inventory_api --filter desired-state=running
```

## Monitoring checks

The DigitalOcean monitoring path has two parts:

1. `scripts/monitor.sh` installs the official `do-agent` if it is missing and
   checks that the agent service is active. The agent supplies Droplet CPU,
   memory and disk metrics to DigitalOcean.
2. `scripts/cloud-alert.sh` defines an email alert for **Memory Utilization
   Percent**, **Greater Than 80**, over a **5 minute** window.

The policy was configured in the DigitalOcean control panel and the script
records the equivalent `doctl` command for reproduction. The agent and alert
were verified through the DigitalOcean interface:

- **Droplets -> Insights** for CPU, memory and disk graphs.
- **Monitoring -> Resource Alerts** for the active memory policy, threshold,
  window and destination email.

The monitoring setup finds symptoms; it does not identify the root cause or
perform automatic remediation. There is no autoscaling policy. A memory alert
would tell the operator to inspect the Droplet, the Swarm tasks and the database,
not to expect the platform to repair the service automatically.

## Automated script tests

The operational scripts have shell tests that use fake `docker`, `curl` and
`doctl` commands. They do not require a running stack or a DigitalOcean account:

```bash
bash tests/verify-swarm.test.sh
bash tests/cloud-alert.test.sh
```

The Swarm test covers a healthy stack, wrong replica counts, readiness failure,
non-manager execution and a missing service. The alert test covers Droplet ID,
email and threshold validation plus the arguments sent to `doctl`.

## Known limitations

- One database task and one gateway task; only the API tier is replicated.
- The local rehearsal is a single-node Swarm, so it does not test multi-node
  placement or network partitions.
- The memory alert is a host-level threshold. It is not an application-level
  SLO, and it does not page automatically beyond the configured email.
- The verification script checks a deployed stack; it does not create one.

## Reproduction

```bash
# From the repository root, on a Swarm manager with the stack deployed:
bash scripts/verify-swarm.sh
```

For the cloud deployment, set `BASE_URL` to the public HTTPS origin if the
gateway is not on the default local port:

```bash
BASE_URL=https://stock.example.com bash scripts/verify-swarm.sh
```

Last verified: December 5, 2026.
