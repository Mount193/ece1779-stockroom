# Stockroom AI Interaction Record

The following two exchanges with ChatGPT document how we diagnosed and verified the fix for missed live inventory updates on DigitalOcean.

## Finding where the live update stopped · December 5, 2026

### Prompt

> 只有ready

*English translation.* I only see `ready`.

The manager was looking at the WebSocket messages on the deployed site. Staff had received a transaction number, and manually refreshing the manager's page showed the new balance.

### AI Response

ChatGPT explained that the browser had opened a WebSocket, but we still needed to see what happened to a stock event. It suggested opening a separate PostgreSQL session, running `LISTEN inventory_events`, and comparing the next notification with the transaction recorded by staff.

### What Your Team Did With It

- The earlier suggestion to check the **Live** badge helped confirm the connection. It could not tell us whether an inventory event actually reached that connection. We kept the manager window open and checked the database side independently.
- PostgreSQL delivered an `inventory.changed` notification for transaction **#10** to our test session while the manager saw only `ready`. That narrowed the next check to the API listeners and their forwarding of events to the browser.

## Restoring the API listeners and verifying recovery · December 5, 2026

### Prompt

An excerpt from the terminal output we pasted into the chat.

```text
RECEIVED: {"type":"inventory.changed","locationId":1,"productId":1,"transactionId":14}
```

### AI Response

The temporary listener was running inside an API container. ChatGPT pointed out that receiving transaction **#14** there showed the container could subscribe to the database channel. It suggested replacing the running API tasks, checking the dedicated listener session for each new replica, and repeating the staff-to-manager workflow.

### What Your Team Did With It

- Before the restart, `pg_stat_activity` showed neither of the two expected `inventory-listener-*` sessions. The temporary listener could receive events, but it was a separate process from the API listeners serving our browsers. This gave us a reason to restart just the API service.
- We ran `docker service update --force inventory_api`. Afterward, `pg_stat_activity` showed two dedicated sessions, one for each new replica, both listening on `inventory_events`. This established that the subscriptions had been restored.
- We checked delivery all the way to the user. Staff recorded receipt **#16** for two units of `CAB-001` at Downtown. The manager's open page changed from **12 to 14** without a refresh. [Video demo, 0:47](./video_demo.mp4)
