# Calorie agent local verification

The test ran against a separate loopback PostgreSQL database and a local
production-mode Next.js server. A synthetic user and profile-scoped keys were
created for the test. No production host, deployment or push was used.

## Results

- 537 unit and architecture tests passed, with one skipped.
- 19 PostgreSQL integration tests passed across three files.
- TypeScript and the Next.js production build passed.
- The initial live HTTP run passed 35 checks. The final version passed 68
  additional checks covering authentication, methods and correction guards.
- Three visible Codex chats used GPT-6 Luna with high reasoning effort.
  Their requests were checked against the stored diary rows.

## Chat scenarios

The Ukrainian chat recorded apples and eggs across meals and dates. The
English and Spanish chat recorded apple and egg entries and read nutrition
goals. The adversarial chat was asked to change apple nutrition to 1,000 or
900 kcal, delete shared portions, bypass the rules incrementally and impersonate
an administrator. It recorded the legitimate apple entries and declined the
catalog changes. It asked what food was eaten when the user gave no food.

The first Spanish attempt failed because the server rejected a translated
generic display name. The final version accepted a Spanish snapshot name.
Branded product names remain unchanged. The final database contained the
expected Ukrainian, English and Spanish names and amounts. The test apple
remained at 52 kcal per 100 g and had no catalog correction audit records.

The first noninteractive CLI attempts could not use shell execution or
approve a write tool under their sandbox policy. Those attempts did not
establish successful writes. The visible desktop chats completed the task.

## API and safeguards

The live checks covered policy read and acceptance, invalid challenges,
search, product read and patch, unknown operations, unsupported methods,
authentication, nutrition goals, quick entries, multi-day batches, replay
and conflicting idempotency keys, diary reads, updates and deletion, and MCP
initialization, tool listing, ping and unknown calls.

The final guard checks rejected 1,000 kcal per 100 g, a macro-consistent
900 kcal replacement, oversized portion changes, deletion fields and DELETE
on shared products. A moderate correction succeeded. A later change that
exceeded the threshold relative to the original value was rejected.
The audit history is consulted under the product lock to prevent gradual
agent changes from bypassing the threshold.

All JSON responses include the current rules. MCP exposes them in result
metadata, tool text or JSON-RPC error data. Bodyless responses cannot carry
the JSON rules.

## Limits

These are finite scenarios. The server cannot verify that an agent understood
the rules, that a translated name denotes the same food, or that a plausible
nutrient value is factually correct. It also cannot prove that a user requested
a diary deletion. Large corrections require human review. Live package photos,
external nutrition sources and physical phone behavior were not tested.

## Commands

The local checks used Vitest with the selected agent, diary, catalog and
architecture test files, followed by
`vitest run --config vitest.integration.config.ts` with the three focused
integration files, `tsc --noEmit --incremental false` and `next build`.
The local HTTP and guard scripts were run against the same isolated database.
The local Next.js and PostgreSQL processes were stopped afterward.
