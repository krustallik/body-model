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

The policy response includes the diary calendar's today, yesterday,
day-before-yesterday, tomorrow and day-after-tomorrow dates and time zone.
Agents prefer these natural expressions in user-facing replies when clear.
API requests continue to use ISO calendar dates.

Every JSON response from the agent REST API includes `agentPolicy` with the
current rules and the documentation path. Unknown operations return 404 and
unsupported methods return 405 with the rules. Authentication failures also
contain these public rules, without a challenge or profile information.
MCP returns the same rules in result metadata, in an additional text block
for tool results, and in `error.data.agentPolicy` for JSON-RPC errors.
HTTP responses without a body, including preflight and MCP notifications,
cannot carry the JSON rules.

There is no agent operation to delete a catalog product or portion. Product
updates accept only nutrients and portion additions or weight corrections.
They require the current content version, lock the row and record the actor,
profile and before/after values in the same transaction. Existing portion
weights must change by more than 25%. Known calorie changes must exceed 10%
and known gram values must change by more than 1 g. Missing values can be
filled with zero. Website corrections retain an audit trail and reject implausible per-100 values. Duplicate links are never
cleared by corrections.

An agent correction to a known value requires human review when the larger
value exceeds three times the smaller and the absolute difference exceeds
100 kcal or 10 g. Existing portion amounts use the same ratio with a difference
over 100 g/ml. The server cannot establish the true nutrition of a food from
numbers alone. These limits reduce the impact of extreme incorrect updates.

Diary entries are independent snapshots. Agents can change and delete entries
only within the key's profile. The instructions require an explicit user request
for deletion. A bearer API cannot independently establish whether a user made
that request. MCP additionally requires a confirmation flag. The API never
receives or stores photographs. Exact package names and brands are supplied by
the agent and are not independently verified against an image.

## Recording

Search in the conversation language and inspect the actual returned names.
For generic foods, send the same food's translated name as `displayName` when
needed. The diary snapshots that name without changing the catalog.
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


A clearly readable package barcode may be supplied as a string on the batch
product, with labelSource: "package". The server validates the GTIN checksum,
looks up equivalent zero-padded codes, and prevents duplicate assignments.
An exact name and brand match without a barcode can receive the code with an
audit entry. Existing different barcodes are never overwritten by the agent.
The server cannot verify what was visible in the photograph.

Every REST operation requires the BodyCast-Policy-Read-And-Accepted-See-GET-Api-V1-Agent-Policy header containing the current policy version. GET /api/v1/agent/policy is the bootstrap exception. Policy acceptance POST also requires the header. MCP tool calls require bodyCastPolicyReadAndAcceptedSeeGetApiV1AgentPolicy with the same version, except get_agent_policy. MCP protocol messages such as initialize and tools/list remain available for discovery. The field is an assertion by the agent and cannot prove that it read or understood the rules.
