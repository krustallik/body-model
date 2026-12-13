# Calorie diary: agent API

An AI agent authenticates with one bearer key, `bc_agent_…`. Keys are created in
Settings → Profile → nutrition tab, section "AI agent key". The same key works for
both methods below. Keys issued before the read endpoint existed keep working without
reissue.

The key is refused with `401` when it is unknown, revoked, or the owner's email is not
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
| 401 | `{ "error": "unauthorized" }` | Key unknown, revoked, or the owner's email is not verified |
| 429 | `{ "error": "rate_limited" }` with `Retry-After` | Too many calls for this key |
| 500 | `{ "error": "internal_error" }` | Unexpected server error |

## Limits

The write and the read share one budget: 60 calls per minute per key.
