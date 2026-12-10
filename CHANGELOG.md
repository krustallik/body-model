## 2026-12-10 — Stage 8B session request lifecycle

- Characterized session request ordering, pending and error states, delayed saves, timeout abort, duplicate submit, stale reads, and existing operation recovery.
- Extracted the session request timeout/abort wrapper, timeout constants, retry schedule, and stale-request predicate without changing UI markup or server routes.
