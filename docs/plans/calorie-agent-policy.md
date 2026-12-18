# Calorie agent policy

The current machine-readable rules and API reference are in
`src/modules/calorie-diary/agent-policy.ts` and `agent-policy-docs.ts`.
Change `agent-policy-version.ts` whenever rules or permissions change so existing
keys must acknowledge the new version.

## Access and boundaries

GET `/api/v1/agent/policy` returns the rules, documentation and a signed,
15-minute challenge bound to the authenticated key. POST the version and
challenge to the same route to acknowledge them. MCP exposes the same flow as
`get_agent_policy` and `accept_agent_policy`. Other agent operations require
acknowledgement of the current version. Acceptance is stored per key.
A challenge proves possession of a valid response, not that a model read or
understood the text. The server independently enforces allowed operations.
Keys remain profile-scoped and revocable.

There is no agent operation to delete a catalog product or portion. Product
updates accept only nutrients and portion additions or weight corrections.
They require the current content version, lock the row and record the actor,
profile and before/after values in the same transaction. Existing portion
weights must change by more than 25%. Known calorie changes must exceed 10%
and known gram values must change by more than 1 g. Missing values can be
filled with zero. Website corrections retain an audit trail and reject implausible per-100 values. Duplicate links are never
cleared by corrections.

Diary entries are independent snapshots. Agents can change and delete entries
only within the key's profile. The instructions require an explicit user request
for deletion. A bearer API cannot independently establish whether a user made
that request. MCP additionally requires a confirmation flag. The API never
receives or stores photographs. Exact package names and brands are supplied by
the agent and are not independently verified against an image.

## Recording

Search in the conversation language and inspect the actual returned names.
Use the printed name and separate brand for a specific package. Ordinary new
names contain letters and spaces. Prefer a catalog product when calories match
within 10% and each nutrient within 1 g. Unknown values require checking or
estimation; zero is a known value. Quick entries require
`quickReason: "unidentified_dish"`. Batch requests can contain up to 30 entries
on different dates and meals, with an idempotency key. A batch with no
successful entries returns HTTP 422 and includes individual results. Partial
success returns 201 with per-entry results.

The additive migration introduces policy acceptance and the catalog reference
for diary portion selection. Apply it only as part of a separately authorized
deployment. Historical diary snapshots are unchanged.