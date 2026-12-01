INSERT INTO public."User" ("id", "name", "email", "emailVerified", "createdAt", "updatedAt") VALUES
  ('phase1-upgrade-user-a', 'Rehearsal User A', 'rehearsal-a@example.invalid', TRUE, TIMESTAMPTZ '2026-01-01 00:00:00+00', TIMESTAMPTZ '2026-01-01 00:00:00+00'),
  ('phase1-upgrade-user-b', 'Rehearsal User B', 'rehearsal-b@example.invalid', TRUE, TIMESTAMPTZ '2026-01-01 00:00:00+00', TIMESTAMPTZ '2026-01-01 00:00:00+00');

INSERT INTO public."Profile" ("id", "userId", "sex", "dateOfBirth", "heightCm", "createdAt", "updatedAt") VALUES
  (1, NULL, 'female', DATE '1990-01-01', 170.00, TIMESTAMPTZ '2026-01-01 00:00:00+00', TIMESTAMPTZ '2026-01-01 00:00:00+00'),
  (2, 'phase1-upgrade-user-a', NULL, NULL, NULL, TIMESTAMPTZ '2026-01-01 00:00:00+00', TIMESTAMPTZ '2026-01-01 00:00:00+00'),
  (3, 'phase1-upgrade-user-b', NULL, NULL, NULL, TIMESTAMPTZ '2026-01-01 00:00:00+00', TIMESTAMPTZ '2026-01-01 00:00:00+00');
SELECT setval(pg_get_serial_sequence('public."Profile"', 'id'), 3, TRUE);

INSERT INTO public."PhysiologyV7Lifecycle" (
  "profileId", "staleFromDate", "invalidationGeneration", "currentThroughDate",
  "productionPublishedGeneration", "unifiedPublishedGeneration", "stateVersion",
  "sourceNormalizationVersion", "dailyRuntimeVersion", "rangeRebuildVersion", "rebuildServiceVersion",
  "createdAt", "updatedAt"
) VALUES
  (1, NULL, 4, '2097-02-28', 4, 4, 'bodycast-physiology-v7-state-v3', 'bodycast-v7-source-normalization-1',
    'bodycast-physiology-daily-runtime-v7-1', 'bodycast-physiology-range-rebuild-v7-1', 'bodycast-physiology-v7-rebuild-service-1',
    TIMESTAMPTZ '2026-01-01 00:00:00+00', TIMESTAMPTZ '2026-01-01 00:00:00+00'),
  (2, NULL, 4, '2098-02-28', 4, 4, 'bodycast-physiology-v7-state-v3', 'bodycast-v7-source-normalization-1',
    'bodycast-physiology-daily-runtime-v7-1', 'bodycast-physiology-range-rebuild-v7-1', 'bodycast-physiology-v7-rebuild-service-1',
    TIMESTAMPTZ '2026-01-01 00:00:00+00', TIMESTAMPTZ '2026-01-01 00:00:00+00'),
  (3, NULL, 4, '2098-03-31', 4, 4, 'bodycast-physiology-v7-state-v3', 'bodycast-v7-source-normalization-1',
    'bodycast-physiology-daily-runtime-v7-1', 'bodycast-physiology-range-rebuild-v7-1', 'bodycast-physiology-v7-rebuild-service-1',
    TIMESTAMPTZ '2026-01-01 00:00:00+00', TIMESTAMPTZ '2026-01-01 00:00:00+00');

INSERT INTO public."DailyHealthData" ("id", "profileId", "date", "rawPayload", "createdAt", "updatedAt") VALUES
  (991003, 1, '2097-02-01', '{"fixture":"populated-migration","raw":"preserve-profile-1"}'::jsonb, TIMESTAMP '2026-01-01 00:00:00', TIMESTAMP '2026-01-01 00:00:00'),
  (991004, 2, '2098-02-03', '{"fixture":"populated-migration","raw":"preserve-profile-2"}'::jsonb, TIMESTAMP '2026-01-01 00:00:00', TIMESTAMP '2026-01-01 00:00:00'),
  (991005, 3, '2098-03-04', '{"fixture":"populated-migration","raw":"preserve-profile-3"}'::jsonb, TIMESTAMP '2026-01-01 00:00:00', TIMESTAMP '2026-01-01 00:00:00');
SELECT setval(pg_get_serial_sequence('public."DailyHealthData"', 'id'), 991005, TRUE);

INSERT INTO public."PhysiologyV7DailyResult" (
  "id", "profileId", "date", "sourceFingerprint", "priorStateFingerprint", "resultFingerprint",
  "stateVersion", "dailyRuntimeVersion", "rangeRebuildVersion", "rebuildServiceVersion",
  "sourceNormalizationVersion", "result", "computedAt", "createdAt", "updatedAt"
) VALUES
  (991000, 1, '2097-02-01', repeat('7', 64), repeat('8', 64), repeat('9', 64),
    'bodycast-physiology-v7-state-v3', 'bodycast-physiology-daily-runtime-v7-1',
    'bodycast-physiology-range-rebuild-v7-1', 'bodycast-physiology-v7-rebuild-service-1',
    'bodycast-v7-source-normalization-1', '{"fixture":"profile-one"}'::jsonb,
    TIMESTAMPTZ '2026-01-01 00:00:00+00', TIMESTAMPTZ '2026-01-01 00:00:00+00', TIMESTAMPTZ '2026-01-01 00:00:00+00'),
  (991001, 2, '2098-02-03', repeat('a', 64), repeat('b', 64), repeat('c', 64),
    'bodycast-physiology-v7-state-v3', 'bodycast-physiology-daily-runtime-v7-1',
    'bodycast-physiology-range-rebuild-v7-1', 'bodycast-physiology-v7-rebuild-service-1',
    'bodycast-v7-source-normalization-1', '{"fixture":"profile-two"}'::jsonb,
    TIMESTAMPTZ '2026-01-01 00:00:00+00', TIMESTAMPTZ '2026-01-01 00:00:00+00', TIMESTAMPTZ '2026-01-01 00:00:00+00'),
  (991002, 3, '2098-03-04', repeat('1', 64), repeat('2', 64), repeat('3', 64),
    'bodycast-physiology-v7-state-v3', 'bodycast-physiology-daily-runtime-v7-1',
    'bodycast-physiology-range-rebuild-v7-1', 'bodycast-physiology-v7-rebuild-service-1',
    'bodycast-v7-source-normalization-1', '{"fixture":"profile-three"}'::jsonb,
    TIMESTAMPTZ '2026-01-01 00:00:00+00', TIMESTAMPTZ '2026-01-01 00:00:00+00', TIMESTAMPTZ '2026-01-01 00:00:00+00');
SELECT setval(pg_get_serial_sequence('public."PhysiologyV7DailyResult"', 'id'), 991002, TRUE);

-- The frozen pre-upgrade baseline routes daily-source inserts through profile 1.
-- Normalize only these synthetic lifecycle rows so the upgrade migration starts
-- from the same intended generation for each fixture profile.
UPDATE public."PhysiologyV7Lifecycle"
SET "staleFromDate" = NULL,
    "invalidationGeneration" = 4,
    "currentThroughDate" = CASE "profileId"
      WHEN 1 THEN '2097-02-28'
      WHEN 2 THEN '2098-02-28'
      WHEN 3 THEN '2098-03-31'
    END,
    "updatedAt" = TIMESTAMPTZ '2026-01-01 00:00:00+00'
WHERE "profileId" IN (1, 2, 3);

