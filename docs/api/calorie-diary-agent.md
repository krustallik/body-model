# Calorie diary: agent API

An AI agent authenticates with one bearer key, `bc_agent_…`. Keys are created in
Settings → Profile → nutrition tab, section "AI agent key". The same key works for
both methods below. Keys issued before the read endpoint existed keep working without
reissue.

The key is refused with `401` when it is unknown, deleted, or the owner's email is not
verified.

## Write: add a quick entry

`POST /api/v1/agent/calorie-diary`

Adds one quick entry (a one-off intake) and marks it as AI-written. Requires an
`Idempotency-Key` header with a UUID. Body: `name`, `caloriesKcal`, `proteinG`, `fatG`,
`carbsG` (each 0–100 000), optional `mealSlot` (`breakfast`, `lunch`, `dinner`,
`snack`; default `snack`), optional `date` (`YYYY-MM-DD`; default today).

## Read: the diary for a period

`GET /api/v1/agent/calorie-diary?from=YYYY-MM-DD&to=YYYY-MM-DD`

Read-only for the diary: it reads only the key owner's entries and never changes them. Like every call, it updates the key's last-used time.

- `from` and `to` are calendar days in the diary time zone (`Europe/Bratislava`), both
  inclusive. `from` must not be after `to`. The range is at most 366 days.
- No other query parameters are accepted, and a parameter may not be repeated.

Example:

```bash
curl -H "Authorization: Bearer <ключ>" \
  "https://bodycast.ihorhub.eu/api/v1/agent/calorie-diary?from=2026-12-10&to=2026-12-12"
```

Response `200`:

```json
{
  "from": "2026-12-10",
  "to": "2026-12-12",
  "timezone": "Europe/Bratislava",
  "days": [
    {
      "date": "2026-12-10",
      "hasData": true,
      "entries": [
        { "id": 101, "name": "Oats", "brand": null, "mealSlot": "breakfast", "amount": 50, "unit": "g",
          "caloriesKcal": 190, "proteinG": 6.5, "fatG": 3.5, "carbsG": 34,
          "quick": false, "aiAssisted": false, "portionLabel": null, "portionCount": null }
      ],
      "totals": { "caloriesKcal": 190, "proteinG": 6.5, "fatG": 3.5, "carbsG": 34 },
      "bySlot": { "breakfast": { "caloriesKcal": 190, "proteinG": 6.5, "fatG": 3.5, "carbsG": 34 } }
    },
    { "date": "2026-12-11", "hasData": false, "entries": [], "totals": null, "bySlot": {} },
    { "date": "2026-12-12", "hasData": false, "entries": [], "totals": null, "bySlot": {} }
  ],
  "summary": {
    "daysWithData": 1,
    "daysWithoutData": 2,
    "averagePerLoggedDay": { "caloriesKcal": 190, "proteinG": 6.5, "fatG": 3.5, "carbsG": 34 }
  }
}
```

Rules:

- Every day of the range is listed, in order.
- A day with no entries has `hasData: false`, `entries: []`, `totals: null`. It is
  missing data, never zero.
- `entries` report each entry's whole amount, not per 100 units.
- `totals` sum the day's entries. A nutrient that is unknown on any entry of the day is
  `null` in the totals.
- `bySlot` has an object only for each meal slot with entries on that day.
- `averagePerLoggedDay` averages over logged days only. A nutrient that is unknown on a
  logged day is left out of its own average. With no logged day, every average is `null`.

Errors:

| Status | Body | Meaning |
| --- | --- | --- |
| 400 | `{ "error": "validation_error", "details": [...] }` | Bad or impossible date, reversed range, range over 366 days, unknown or repeated parameter |
| 401 | `{ "error": "unauthorized" }` | Key unknown, deleted, or the owner's email is not verified |
| 429 | `{ "error": "rate_limited" }` with `Retry-After` | Too many calls for this key |
| 500 | `{ "error": "internal_error" }` | Unexpected server error |

## Limits

The write and the read share one budget: 60 calls per minute per key.

## MCP connector (for AI apps that cannot run code)

A Claude account on the free plan cannot run code or reach the internet from its sandbox, but it can add a **custom
connector**: a remote MCP server that Anthropic's cloud calls. BodyCast serves one for the same diary and the same agent key.

- **URL:** `https://bodycast.ihorhub.eu/mcp/<agentKey>`. The key is part of the URL and is the whole authentication, so the
  URL is a secret: whoever has it reads and edits the diary. Do not post it. Deleting the key in the app stops the
  connector at once (`401`).
- **Transport:** MCP over Streamable HTTP, stateless: `POST` with a JSON-RPC message, a JSON answer, no sessions, no streaming.
  `GET`, `DELETE` and the browser preflight answer `405`; there is no CORS, and a JSON-RPC batch is refused (one message per request, so one request is one use of the budget). The body is limited to 64 KiB (`413`), the content type must be `application/json` (`415`). `401` and `429` carry a JSON-RPC error body.
- **Limit:** the same per-key budget as the REST routes, 60 requests per minute (`429` with `retry-after`).
- **Tools** (the same operations as the REST routes, through one shared module, `agent-operations.ts`):

| Tool | What it does | Hints |
| --- | --- | --- |
| `get_norms` | the owner's goals as set (null when not set) and the computed fibre norm | read-only |
| `read_diary(from, to)` | days, entries, totals; inclusive, at most 366 days, `from <= to` | read-only |
| `get_entry(id)` | one entry of the owner | read-only |
| `add_entry(name, mealSlot, date?, caloriesKcal, proteinG, fatG, carbsG, fibreG, idempotencyKey?, force?)` | adds one entry; every nutrition field is required, fibre included | writes |
| `update_entry(id, …)` | changes name, date, meal, whole-entry values, or `amount` of a plain g/ml entry | writes |
| `delete_entry(id, confirm: true)` | deletes; refused without `confirm: true` | destructive |

`add_entry` makes an idempotency key when none is given and returns it, also on errors, so a retry can repeat the same entry.
An identical entry (same name, meal, day and values) from the same owner within 2 minutes is refused with
`409 duplicate_entry` unless `force` is `true`. The REST create has no such guard.

Results are the Agent API's JSON bodies. An error is a tool result with `isError: true` and the body plus `httpStatus`
(`fibre_required`, `404`, `409`, `422`, `429` keep their meaning). The server `instructions` and the tool descriptions carry the
rules for the agent: whole-entry values, fibre always recorded, `null` is unknown, plan then wait for the user's yes, prefer update
over delete and add, delete only on request, never invent norms.

### Logging

The path holds the key, so nothing in the application logs the request path or URL, and the connector code has no logging
call (a test pins that). The reverse proxy must not log it either: Caddy writes no access log for this site, and the proxy
error log must redact `/mcp/*`; see the deployment notes.

Batch entries using `amount: { unit: "pc", value, portion }` select a product portion by its trimmed, case-insensitive label. `portion` is optional when exactly one portion exists. Multiple portions without a label return `portion_required`; an unknown label returns `portion_not_found`. A product without portions returns `unit_needs_portion`. Gram amounts do not require a label.
