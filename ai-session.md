# AI interaction record for this prototype

Mingyu requested a complete implementation of the team's inventory plan and a local feasibility test. An AI assistant generated the application, infrastructure, tests and instructions supplied here. The four roles mentioned in the proposal describe intended responsibilities. Actual human implementation, review, modifications and deployment should be documented by the people who perform them.

## Project-specific design and verification

- **Request**: implement the previously discussed plan for all team components and explain how to test it independently.
- **Response**: use one PostgreSQL transaction per movement. Each API instance listens for committed database notifications, checks the recipient's current session and location access, and forwards a WebSocket signal. Reconnection triggers a fresh REST read.
- **Evidence available**: the integration suite exercises simultaneous sales, duplicate keys, two API processes, authorization and reconnects. See the Chinese guide for the exact verification scope and for the Docker/DO checks to run locally.
- **Team follow-up**: add the actual changes, findings, independent verification and contribution history after trying the system. A GitHub URL, classroom demonstration, video and cloud deployment evidence depend on the team's own run.

