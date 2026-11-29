--
-- PostgreSQL database dump
--

\restrict cfac986e3a555c913b2268a57abcb5b2e3a294326104542c847543ed96806588

-- Dumped from database version 17.11
-- Dumped by pg_dump version 17.11

SET statement_timeout = 0;
SET lock_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
SET transaction_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;

--
-- Name: StrengthAccountingOperationStatus; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."StrengthAccountingOperationStatus" AS ENUM (
    'PENDING',
    'COMPLETED',
    'RETRYABLE'
);


--
-- Name: physiology_v7_daily_source_trigger(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.physiology_v7_daily_source_trigger() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE affected VARCHAR(10);
BEGIN
  affected := CASE
    WHEN TG_OP = 'INSERT' THEN NEW."date"
    WHEN TG_OP = 'DELETE' THEN OLD."date"
    ELSE LEAST(NEW."date", OLD."date")
  END;
  PERFORM physiology_v7_invalidate(1, affected);
  RETURN COALESCE(NEW, OLD);
END;
$$;


--
-- Name: physiology_v7_invalidate(integer, character varying); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.physiology_v7_invalidate(p_profile_id integer, p_date character varying) RETURNS void
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF p_date IS NULL THEN RETURN; END IF;
  INSERT INTO "PhysiologyV7Lifecycle" (
    "profileId", "staleFromDate", "invalidationGeneration",
    "stateVersion", "sourceNormalizationVersion", "dailyRuntimeVersion",
    "rangeRebuildVersion", "rebuildServiceVersion", "updatedAt"
  ) VALUES (
    p_profile_id, p_date, 1,
    'bodycast-physiology-v7-state-v3', 'bodycast-v7-source-normalization-1',
    'bodycast-physiology-daily-runtime-v7-1', 'bodycast-physiology-range-rebuild-v7-1',
    'bodycast-physiology-v7-rebuild-service-1', CURRENT_TIMESTAMP
  ) ON CONFLICT ("profileId") DO UPDATE SET
    "staleFromDate" = CASE
      WHEN "PhysiologyV7Lifecycle"."staleFromDate" IS NULL THEN EXCLUDED."staleFromDate"
      ELSE LEAST("PhysiologyV7Lifecycle"."staleFromDate", EXCLUDED."staleFromDate")
    END,
    "currentThroughDate" = CASE
      WHEN "PhysiologyV7Lifecycle"."currentThroughDate" >= EXCLUDED."staleFromDate"
        THEN to_char((EXCLUDED."staleFromDate"::date - INTERVAL '1 day'), 'YYYY-MM-DD')
      ELSE "PhysiologyV7Lifecycle"."currentThroughDate"
    END,
    "invalidationGeneration" = "PhysiologyV7Lifecycle"."invalidationGeneration" + 1,
    "updatedAt" = CURRENT_TIMESTAMP;
END;
$$;


--
-- Name: physiology_v7_matched_workout_delete_trigger(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.physiology_v7_matched_workout_delete_trigger() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
  pid INTEGER;
  affected VARCHAR(10);
BEGIN
  FOR pid IN
    SELECT DISTINCT s."profileId"
    FROM "StrengthDiarySession" s
    WHERE s."matchedWorkoutId" = OLD."id" AND s."status" = 'COMPLETED'
  LOOP
    affected := physiology_v7_model_date(pid, OLD."startAt" AT TIME ZONE 'UTC');
    PERFORM physiology_v7_invalidate(pid, affected);
  END LOOP;
  RETURN OLD;
END;
$$;


--
-- Name: physiology_v7_matched_workout_source_trigger(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.physiology_v7_matched_workout_source_trigger() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
  pid INTEGER;
  old_date VARCHAR(10);
  new_date VARCHAR(10);
  affected VARCHAR(10);
BEGIN
  IF OLD."startAt" IS NOT DISTINCT FROM NEW."startAt" THEN
    RETURN NEW;
  END IF;

  FOR pid IN
    SELECT DISTINCT s."profileId"
    FROM "StrengthDiarySession" s
    WHERE s."matchedWorkoutId" = OLD."id" AND s."status" = 'COMPLETED'
  LOOP
    old_date := physiology_v7_model_date(pid, OLD."startAt" AT TIME ZONE 'UTC');
    new_date := physiology_v7_model_date(pid, NEW."startAt" AT TIME ZONE 'UTC');
    affected := CASE
      WHEN old_date IS NULL THEN new_date
      WHEN new_date IS NULL THEN old_date
      ELSE LEAST(old_date, new_date)
    END;
    PERFORM physiology_v7_invalidate(pid, affected);
  END LOOP;
  RETURN NEW;
END;
$$;


--
-- Name: physiology_v7_model_date(integer, timestamp with time zone); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.physiology_v7_model_date(p_profile_id integer, p_event_at timestamp with time zone) RETURNS character varying
    LANGUAGE plpgsql STABLE
    AS $$
DECLARE
  affected VARCHAR(10);
  active_count INTEGER;
  active_start TIMESTAMPTZ;
  active_is_last BOOLEAN;
  invalid_boundary_count INTEGER;
  final_episode_active BOOLEAN;
  final_episode_start TIMESTAMPTZ;
  final_episode_end TIMESTAMPTZ;
BEGIN
  IF p_event_at IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT COUNT(*) INTO invalid_boundary_count
  FROM "ModelEpisode" e
  WHERE e."profileId" = p_profile_id
    AND to_char(
      (e."startDate"::timestamp AT TIME ZONE e."timezone") AT TIME ZONE e."timezone",
      'YYYY-MM-DD HH24:MI:SS'
    ) <> e."startDate" || ' 00:00:00';
  IF invalid_boundary_count > 0 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'ModelEpisode start boundary does not round-trip in its timezone';
  END IF;

  SELECT COUNT(*) INTO active_count FROM "ModelEpisode" WHERE "profileId" = p_profile_id AND "active";
  IF active_count > 1 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'ModelEpisode active partition is ambiguous';
  END IF;

  SELECT "startDate"::timestamp AT TIME ZONE "timezone" INTO active_start
  FROM "ModelEpisode" WHERE "profileId" = p_profile_id AND "active";

  WITH effective_boundaries AS (
    SELECT e."id", e."active", e."deactivatedAt",
      e."startDate"::timestamp AT TIME ZONE e."timezone" AS "startInstant"
    FROM "ModelEpisode" e
    WHERE e."profileId" = p_profile_id
      AND (e."active" OR active_start IS NULL
        OR e."startDate"::timestamp AT TIME ZONE e."timezone" <= active_start)
  ), ordered_boundaries AS (
    SELECT *,
      LEAD("startInstant") OVER (ORDER BY "startInstant" ASC, "id" ASC) AS "nextStartInstant",
      ROW_NUMBER() OVER (ORDER BY "startInstant" DESC, "id" DESC) AS reverse_position
    FROM effective_boundaries
  )
  SELECT "active", "startInstant", "deactivatedAt"
  INTO final_episode_active, final_episode_start, final_episode_end
  FROM ordered_boundaries WHERE reverse_position = 1;

  IF final_episode_active IS FALSE
      AND (final_episode_end IS NULL OR final_episode_end <= final_episode_start) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Last inactive ModelEpisode has no valid upper boundary';
  END IF;

  SELECT "active" INTO active_is_last
  FROM (
    SELECT e."active", ROW_NUMBER() OVER (
      ORDER BY e."startDate"::timestamp AT TIME ZONE e."timezone" DESC, e."id" DESC
    ) AS reverse_position
    FROM "ModelEpisode" e
    WHERE e."profileId" = p_profile_id
      AND (e."active" OR active_start IS NULL
        OR e."startDate"::timestamp AT TIME ZONE e."timezone" <= active_start)
  ) effective
  WHERE reverse_position = 1;
  IF active_start IS NOT NULL AND active_is_last IS DISTINCT FROM TRUE THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Active ModelEpisode partition is ambiguous';
  END IF;

  WITH episode_boundaries AS (
    SELECT
      e."id",
      e."startDate",
      e."timezone",
      e."active",
      e."deactivatedAt",
      e."startDate"::timestamp AT TIME ZONE e."timezone" AS "startInstant"
    FROM "ModelEpisode" e
    WHERE e."profileId" = p_profile_id
  ), effective_boundaries AS (
    SELECT * FROM episode_boundaries
    WHERE "active" OR active_start IS NULL OR "startInstant" <= active_start
  ), ordered_boundaries AS (
    SELECT *, LEAD("startInstant") OVER (ORDER BY "startInstant" ASC, "id" ASC) AS "nextStartInstant"
    FROM effective_boundaries
  )
  SELECT to_char(p_event_at AT TIME ZONE "timezone", 'YYYY-MM-DD') INTO affected
  FROM ordered_boundaries
  WHERE p_event_at >= "startInstant"
    AND ("nextStartInstant" IS NOT NULL AND p_event_at < "nextStartInstant"
      OR "nextStartInstant" IS NULL AND ("active" OR p_event_at < "deactivatedAt"))
    AND to_char(p_event_at AT TIME ZONE "timezone", 'YYYY-MM-DD') >= "startDate"
  ORDER BY "startInstant" DESC, "id" DESC
  LIMIT 1;

  IF affected IS NULL THEN
    affected := to_char(p_event_at AT TIME ZONE 'Europe/Bratislava', 'YYYY-MM-DD');
  END IF;
  RETURN affected;
END;
$$;


--
-- Name: physiology_v7_session_child_source_trigger(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.physiology_v7_session_child_source_trigger() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
  old_sid INTEGER;
  new_sid INTEGER;
  candidate_sid INTEGER;
  affected VARCHAR(10);
  pid INTEGER;
  session_status VARCHAR(20);
BEGIN
  IF TG_TABLE_NAME = 'StrengthSessionExercise' THEN
    IF TG_OP <> 'INSERT' THEN old_sid := OLD."sessionId"; END IF;
    IF TG_OP <> 'DELETE' THEN new_sid := NEW."sessionId"; END IF;
  ELSE
    IF TG_OP <> 'INSERT' THEN
      SELECT "sessionId" INTO old_sid FROM "StrengthSessionExercise"
      WHERE "id" = OLD."sessionExerciseId";
    END IF;
    IF TG_OP <> 'DELETE' THEN
      SELECT "sessionId" INTO new_sid FROM "StrengthSessionExercise"
      WHERE "id" = NEW."sessionExerciseId";
    END IF;
  END IF;
  -- An UPDATE can move an exercise/set between sessions. Both the old and new
  -- completed source may have changed, so fence every distinct parent.
  FOR candidate_sid IN
    SELECT DISTINCT candidate
    FROM unnest(ARRAY[old_sid, new_sid]) AS candidates(candidate)
    WHERE candidate IS NOT NULL
  LOOP
    SELECT "profileId", "status" INTO pid, session_status
    FROM "StrengthDiarySession" WHERE "id" = candidate_sid;
    IF session_status = 'COMPLETED' THEN
      affected := physiology_v7_training_date(candidate_sid);
      PERFORM physiology_v7_invalidate(COALESCE(pid, 1), affected);
    END IF;
  END LOOP;
  RETURN COALESCE(NEW, OLD);
END;
$$;


--
-- Name: physiology_v7_session_source_trigger(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.physiology_v7_session_source_trigger() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
  old_date VARCHAR(10);
  new_date VARCHAR(10);
  affected VARCHAR(10);
  pid INTEGER;
  old_completed BOOLEAN := false;
  new_completed BOOLEAN := false;
BEGIN
  IF TG_OP <> 'INSERT' THEN old_completed := OLD."status" = 'COMPLETED'; END IF;
  IF TG_OP <> 'DELETE' THEN new_completed := NEW."status" = 'COMPLETED'; END IF;
  IF NOT old_completed AND NOT new_completed THEN RETURN COALESCE(NEW, OLD); END IF;

  pid := COALESCE(NEW."profileId", OLD."profileId", 1);
  IF old_completed AND TG_OP <> 'INSERT' THEN
    IF TG_OP = 'UPDATE'
        AND OLD."matchedWorkoutId" IS NOT NULL
        AND NEW."matchedWorkoutId" IS NULL
        AND NOT EXISTS (SELECT 1 FROM "Workout" WHERE "id" = OLD."matchedWorkoutId") THEN
      -- The FK-driven SET NULL after Workout deletion has already been fenced
      -- by Workout's BEFORE DELETE trigger; the old row no longer exists here.
      old_date := NULL;
    ELSE
      old_date := physiology_v7_training_model_date(
        OLD."profileId", OLD."matchedWorkoutId", OLD."effectiveAccountingAt", OLD."webStartedAt", OLD."createdAt"
      );
    END IF;
  END IF;
  IF new_completed AND TG_OP <> 'DELETE' THEN
    new_date := physiology_v7_training_model_date(
      NEW."profileId", NEW."matchedWorkoutId", NEW."effectiveAccountingAt", NEW."webStartedAt", NEW."createdAt"
    );
  END IF;
  affected := CASE WHEN old_date IS NULL THEN new_date WHEN new_date IS NULL THEN old_date ELSE LEAST(old_date, new_date) END;
  PERFORM physiology_v7_invalidate(pid, affected);
  RETURN COALESCE(NEW, OLD);
END;
$$;


--
-- Name: physiology_v7_training_date(integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.physiology_v7_training_date(p_session_id integer) RETURNS character varying
    LANGUAGE plpgsql STABLE
    AS $$
DECLARE
  affected VARCHAR(10);
BEGIN
  SELECT physiology_v7_training_model_date(
    s."profileId", s."matchedWorkoutId", s."effectiveAccountingAt", s."webStartedAt", s."createdAt"
  ) INTO affected
  FROM "StrengthDiarySession" s
  WHERE s."id" = p_session_id;
  RETURN affected;
END;
$$;


--
-- Name: physiology_v7_training_model_date(integer, integer, timestamp with time zone, timestamp with time zone, timestamp with time zone); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.physiology_v7_training_model_date(p_profile_id integer, p_matched_workout_id integer, p_effective_accounting_at timestamp with time zone, p_web_started_at timestamp with time zone, p_created_at timestamp with time zone) RETURNS character varying
    LANGUAGE plpgsql STABLE
    AS $$
DECLARE
  event_at TIMESTAMPTZ;
  workout_date VARCHAR(10);
  event_date VARCHAR(10);
BEGIN
  IF p_matched_workout_id IS NOT NULL THEN
    SELECT d."date", w."startAt" AT TIME ZONE 'UTC'
    INTO workout_date, event_at
    FROM "Workout" w
    JOIN "DailyHealthData" d ON d."id" = w."dailyHealthDataId"
    WHERE w."id" = p_matched_workout_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION USING ERRCODE = '23503', MESSAGE = 'Matched workout or its daily source row is missing';
    END IF;
    event_date := physiology_v7_model_date(p_profile_id, event_at);
    RETURN CASE
      WHEN workout_date IS NULL THEN event_date
      WHEN event_date IS NULL THEN workout_date
      ELSE LEAST(workout_date, event_date)
    END;
  END IF;

  event_at := COALESCE(event_at, p_effective_accounting_at, p_web_started_at, p_created_at);
  RETURN physiology_v7_model_date(p_profile_id, event_at);
END;
$$;


--
-- Name: physiology_v7_workout_date(integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.physiology_v7_workout_date(p_workout_id integer) RETURNS character varying
    LANGUAGE plpgsql
    AS $$
DECLARE affected VARCHAR(10);
BEGIN
  SELECT d."date" INTO affected FROM "Workout" w
  JOIN "DailyHealthData" d ON d."id" = w."dailyHealthDataId"
  WHERE w."id" = p_workout_id;
  RETURN affected;
END;
$$;


--
-- Name: physiology_v7_workout_source_trigger(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.physiology_v7_workout_source_trigger() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE old_date VARCHAR(10); new_date VARCHAR(10); affected VARCHAR(10);
BEGIN
  IF TG_OP <> 'INSERT' THEN
    SELECT "date" INTO old_date FROM "DailyHealthData" WHERE "id" = OLD."dailyHealthDataId";
  END IF;
  IF TG_OP <> 'DELETE' THEN
    SELECT "date" INTO new_date FROM "DailyHealthData" WHERE "id" = NEW."dailyHealthDataId";
  END IF;
  affected := CASE WHEN old_date IS NULL THEN new_date WHEN new_date IS NULL THEN old_date ELSE LEAST(old_date, new_date) END;
  PERFORM physiology_v7_invalidate(1, affected);
  RETURN COALESCE(NEW, OLD);
END;
$$;


SET default_tablespace = '';

SET default_table_access_method = heap;

--
-- Name: Account; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."Account" (
    id character varying(36) NOT NULL,
    "accountId" character varying(255) NOT NULL,
    "providerId" character varying(100) NOT NULL,
    "userId" character varying(36) NOT NULL,
    "accessToken" text,
    "refreshToken" text,
    "idToken" text,
    "accessTokenExpiresAt" timestamp(3) without time zone,
    "refreshTokenExpiresAt" timestamp(3) without time zone,
    scope text,
    password text,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL
);


--
-- Name: ActivationRollbackEntry; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."ActivationRollbackEntry" (
    id integer NOT NULL,
    "generationId" character varying(80) NOT NULL,
    "recordKind" character varying(40) NOT NULL,
    "recordId" integer NOT NULL,
    field character varying(80) NOT NULL,
    "previousValue" jsonb NOT NULL,
    "newValue" jsonb NOT NULL,
    "sourceRevision" character varying(80),
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "profileId" integer NOT NULL
);


--
-- Name: ActivationRollbackEntry_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public."ActivationRollbackEntry_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: ActivationRollbackEntry_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public."ActivationRollbackEntry_id_seq" OWNED BY public."ActivationRollbackEntry".id;


--
-- Name: ActiveEnergyCandidate; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."ActiveEnergyCandidate" (
    id integer NOT NULL,
    "eventId" integer NOT NULL,
    source character varying(40) NOT NULL,
    "sourceIdentity" character varying(180) NOT NULL,
    "sourceFingerprint" character varying(64) NOT NULL,
    availability character varying(20) NOT NULL,
    "valueKcal" double precision,
    provenance jsonb NOT NULL,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "profileId" integer NOT NULL,
    CONSTRAINT "ActiveEnergyCandidate_availability_value_check" CHECK (((((availability)::text = 'available'::text) AND ("valueKcal" IS NOT NULL) AND ("valueKcal" >= (0)::double precision) AND ("valueKcal" < 'Infinity'::double precision)) OR (((availability)::text = 'unavailable'::text) AND ("valueKcal" IS NULL)))),
    CONSTRAINT "ActiveEnergyCandidate_fingerprint_hex" CHECK ((("sourceFingerprint")::text ~ '^[0-9a-f]{64}$'::text))
);


--
-- Name: ActiveEnergyCandidate_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public."ActiveEnergyCandidate_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: ActiveEnergyCandidate_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public."ActiveEnergyCandidate_id_seq" OWNED BY public."ActiveEnergyCandidate".id;


--
-- Name: ActiveEnergyCanonicalEvent; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."ActiveEnergyCanonicalEvent" (
    id integer NOT NULL,
    "profileId" integer NOT NULL,
    "logicalEventKey" character varying(180) NOT NULL,
    "eventKind" character varying(32) NOT NULL,
    "occurrenceAt" timestamp(3) with time zone NOT NULL,
    "modelDate" character varying(10) NOT NULL,
    "modelTimeZone" character varying(100) NOT NULL,
    "inputFingerprint" character varying(64) NOT NULL,
    "resolutionRevision" integer DEFAULT 0 NOT NULL,
    "isStale" boolean DEFAULT true NOT NULL,
    "supersededByEventId" integer,
    "currentResolutionFingerprint" character varying(64),
    "currentSource" character varying(40),
    "currentKcal" double precision,
    "currentProvenance" jsonb,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) with time zone NOT NULL,
    CONSTRAINT "ActiveEnergyCanonicalEvent_current_kcal_nonnegative" CHECK ((("currentKcal" IS NULL) OR (("currentKcal" >= (0)::double precision) AND ("currentKcal" < 'Infinity'::double precision)))),
    CONSTRAINT "ActiveEnergyCanonicalEvent_fingerprints_hex" CHECK (((("inputFingerprint")::text ~ '^[0-9a-f]{64}$'::text) AND (("currentResolutionFingerprint" IS NULL) OR (("currentResolutionFingerprint")::text ~ '^[0-9a-f]{64}$'::text)))),
    CONSTRAINT "ActiveEnergyCanonicalEvent_revisions_nonnegative" CHECK (("resolutionRevision" >= 0))
);


--
-- Name: ActiveEnergyCanonicalEvent_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public."ActiveEnergyCanonicalEvent_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: ActiveEnergyCanonicalEvent_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public."ActiveEnergyCanonicalEvent_id_seq" OWNED BY public."ActiveEnergyCanonicalEvent".id;


--
-- Name: ActiveEnergyEventAlias; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."ActiveEnergyEventAlias" (
    id integer NOT NULL,
    "profileId" integer NOT NULL,
    "sourceType" character varying(32) NOT NULL,
    "sourceId" character varying(120) NOT NULL,
    "eventId" integer NOT NULL,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "workoutId" integer
);


--
-- Name: ActiveEnergyEventAlias_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public."ActiveEnergyEventAlias_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: ActiveEnergyEventAlias_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public."ActiveEnergyEventAlias_id_seq" OWNED BY public."ActiveEnergyEventAlias".id;


--
-- Name: ActiveEnergyResolutionRevision; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."ActiveEnergyResolutionRevision" (
    id integer NOT NULL,
    "eventId" integer NOT NULL,
    revision integer NOT NULL,
    "resolutionFingerprint" character varying(64) NOT NULL,
    source character varying(40) NOT NULL,
    "valueKcal" double precision,
    provenance jsonb NOT NULL,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "profileId" integer NOT NULL,
    CONSTRAINT "ActiveEnergyResolutionRevision_fingerprint_hex" CHECK ((("resolutionFingerprint")::text ~ '^[0-9a-f]{64}$'::text)),
    CONSTRAINT "ActiveEnergyResolutionRevision_revision_positive" CHECK ((revision > 0)),
    CONSTRAINT "ActiveEnergyResolutionRevision_value_check" CHECK ((("valueKcal" IS NULL) OR (("valueKcal" >= (0)::double precision) AND ("valueKcal" < 'Infinity'::double precision))))
);


--
-- Name: ActiveEnergyResolutionRevision_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public."ActiveEnergyResolutionRevision_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: ActiveEnergyResolutionRevision_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public."ActiveEnergyResolutionRevision_id_seq" OWNED BY public."ActiveEnergyResolutionRevision".id;


--
-- Name: AuthRateLimitBucket; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."AuthRateLimitBucket" (
    "bucketKey" character varying(64) NOT NULL,
    "hitCount" integer DEFAULT 0 NOT NULL,
    "windowStart" bigint NOT NULL
);


--
-- Name: DailyHealthData; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."DailyHealthData" (
    id integer NOT NULL,
    date character varying(10) NOT NULL,
    "weightKg" double precision,
    "caloriesKcal" double precision,
    "proteinG" double precision,
    "fatG" double precision,
    "carbsG" double precision,
    steps integer,
    "activeEnergyKcal" double precision,
    "rawPayload" jsonb NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL,
    "bodyFatPercent" numeric(10,4),
    "averageWalkingSpeedKmh" numeric(10,4),
    "walkingDistanceKm" numeric(10,4),
    "strengthTrainingMinutes" numeric(10,4),
    "workoutFeedObserved" boolean,
    "profileId" integer NOT NULL,
    CONSTRAINT "DailyHealthData_date_format_check" CHECK ((((date)::text ~ '^\d{4}-\d{2}-\d{2}$'::text) AND (to_char((to_date((date)::text, 'YYYY-MM-DD'::text))::timestamp with time zone, 'YYYY-MM-DD'::text) = (date)::text)))
);


--
-- Name: DailyHealthData_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public."DailyHealthData_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: DailyHealthData_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public."DailyHealthData_id_seq" OWNED BY public."DailyHealthData".id;


--
-- Name: DailyModelState; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."DailyModelState" (
    id integer NOT NULL,
    "episodeId" integer NOT NULL,
    date character varying(10) NOT NULL,
    status character varying(20) NOT NULL,
    "sourceQuality" jsonb NOT NULL,
    "missingFields" jsonb NOT NULL,
    "modelVersion" character varying(100) NOT NULL,
    "startWeightKg" double precision,
    "endWeightKg" double precision,
    "fatMassKg" double precision,
    "leanTissueKg" double precision,
    "glycogenKg" double precision,
    "extracellularFluidDeviationLiters" double precision,
    "dynamicRmrKcalPerDay" double precision,
    "tefKcalPerDay" double precision,
    "activityKcalPerDay" double precision,
    "adaptiveThermogenesisKcalPerDay" double precision,
    "energyIntakeKcal" double precision,
    "energyExpenditureKcal" double precision,
    "energyBalanceKcal" double precision,
    "deltaFatKg" double precision,
    "deltaLeanTissueKg" double precision,
    "deltaGlycogenKg" double precision,
    "filteredWeightKg" double precision,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) with time zone NOT NULL,
    "dataQuality" character varying(20) DEFAULT 'observed'::character varying NOT NULL,
    "nutritionSource" character varying(30) DEFAULT 'observed'::character varying NOT NULL,
    "nutritionImputationMethod" character varying(50),
    "nutritionReferenceDayCount" integer DEFAULT 0 NOT NULL,
    "nutritionGapLength" integer DEFAULT 0 NOT NULL,
    "nutritionImputationDiagnostics" jsonb DEFAULT '{}'::jsonb NOT NULL,
    "weightFilterVarianceKg2" double precision,
    CONSTRAINT "DailyModelState_data_quality_check" CHECK ((("dataQuality")::text = ANY ((ARRAY['observed'::character varying, 'estimated'::character varying, 'incomplete'::character varying, 'blocked'::character varying])::text[]))),
    CONSTRAINT "DailyModelState_date_check" CHECK ((((date)::text ~ '^\d{4}-\d{2}-\d{2}$'::text) AND (to_char((to_date((date)::text, 'YYYY-MM-DD'::text))::timestamp with time zone, 'YYYY-MM-DD'::text) = (date)::text))),
    CONSTRAINT "DailyModelState_nutrition_provenance_check" CHECK ((("nutritionReferenceDayCount" >= 0) AND ("nutritionGapLength" >= 0) AND (((("nutritionSource")::text = 'observed'::text) AND ("nutritionImputationMethod" IS NULL) AND ("nutritionReferenceDayCount" = 0) AND ("nutritionGapLength" = 0)) OR ((("nutritionSource")::text = ANY ((ARRAY['imputed-local'::character varying, 'imputed-fallback'::character varying])::text[])) AND ("nutritionImputationMethod" IS NOT NULL) AND ("nutritionReferenceDayCount" > 0) AND ("nutritionGapLength" > 0)) OR ((("nutritionSource")::text = 'missing'::text) AND ("nutritionImputationMethod" IS NULL))))),
    CONSTRAINT "DailyModelState_nutrition_source_check" CHECK ((("nutritionSource")::text = ANY ((ARRAY['observed'::character varying, 'imputed-local'::character varying, 'imputed-fallback'::character varying, 'missing'::character varying])::text[]))),
    CONSTRAINT "DailyModelState_status_check" CHECK (((status)::text = ANY ((ARRAY['complete'::character varying, 'incomplete'::character varying, 'blocked'::character varying])::text[])))
);


--
-- Name: DailyModelState_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public."DailyModelState_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: DailyModelState_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public."DailyModelState_id_seq" OWNED BY public."DailyModelState".id;


--
-- Name: ExerciseCatalog; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."ExerciseCatalog" (
    id integer NOT NULL,
    "profileId" integer NOT NULL,
    name character varying(200) NOT NULL,
    "isActive" boolean DEFAULT true NOT NULL,
    "archivedAt" timestamp(3) with time zone,
    "muscleMapping" jsonb,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) with time zone NOT NULL,
    "stableKey" character varying(80),
    "currentLoadAccountingConfigId" integer
);


--
-- Name: ExerciseCatalog_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public."ExerciseCatalog_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: ExerciseCatalog_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public."ExerciseCatalog_id_seq" OWNED BY public."ExerciseCatalog".id;


--
-- Name: ExerciseLoadConfiguration; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."ExerciseLoadConfiguration" (
    id integer NOT NULL,
    "exerciseCatalogId" integer NOT NULL,
    "configVersion" character varying(80) NOT NULL,
    configuration jsonb NOT NULL,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "profileId" integer NOT NULL
);


--
-- Name: ExerciseLoadConfiguration_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public."ExerciseLoadConfiguration_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: ExerciseLoadConfiguration_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public."ExerciseLoadConfiguration_id_seq" OWNED BY public."ExerciseLoadConfiguration".id;


--
-- Name: ExperimentalCessationDetrainingShadow; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."ExperimentalCessationDetrainingShadow" (
    id integer NOT NULL,
    "profileId" integer NOT NULL,
    date character varying(10) NOT NULL,
    "sourceFingerprint" character varying(64) NOT NULL,
    "modelRevision" character varying(100) NOT NULL,
    features jsonb NOT NULL,
    result jsonb NOT NULL,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) with time zone NOT NULL,
    "modelEpisodeId" integer,
    "isStale" boolean DEFAULT false NOT NULL
);


--
-- Name: ExperimentalCessationDetrainingShadow_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public."ExperimentalCessationDetrainingShadow_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: ExperimentalCessationDetrainingShadow_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public."ExperimentalCessationDetrainingShadow_id_seq" OWNED BY public."ExperimentalCessationDetrainingShadow".id;


--
-- Name: ExperimentalFatWeightUncertaintyShadow; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."ExperimentalFatWeightUncertaintyShadow" (
    id integer NOT NULL,
    "profileId" integer NOT NULL,
    date character varying(10) NOT NULL,
    "sourceFingerprint" character varying(64) NOT NULL,
    "modelRevision" character varying(100) NOT NULL,
    features jsonb NOT NULL,
    result jsonb NOT NULL,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) with time zone NOT NULL
);


--
-- Name: ExperimentalFatWeightUncertaintyShadow_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public."ExperimentalFatWeightUncertaintyShadow_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: ExperimentalFatWeightUncertaintyShadow_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public."ExperimentalFatWeightUncertaintyShadow_id_seq" OWNED BY public."ExperimentalFatWeightUncertaintyShadow".id;


--
-- Name: ExperimentalFfmRetentionShadow; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."ExperimentalFfmRetentionShadow" (
    id integer NOT NULL,
    "profileId" integer NOT NULL,
    date character varying(10) NOT NULL,
    "sourceFingerprint" character varying(64) NOT NULL,
    "modelRevision" character varying(100) NOT NULL,
    features jsonb NOT NULL,
    result jsonb NOT NULL,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) with time zone NOT NULL
);


--
-- Name: ExperimentalFfmRetentionShadow_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public."ExperimentalFfmRetentionShadow_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: ExperimentalFfmRetentionShadow_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public."ExperimentalFfmRetentionShadow_id_seq" OWNED BY public."ExperimentalFfmRetentionShadow".id;


--
-- Name: ExperimentalGlycogenAssociatedWaterShadow; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."ExperimentalGlycogenAssociatedWaterShadow" (
    id integer NOT NULL,
    "profileId" integer NOT NULL,
    date character varying(10) NOT NULL,
    "sourceFingerprint" character varying(64) NOT NULL,
    "modelRevision" character varying(100) NOT NULL,
    features jsonb NOT NULL,
    result jsonb NOT NULL,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) with time zone NOT NULL
);


--
-- Name: ExperimentalGlycogenAssociatedWaterShadow_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public."ExperimentalGlycogenAssociatedWaterShadow_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: ExperimentalGlycogenAssociatedWaterShadow_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public."ExperimentalGlycogenAssociatedWaterShadow_id_seq" OWNED BY public."ExperimentalGlycogenAssociatedWaterShadow".id;


--
-- Name: ExperimentalGlycogenRepletionShadow; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."ExperimentalGlycogenRepletionShadow" (
    id integer NOT NULL,
    "profileId" integer NOT NULL,
    date character varying(10) NOT NULL,
    "sourceFingerprint" character varying(64) NOT NULL,
    "modelRevision" character varying(100) NOT NULL,
    features jsonb NOT NULL,
    result jsonb NOT NULL,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) with time zone NOT NULL
);


--
-- Name: ExperimentalGlycogenRepletionShadow_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public."ExperimentalGlycogenRepletionShadow_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: ExperimentalGlycogenRepletionShadow_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public."ExperimentalGlycogenRepletionShadow_id_seq" OWNED BY public."ExperimentalGlycogenRepletionShadow".id;


--
-- Name: ExperimentalGlycogenStateShadow; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."ExperimentalGlycogenStateShadow" (
    id integer NOT NULL,
    "profileId" integer NOT NULL,
    date character varying(10) NOT NULL,
    "sourceFingerprint" character varying(64) NOT NULL,
    "modelRevision" character varying(100) NOT NULL,
    features jsonb NOT NULL,
    result jsonb NOT NULL,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) with time zone NOT NULL
);


--
-- Name: ExperimentalGlycogenStateShadow_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public."ExperimentalGlycogenStateShadow_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: ExperimentalGlycogenStateShadow_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public."ExperimentalGlycogenStateShadow_id_seq" OWNED BY public."ExperimentalGlycogenStateShadow".id;


--
-- Name: ExperimentalLocalHypertrophyResponseShadow; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."ExperimentalLocalHypertrophyResponseShadow" (
    id integer NOT NULL,
    "profileId" integer NOT NULL,
    "weekStartDate" character varying(10) NOT NULL,
    "sourceFingerprint" character varying(64) NOT NULL,
    "modelRevision" character varying(100) NOT NULL,
    features jsonb NOT NULL,
    result jsonb NOT NULL,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) with time zone NOT NULL
);


--
-- Name: ExperimentalLocalHypertrophyResponseShadow_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public."ExperimentalLocalHypertrophyResponseShadow_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: ExperimentalLocalHypertrophyResponseShadow_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public."ExperimentalLocalHypertrophyResponseShadow_id_seq" OWNED BY public."ExperimentalLocalHypertrophyResponseShadow".id;


--
-- Name: ExperimentalSkeletalMuscleDeltaShadow; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."ExperimentalSkeletalMuscleDeltaShadow" (
    id integer NOT NULL,
    "profileId" integer NOT NULL,
    date character varying(10) NOT NULL,
    "sourceFingerprint" character varying(64) NOT NULL,
    "modelRevision" character varying(100) NOT NULL,
    features jsonb NOT NULL,
    result jsonb NOT NULL,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) with time zone NOT NULL,
    "modelEpisodeId" integer,
    "isStale" boolean DEFAULT false NOT NULL
);


--
-- Name: ExperimentalSkeletalMuscleDeltaShadow_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public."ExperimentalSkeletalMuscleDeltaShadow_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: ExperimentalSkeletalMuscleDeltaShadow_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public."ExperimentalSkeletalMuscleDeltaShadow_id_seq" OWNED BY public."ExperimentalSkeletalMuscleDeltaShadow".id;


--
-- Name: ExperimentalStepperActiveEnergyShadow; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."ExperimentalStepperActiveEnergyShadow" (
    id integer NOT NULL,
    "workoutId" integer NOT NULL,
    "profileId" integer NOT NULL,
    "sourceFingerprint" character varying(64) NOT NULL,
    "modelRevision" character varying(100) NOT NULL,
    features jsonb NOT NULL,
    result jsonb NOT NULL,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) with time zone NOT NULL
);


--
-- Name: ExperimentalStepperActiveEnergyShadow_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public."ExperimentalStepperActiveEnergyShadow_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: ExperimentalStepperActiveEnergyShadow_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public."ExperimentalStepperActiveEnergyShadow_id_seq" OWNED BY public."ExperimentalStepperActiveEnergyShadow".id;


--
-- Name: ExperimentalStepperGlycogenDemandShadow; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."ExperimentalStepperGlycogenDemandShadow" (
    id integer NOT NULL,
    "workoutId" integer NOT NULL,
    "profileId" integer NOT NULL,
    "sourceFingerprint" character varying(64) NOT NULL,
    "modelRevision" character varying(100) NOT NULL,
    features jsonb NOT NULL,
    result jsonb NOT NULL,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) with time zone NOT NULL
);


--
-- Name: ExperimentalStepperGlycogenDemandShadow_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public."ExperimentalStepperGlycogenDemandShadow_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: ExperimentalStepperGlycogenDemandShadow_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public."ExperimentalStepperGlycogenDemandShadow_id_seq" OWNED BY public."ExperimentalStepperGlycogenDemandShadow".id;


--
-- Name: ExperimentalStrengthEnergyShadow; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."ExperimentalStrengthEnergyShadow" (
    id integer NOT NULL,
    "sessionId" integer NOT NULL,
    "profileId" integer NOT NULL,
    "sourceFingerprint" character varying(64) NOT NULL,
    "modelRevision" character varying(100) NOT NULL,
    features jsonb NOT NULL,
    result jsonb NOT NULL,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) with time zone NOT NULL
);


--
-- Name: ExperimentalStrengthEnergyShadow_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public."ExperimentalStrengthEnergyShadow_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: ExperimentalStrengthEnergyShadow_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public."ExperimentalStrengthEnergyShadow_id_seq" OWNED BY public."ExperimentalStrengthEnergyShadow".id;


--
-- Name: ExperimentalStrengthGlycogenDemandShadow; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."ExperimentalStrengthGlycogenDemandShadow" (
    id integer NOT NULL,
    "sessionId" integer NOT NULL,
    "profileId" integer NOT NULL,
    "sourceFingerprint" character varying(64) NOT NULL,
    "modelRevision" character varying(100) NOT NULL,
    features jsonb NOT NULL,
    result jsonb NOT NULL,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) with time zone NOT NULL
);


--
-- Name: ExperimentalStrengthGlycogenDemandShadow_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public."ExperimentalStrengthGlycogenDemandShadow_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: ExperimentalStrengthGlycogenDemandShadow_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public."ExperimentalStrengthGlycogenDemandShadow_id_seq" OWNED BY public."ExperimentalStrengthGlycogenDemandShadow".id;


--
-- Name: ExperimentalTransientExerciseWaterShadow; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."ExperimentalTransientExerciseWaterShadow" (
    id integer NOT NULL,
    "sessionId" integer NOT NULL,
    "profileId" integer NOT NULL,
    "sourceFingerprint" character varying(64) NOT NULL,
    "modelRevision" character varying(100) NOT NULL,
    features jsonb NOT NULL,
    result jsonb NOT NULL,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) with time zone NOT NULL
);


--
-- Name: ExperimentalTransientExerciseWaterShadow_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public."ExperimentalTransientExerciseWaterShadow_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: ExperimentalTransientExerciseWaterShadow_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public."ExperimentalTransientExerciseWaterShadow_id_seq" OWNED BY public."ExperimentalTransientExerciseWaterShadow".id;


--
-- Name: FatWeightShadowV1Result; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."FatWeightShadowV1Result" (
    id integer NOT NULL,
    "profileId" integer NOT NULL,
    date character varying(10) NOT NULL,
    "sourceFingerprint" character varying(64) NOT NULL,
    "modelVersion" character varying(100) NOT NULL,
    result jsonb NOT NULL,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) with time zone NOT NULL
);


--
-- Name: FatWeightShadowV1Result_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public."FatWeightShadowV1Result_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: FatWeightShadowV1Result_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public."FatWeightShadowV1Result_id_seq" OWNED BY public."FatWeightShadowV1Result".id;


--
-- Name: HealthActivityInterval; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."HealthActivityInterval" (
    id integer NOT NULL,
    date character varying(10) NOT NULL,
    metric character varying(32) NOT NULL,
    "startAt" timestamp(3) with time zone NOT NULL,
    "endAt" timestamp(3) with time zone NOT NULL,
    value numeric(16,8) NOT NULL,
    "sourceFingerprint" character varying(180) NOT NULL,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "profileId" integer NOT NULL
);


--
-- Name: HealthActivityInterval_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public."HealthActivityInterval_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: HealthActivityInterval_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public."HealthActivityInterval_id_seq" OWNED BY public."HealthActivityInterval".id;


--
-- Name: HealthCheck; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."HealthCheck" (
    id integer NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);


--
-- Name: HealthCheck_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public."HealthCheck_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: HealthCheck_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public."HealthCheck_id_seq" OWNED BY public."HealthCheck".id;


--
-- Name: HealthMetricSample; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."HealthMetricSample" (
    id integer NOT NULL,
    "dailyHealthDataId" integer,
    date character varying(10) NOT NULL,
    metric character varying(64) NOT NULL,
    "timestamp" timestamp(3) with time zone NOT NULL,
    value numeric(18,10) NOT NULL,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    source character varying(40),
    "profileId" integer NOT NULL
);


--
-- Name: HealthMetricSample_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public."HealthMetricSample_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: HealthMetricSample_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public."HealthMetricSample_id_seq" OWNED BY public."HealthMetricSample".id;


--
-- Name: HealthSyncAudit; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."HealthSyncAudit" (
    id integer NOT NULL,
    "receivedAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    outcome character varying(64) NOT NULL,
    "httpStatus" integer NOT NULL,
    "rawBody" text,
    "contentType" character varying(200),
    "errorType" character varying(100),
    "profileId" integer
);


--
-- Name: HealthSyncAudit_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public."HealthSyncAudit_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: HealthSyncAudit_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public."HealthSyncAudit_id_seq" OWNED BY public."HealthSyncAudit".id;


--
-- Name: HealthSyncRefreshJob; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."HealthSyncRefreshJob" (
    "profileId" integer NOT NULL,
    "requestedGeneration" integer DEFAULT 0 NOT NULL,
    "completedGeneration" integer DEFAULT 0 NOT NULL,
    "fromDate" character varying(10),
    "toDate" character varying(10),
    "sourceDates" text[] DEFAULT ARRAY[]::text[] NOT NULL,
    "weightSourceChangedDates" text[] DEFAULT ARRAY[]::text[] NOT NULL,
    "leaseToken" character varying(36),
    "leaseUntil" timestamp(3) with time zone,
    "nextAttemptAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "attemptCount" integer DEFAULT 0 NOT NULL,
    "lastAttemptAt" timestamp(3) with time zone,
    "lastErrorType" character varying(100),
    "lastErrorAt" timestamp(3) with time zone,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) with time zone NOT NULL
);


--
-- Name: HealthSyncSnapshot; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."HealthSyncSnapshot" (
    id integer NOT NULL,
    "dailyHealthDataId" integer,
    date character varying(10) NOT NULL,
    "receivedAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "syncedAt" timestamp(3) with time zone,
    timezone character varying(100) NOT NULL,
    "weightKg" double precision,
    "bodyFatPercent" numeric(10,4),
    "caloriesKcal" double precision,
    "proteinG" double precision,
    "fatG" double precision,
    "carbsG" double precision,
    steps integer,
    "activeEnergyKcal" double precision,
    "averageWalkingSpeedKmh" numeric(10,4),
    "walkingDistanceKm" numeric(10,4),
    "strengthTrainingMinutes" numeric(10,4),
    "rawPayload" jsonb NOT NULL,
    "profileId" integer NOT NULL
);


--
-- Name: HealthSyncSnapshot_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public."HealthSyncSnapshot_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: HealthSyncSnapshot_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public."HealthSyncSnapshot_id_seq" OWNED BY public."HealthSyncSnapshot".id;


--
-- Name: HeartRateSample; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."HeartRateSample" (
    id integer NOT NULL,
    "profileId" integer NOT NULL,
    "dailyHealthDataId" integer,
    date character varying(10) NOT NULL,
    "timestamp" timestamp(3) with time zone NOT NULL,
    bpm double precision NOT NULL,
    source character varying(40) DEFAULT 'shortcut'::character varying NOT NULL,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) with time zone NOT NULL
);


--
-- Name: HeartRateSample_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public."HeartRateSample_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: HeartRateSample_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public."HeartRateSample_id_seq" OWNED BY public."HeartRateSample".id;


--
-- Name: ModelEpisode; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."ModelEpisode" (
    id integer NOT NULL,
    "profileId" integer NOT NULL,
    "startDate" character varying(10) NOT NULL,
    timezone character varying(100) NOT NULL,
    "modelVersion" character varying(100) NOT NULL,
    active boolean DEFAULT true NOT NULL,
    "deactivatedAt" timestamp(3) with time zone,
    "ecfPolicy" character varying(40) NOT NULL,
    "baselineEnergyIntakeKcalPerDay" double precision NOT NULL,
    "baselineCarbIntakeG" double precision NOT NULL,
    "baselineWindowStartDate" character varying(10) NOT NULL,
    "baselineWindowEndDate" character varying(10) NOT NULL,
    "baselineNutritionDayCount" integer NOT NULL,
    "baselineWeightObservationCount" integer NOT NULL,
    "baselineWeightTrendKgPerWeek" double precision NOT NULL,
    "baselineWeightTrendPercentPerWeek" double precision NOT NULL,
    "baselineDerivationMethod" character varying(100) NOT NULL,
    "initialFatMassKg" double precision NOT NULL,
    "initialLeanTissueKg" double precision NOT NULL,
    "initialGlycogenKg" double precision NOT NULL,
    "baselineExtracellularFluidLiters" double precision NOT NULL,
    "initialExtracellularFluidDeviationLiters" double precision NOT NULL,
    "initialAdaptiveThermogenesisKcalPerDay" double precision NOT NULL,
    "initialFilteredWeightKg" double precision NOT NULL,
    "initialWeightFilterVarianceKg2" double precision NOT NULL,
    "initialRmrKcalPerDay" double precision NOT NULL,
    "dynamicRmrFatCoefficient" double precision NOT NULL,
    "dynamicRmrLeanCoefficient" double precision NOT NULL,
    "dynamicRmrCalibrationOffsetKcalPerDay" double precision NOT NULL,
    "adaptiveThermogenesisBeta" double precision NOT NULL,
    "adaptiveThermogenesisTimeConstantDays" double precision NOT NULL,
    "weightProcessNoiseVarianceKg2PerDay" double precision NOT NULL,
    "weightMeasurementNoiseVarianceKg2" double precision NOT NULL,
    "personalOffsetKcalPerDay" double precision DEFAULT 0 NOT NULL,
    "activityCalibration" double precision DEFAULT 1 NOT NULL,
    "calibrationStatus" character varying(40) DEFAULT 'insufficient-history'::character varying NOT NULL,
    "calibrationDiagnostics" jsonb NOT NULL,
    "latestModeledDate" character varying(10),
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) with time zone NOT NULL,
    "baselineNutritionFallback" jsonb,
    "nutritionMaxBridgeDays" integer DEFAULT 2 NOT NULL,
    "observedReferenceNutrition" jsonb,
    "energyHomeostasisReferenceKcalPerDay" double precision,
    "glycogenReferenceCarbIntakeG" double precision,
    "initialPersonalOffsetKcalPerDay" double precision,
    "initializationStatus" character varying(40),
    "initializationDiagnostics" jsonb,
    CONSTRAINT "ModelEpisode_active_timestamp_check" CHECK (((active AND ("deactivatedAt" IS NULL)) OR ((NOT active) AND ("deactivatedAt" IS NOT NULL)))),
    CONSTRAINT "ModelEpisode_calibration_status_check" CHECK ((("calibrationStatus")::text = ANY ((ARRAY['insufficient-history'::character varying, 'invalid-history'::character varying, 'offset-only'::character varying, 'fully-calibrated'::character varying, 'defaults-retained'::character varying])::text[]))),
    CONSTRAINT "ModelEpisode_dates_check" CHECK (((("startDate")::text ~ '^\d{4}-\d{2}-\d{2}$'::text) AND (to_char((to_date(("startDate")::text, 'YYYY-MM-DD'::text))::timestamp with time zone, 'YYYY-MM-DD'::text) = ("startDate")::text) AND (("baselineWindowStartDate")::text ~ '^\d{4}-\d{2}-\d{2}$'::text) AND (to_char((to_date(("baselineWindowStartDate")::text, 'YYYY-MM-DD'::text))::timestamp with time zone, 'YYYY-MM-DD'::text) = ("baselineWindowStartDate")::text) AND (("baselineWindowEndDate")::text ~ '^\d{4}-\d{2}-\d{2}$'::text) AND (to_char((to_date(("baselineWindowEndDate")::text, 'YYYY-MM-DD'::text))::timestamp with time zone, 'YYYY-MM-DD'::text) = ("baselineWindowEndDate")::text) AND (("latestModeledDate" IS NULL) OR ((("latestModeledDate")::text ~ '^\d{4}-\d{2}-\d{2}$'::text) AND (to_char((to_date(("latestModeledDate")::text, 'YYYY-MM-DD'::text))::timestamp with time zone, 'YYYY-MM-DD'::text) = ("latestModeledDate")::text))))),
    CONSTRAINT "ModelEpisode_ecf_policy_check" CHECK ((("ecfPolicy")::text = ANY ((ARRAY['full'::character varying, 'assume-unchanged-sodium'::character varying, 'hold-ecf'::character varying])::text[]))),
    CONSTRAINT "ModelEpisode_nutrition_gap_policy_check" CHECK ((("nutritionMaxBridgeDays" >= 0) AND ("nutritionMaxBridgeDays" <= 7))),
    CONSTRAINT "ModelEpisode_positive_baseline_check" CHECK ((("baselineEnergyIntakeKcalPerDay" > (0)::double precision) AND ("baselineCarbIntakeG" > (0)::double precision) AND ("baselineNutritionDayCount" > 0) AND ("baselineWeightObservationCount" > 0))),
    CONSTRAINT "ModelEpisode_positive_state_check" CHECK ((("initialFatMassKg" > (0)::double precision) AND ("initialLeanTissueKg" > (0)::double precision) AND ("initialGlycogenKg" > (0)::double precision) AND ("baselineExtracellularFluidLiters" > (0)::double precision) AND ("initialFilteredWeightKg" > (0)::double precision) AND ("initialWeightFilterVarianceKg2" > (0)::double precision) AND ("initialRmrKcalPerDay" > (0)::double precision) AND ("adaptiveThermogenesisTimeConstantDays" > (0)::double precision) AND ("weightProcessNoiseVarianceKg2PerDay" >= (0)::double precision) AND ("weightMeasurementNoiseVarianceKg2" > (0)::double precision) AND ("activityCalibration" >= (0)::double precision))),
    CONSTRAINT "ModelEpisode_v5_reference_values_check" CHECK (((("energyHomeostasisReferenceKcalPerDay" IS NULL) OR ("energyHomeostasisReferenceKcalPerDay" > (0)::double precision)) AND (("glycogenReferenceCarbIntakeG" IS NULL) OR ("glycogenReferenceCarbIntakeG" > (0)::double precision))))
);


--
-- Name: ModelEpisode_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public."ModelEpisode_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: ModelEpisode_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public."ModelEpisode_id_seq" OWNED BY public."ModelEpisode".id;


--
-- Name: ModelRecoveryRun; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."ModelRecoveryRun" (
    id integer NOT NULL,
    "episodeId" integer NOT NULL,
    "algorithmVersion" character varying(100) NOT NULL,
    seed integer NOT NULL,
    config jsonb NOT NULL,
    "configFingerprint" character varying(64) NOT NULL,
    "sourceFingerprint" character varying(64) NOT NULL,
    status character varying(40) NOT NULL,
    "firstUnknownDate" character varying(10) NOT NULL,
    "latestRecoveredDate" character varying(10) NOT NULL,
    "observationCount" integer NOT NULL,
    "generatedParticleCount" integer NOT NULL,
    "validParticleCount" integer NOT NULL,
    "invalidParticleCount" integer NOT NULL,
    "effectiveSampleSize" double precision NOT NULL,
    "normalizedEffectiveSampleSize" double precision NOT NULL,
    "maximumWeight" double precision NOT NULL,
    diagnostics jsonb NOT NULL,
    "posteriorSummary" jsonb NOT NULL,
    ensemble jsonb NOT NULL,
    "staleAt" timestamp(3) with time zone,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) with time zone NOT NULL
);


--
-- Name: ModelRecoveryRun_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public."ModelRecoveryRun_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: ModelRecoveryRun_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public."ModelRecoveryRun_id_seq" OWNED BY public."ModelRecoveryRun".id;


--
-- Name: ModelUnknownInterval; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."ModelUnknownInterval" (
    id integer NOT NULL,
    "episodeId" integer NOT NULL,
    "startDate" character varying(10) NOT NULL,
    "lastUnknownDate" character varying(10) NOT NULL,
    "endDate" character varying(10),
    "anchorDate" character varying(10),
    "firstPostGapObservationDate" character varying(10),
    "postGapObservedDayCount" integer DEFAULT 0 NOT NULL,
    "postGapObservationDates" jsonb DEFAULT '[]'::jsonb NOT NULL,
    "missingTransitionFields" jsonb NOT NULL,
    "recoveryRequired" boolean DEFAULT true NOT NULL,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) with time zone NOT NULL,
    CONSTRAINT "ModelUnknownInterval_date_check" CHECK (((("startDate")::text ~ '^\d{4}-\d{2}-\d{2}$'::text) AND (("lastUnknownDate")::text ~ '^\d{4}-\d{2}-\d{2}$'::text) AND (("endDate" IS NULL) OR (("endDate")::text ~ '^\d{4}-\d{2}-\d{2}$'::text)) AND (("anchorDate" IS NULL) OR (("anchorDate")::text ~ '^\d{4}-\d{2}-\d{2}$'::text)) AND (("firstPostGapObservationDate" IS NULL) OR (("firstPostGapObservationDate")::text ~ '^\d{4}-\d{2}-\d{2}$'::text)))),
    CONSTRAINT "ModelUnknownInterval_observation_count_check" CHECK (("postGapObservedDayCount" >= 0)),
    CONSTRAINT "ModelUnknownInterval_order_check" CHECK (((("lastUnknownDate")::text >= ("startDate")::text) AND (("endDate" IS NULL) OR (("endDate")::text = ("lastUnknownDate")::text)) AND (("anchorDate" IS NULL) OR (("anchorDate")::text < ("startDate")::text)) AND (("firstPostGapObservationDate" IS NULL) OR (("firstPostGapObservationDate")::text > ("lastUnknownDate")::text)))),
    CONSTRAINT "ModelUnknownInterval_recovery_required_check" CHECK (("recoveryRequired" = true))
);


--
-- Name: ModelUnknownInterval_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public."ModelUnknownInterval_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: ModelUnknownInterval_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public."ModelUnknownInterval_id_seq" OWNED BY public."ModelUnknownInterval".id;


--
-- Name: PhysiologyV7DailyResult; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."PhysiologyV7DailyResult" (
    id integer NOT NULL,
    "profileId" integer NOT NULL,
    date character varying(10) NOT NULL,
    "sourceFingerprint" character varying(64) NOT NULL,
    "priorStateFingerprint" character varying(64) NOT NULL,
    "resultFingerprint" character varying(64) NOT NULL,
    "stateVersion" character varying(100) NOT NULL,
    "dailyRuntimeVersion" character varying(100) NOT NULL,
    "rangeRebuildVersion" character varying(100) NOT NULL,
    "rebuildServiceVersion" character varying(100) NOT NULL,
    "sourceNormalizationVersion" character varying(100) NOT NULL,
    result jsonb NOT NULL,
    "computedAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) with time zone NOT NULL
);


--
-- Name: PhysiologyV7DailyResult_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public."PhysiologyV7DailyResult_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: PhysiologyV7DailyResult_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public."PhysiologyV7DailyResult_id_seq" OWNED BY public."PhysiologyV7DailyResult".id;


--
-- Name: PhysiologyV7Lifecycle; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."PhysiologyV7Lifecycle" (
    "profileId" integer NOT NULL,
    "staleFromDate" character varying(10),
    "invalidationGeneration" integer DEFAULT 0 NOT NULL,
    "currentThroughDate" character varying(10),
    "stateVersion" character varying(100) NOT NULL,
    "sourceNormalizationVersion" character varying(100) NOT NULL,
    "dailyRuntimeVersion" character varying(100) NOT NULL,
    "rangeRebuildVersion" character varying(100) NOT NULL,
    "rebuildServiceVersion" character varying(100) NOT NULL,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) with time zone NOT NULL,
    "productionStaleFromDate" character varying(10),
    "productionPublishedGeneration" integer,
    "unifiedPublishedGeneration" integer,
    "unifiedTargetRevision" character varying(100) DEFAULT 'unified-experimental-physiology-state-v3-relative-muscle-daily-cumulative-diagnostics'::character varying NOT NULL,
    "unifiedRolloutEpoch" integer DEFAULT 0 NOT NULL,
    "unifiedPublishedRolloutEpoch" integer,
    "unifiedPublicationBlockedFromDate" character varying(10),
    "unifiedPublicationBlockedSource" character varying(20),
    CONSTRAINT "PhysiologyV7Lifecycle_unifiedRolloutEpoch_nonnegative" CHECK (("unifiedRolloutEpoch" >= 0)),
    CONSTRAINT "PhysiologyV7Lifecycle_unifiedTargetRevision_supported" CHECK ((("unifiedTargetRevision")::text = ANY ((ARRAY['unified-experimental-physiology-state-v3-relative-muscle-daily-cumulative-diagnostics'::character varying, 'unified-experimental-physiology-state-v4-physical-glycogen-water-2p7-exact-once'::character varying])::text[])))
);


--
-- Name: PhysiologyV7ShadowDiagnostic; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."PhysiologyV7ShadowDiagnostic" (
    id integer NOT NULL,
    "profileId" integer NOT NULL,
    date character varying(10) NOT NULL,
    "productionEpisodeId" integer,
    "productionModelVersion" character varying(100),
    "productionOutput" jsonb NOT NULL,
    "v7Status" character varying(20) NOT NULL,
    "v7ResultFingerprint" character varying(64),
    "v7Versions" jsonb NOT NULL,
    "v7Projection" jsonb NOT NULL,
    comparison jsonb NOT NULL,
    "reasonCodes" jsonb NOT NULL,
    "runtimeDurationMs" integer NOT NULL,
    "executionStatus" character varying(20) NOT NULL,
    "errorCode" character varying(100),
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) with time zone NOT NULL
);


--
-- Name: PhysiologyV7ShadowDiagnostic_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public."PhysiologyV7ShadowDiagnostic_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: PhysiologyV7ShadowDiagnostic_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public."PhysiologyV7ShadowDiagnostic_id_seq" OWNED BY public."PhysiologyV7ShadowDiagnostic".id;


--
-- Name: Profile; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."Profile" (
    id integer NOT NULL,
    sex character varying(6),
    "dateOfBirth" date,
    "heightCm" numeric(6,2),
    "targetWeightKg" numeric(6,2),
    "targetDate" date,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL,
    locale character varying(2) DEFAULT 'uk'::character varying NOT NULL,
    "autoAdvanceExercises" boolean DEFAULT false NOT NULL,
    "userId" character varying(36),
    CONSTRAINT "Profile_height_check" CHECK ((("heightCm" > (0)::numeric) AND ("heightCm" <= (300)::numeric))),
    CONSTRAINT "Profile_locale_check" CHECK (((locale)::text = ANY ((ARRAY['uk'::character varying, 'en'::character varying])::text[]))),
    CONSTRAINT "Profile_sex_check" CHECK (((sex)::text = ANY ((ARRAY['male'::character varying, 'female'::character varying])::text[]))),
    CONSTRAINT "Profile_target_weight_check" CHECK ((("targetWeightKg" IS NULL) OR (("targetWeightKg" > (0)::numeric) AND ("targetWeightKg" <= (500)::numeric))))
);


--
-- Name: ProfileApiKey; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."ProfileApiKey" (
    id character varying(36) NOT NULL,
    "profileId" integer NOT NULL,
    "lookupId" character varying(24) NOT NULL,
    "secretHash" character varying(64) NOT NULL,
    name character varying(80) NOT NULL,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "lastUsedAt" timestamp(3) with time zone,
    "revokedAt" timestamp(3) with time zone
);


--
-- Name: ProgramExercise; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."ProgramExercise" (
    id integer NOT NULL,
    "programVersionId" integer NOT NULL,
    "exerciseCatalogId" integer NOT NULL,
    "sortOrder" integer NOT NULL,
    "plannedSets" integer NOT NULL,
    "resistanceType" character varying(32) NOT NULL,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) with time zone NOT NULL,
    "loadAccountingConfigSnapshot" jsonb,
    "profileId" integer NOT NULL,
    "plannedRepsMin" integer,
    "plannedRepsMax" integer,
    "plannedRir" integer,
    CONSTRAINT "ProgramExercise_planned_reps_positive_check" CHECK (((("plannedRepsMin" IS NULL) OR ("plannedRepsMin" > 0)) AND (("plannedRepsMax" IS NULL) OR ("plannedRepsMax" > 0)) AND (("plannedRepsMin" IS NULL) OR ("plannedRepsMax" IS NULL) OR ("plannedRepsMin" <= "plannedRepsMax")))),
    CONSTRAINT "ProgramExercise_planned_rir_check" CHECK ((("plannedRir" IS NULL) OR (("plannedRir" >= 0) AND ("plannedRir" <= 10))))
);


--
-- Name: ProgramExercise_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public."ProgramExercise_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: ProgramExercise_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public."ProgramExercise_id_seq" OWNED BY public."ProgramExercise".id;


--
-- Name: RestingHeartRateSample; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."RestingHeartRateSample" (
    id integer NOT NULL,
    "profileId" integer NOT NULL,
    "dailyHealthDataId" integer,
    date character varying(10) NOT NULL,
    "timestamp" timestamp(3) with time zone NOT NULL,
    bpm double precision NOT NULL,
    source character varying(40) DEFAULT 'shortcut'::character varying NOT NULL,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) with time zone NOT NULL
);


--
-- Name: RestingHeartRateSample_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public."RestingHeartRateSample_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: RestingHeartRateSample_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public."RestingHeartRateSample_id_seq" OWNED BY public."RestingHeartRateSample".id;


--
-- Name: Session; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."Session" (
    id character varying(36) NOT NULL,
    "expiresAt" timestamp(3) without time zone NOT NULL,
    token character varying(255) NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL,
    "ipAddress" character varying(255),
    "userAgent" character varying(500),
    "userId" character varying(36) NOT NULL
);


--
-- Name: SleepSegment; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."SleepSegment" (
    id integer NOT NULL,
    "profileId" integer NOT NULL,
    "startAt" timestamp(3) with time zone NOT NULL,
    "endAt" timestamp(3) with time zone NOT NULL,
    state character varying(32) NOT NULL,
    "rawState" character varying(100) NOT NULL,
    source character varying(40) DEFAULT 'shortcut'::character varying NOT NULL,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) with time zone NOT NULL,
    "startOffsetMinutes" integer,
    "endOffsetMinutes" integer
);


--
-- Name: SleepSegment_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public."SleepSegment_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: SleepSegment_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public."SleepSegment_id_seq" OWNED BY public."SleepSegment".id;


--
-- Name: StepperCreateOperation; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."StepperCreateOperation" (
    "profileId" integer NOT NULL,
    "operationId" character varying(36) NOT NULL,
    "payloadVersion" integer DEFAULT 1 NOT NULL,
    "payloadDigest" character varying(64) NOT NULL,
    "workoutId" integer,
    state character varying(16) DEFAULT 'PENDING'::character varying NOT NULL,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    CONSTRAINT "StepperCreateOperation_payloadVersion_check" CHECK (("payloadVersion" = 1)),
    CONSTRAINT "StepperCreateOperation_result_check" CHECK (((((state)::text = 'PENDING'::text) AND ("workoutId" IS NULL)) OR (((state)::text = ANY ((ARRAY['COMMITTED'::character varying, 'TOMBSTONED'::character varying])::text[])) AND ("workoutId" IS NOT NULL)))),
    CONSTRAINT "StepperCreateOperation_state_check" CHECK (((state)::text = ANY ((ARRAY['PENDING'::character varying, 'COMMITTED'::character varying, 'TOMBSTONED'::character varying])::text[])))
);


--
-- Name: StepperEquipmentAssignment; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."StepperEquipmentAssignment" (
    id integer NOT NULL,
    "profileId" integer NOT NULL,
    "machineFamily" character varying(64) NOT NULL,
    configuration character varying(32) NOT NULL,
    "effectiveFrom" timestamp(3) with time zone NOT NULL,
    "effectiveTo" timestamp(3) with time zone,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);


--
-- Name: StepperEquipmentAssignment_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public."StepperEquipmentAssignment_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: StepperEquipmentAssignment_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public."StepperEquipmentAssignment_id_seq" OWNED BY public."StepperEquipmentAssignment".id;


--
-- Name: StepperReconciliationCandidate; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."StepperReconciliationCandidate" (
    id integer NOT NULL,
    "groupId" integer NOT NULL,
    "manualWorkoutId" integer NOT NULL,
    "garminWorkoutId" integer NOT NULL,
    "candidateStatus" character varying(40) NOT NULL,
    "manualCoverage" double precision NOT NULL,
    "garminCoverage" double precision NOT NULL,
    "stepEvidenceStatus" character varying(40) NOT NULL,
    "profileId" integer NOT NULL,
    CONSTRAINT "StepperReconciliationCandidate_status_check" CHECK ((("candidateStatus")::text = ANY ((ARRAY['pending'::character varying, 'ambiguous'::character varying, 'confirmed'::character varying, 'rejected'::character varying])::text[])))
);


--
-- Name: StepperReconciliationCandidate_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public."StepperReconciliationCandidate_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: StepperReconciliationCandidate_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public."StepperReconciliationCandidate_id_seq" OWNED BY public."StepperReconciliationCandidate".id;


--
-- Name: StepperReconciliationGroup; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."StepperReconciliationGroup" (
    id integer NOT NULL,
    "profileId" integer NOT NULL,
    status character varying(20) NOT NULL,
    "evaluationRevision" integer DEFAULT 0 NOT NULL,
    "provisionalWorkoutId" integer,
    "policyVersion" character varying(80) NOT NULL,
    "localDate" character varying(10) NOT NULL,
    "sourceRevision" character varying(80),
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) with time zone NOT NULL,
    CONSTRAINT "StepperReconciliationGroup_status_check" CHECK (((status)::text = ANY ((ARRAY['pending'::character varying, 'ambiguous'::character varying, 'confirmed'::character varying, 'rejected'::character varying])::text[])))
);


--
-- Name: StepperReconciliationGroup_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public."StepperReconciliationGroup_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: StepperReconciliationGroup_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public."StepperReconciliationGroup_id_seq" OWNED BY public."StepperReconciliationGroup".id;


--
-- Name: StrengthDiaryProgramChange; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."StrengthDiaryProgramChange" (
    id integer NOT NULL,
    "sessionId" integer NOT NULL,
    "fromProgramId" integer NOT NULL,
    "fromProgramVersionId" integer NOT NULL,
    "toProgramId" integer NOT NULL,
    "toProgramVersionId" integer NOT NULL,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);


--
-- Name: StrengthDiaryProgramChange_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public."StrengthDiaryProgramChange_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: StrengthDiaryProgramChange_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public."StrengthDiaryProgramChange_id_seq" OWNED BY public."StrengthDiaryProgramChange".id;


--
-- Name: StrengthDiarySession; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."StrengthDiarySession" (
    id integer NOT NULL,
    "profileId" integer NOT NULL,
    "programId" integer,
    "programVersionId" integer,
    status character varying(20) NOT NULL,
    "webStartedAt" timestamp(3) with time zone,
    "webEndedAt" timestamp(3) with time zone,
    "matchedWorkoutId" integer,
    "matchStatus" character varying(20) DEFAULT 'PENDING'::character varying NOT NULL,
    "matchMethod" character varying(20),
    "matchedAt" timestamp(3) with time zone,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) with time zone NOT NULL,
    "entryMode" character varying(20) DEFAULT 'LIVE'::character varying NOT NULL,
    revision integer DEFAULT 1 NOT NULL,
    "accountingInputRevision" integer DEFAULT 1 NOT NULL,
    "effectiveAccountingAt" timestamp(3) with time zone,
    "accountingTimeZone" character varying(80),
    "accountingTimeZoneProvenance" character varying(40),
    "currentSnapshotRevision" integer,
    "sessionIntent" character varying(32),
    "trainingBlockLabel" character varying(80),
    "trainingWeekNumber" integer,
    "sessionLoadAssessment" character varying(16),
    CONSTRAINT "StrengthDiarySession_accountingInputRevision_positive" CHECK (("accountingInputRevision" > 0)),
    CONSTRAINT "StrengthDiarySession_program_pair_check" CHECK ((("programId" IS NULL) = ("programVersionId" IS NULL))),
    CONSTRAINT "StrengthDiarySession_session_intent_check" CHECK ((("sessionIntent" IS NULL) OR (("sessionIntent")::text = ANY ((ARRAY['regular'::character varying, 'easy-deload'::character varying, 'strength'::character varying, 'test'::character varying, 'return-from-break'::character varying])::text[])))),
    CONSTRAINT "StrengthDiarySession_session_load_assessment_check" CHECK ((("sessionLoadAssessment" IS NULL) OR (("sessionLoadAssessment")::text = ANY ((ARRAY['LIGHTER'::character varying, 'NOT_LIGHTER'::character varying])::text[])))),
    CONSTRAINT "StrengthDiarySession_training_week_number_check" CHECK ((("trainingWeekNumber" IS NULL) OR (("trainingWeekNumber" >= 1) AND ("trainingWeekNumber" <= 52))))
);


--
-- Name: StrengthDiarySession_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public."StrengthDiarySession_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: StrengthDiarySession_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public."StrengthDiarySession_id_seq" OWNED BY public."StrengthDiarySession".id;


--
-- Name: StrengthSessionAccountingOperation; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."StrengthSessionAccountingOperation" (
    id integer NOT NULL,
    "sessionId" integer NOT NULL,
    "idempotencyKey" character varying(160) NOT NULL,
    "requestDigest" character varying(64) NOT NULL,
    status public."StrengthAccountingOperationStatus" NOT NULL,
    "resultSnapshotRevision" integer,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) with time zone NOT NULL,
    CONSTRAINT "StrengthSessionAccountingOperation_completed_has_result" CHECK (((status = 'COMPLETED'::public."StrengthAccountingOperationStatus") = ("resultSnapshotRevision" IS NOT NULL))),
    CONSTRAINT "StrengthSessionAccountingOperation_digest_hex" CHECK ((("requestDigest")::text ~ '^[0-9a-f]{64}$'::text))
);


--
-- Name: StrengthSessionAccountingOperation_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public."StrengthSessionAccountingOperation_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: StrengthSessionAccountingOperation_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public."StrengthSessionAccountingOperation_id_seq" OWNED BY public."StrengthSessionAccountingOperation".id;


--
-- Name: StrengthSessionAccountingSnapshot; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."StrengthSessionAccountingSnapshot" (
    id integer NOT NULL,
    "sessionId" integer NOT NULL,
    "snapshotRevision" integer NOT NULL,
    "accountingInputRevision" integer NOT NULL,
    "inputFingerprint" character varying(64) NOT NULL,
    "effectiveLocalDate" character varying(10) NOT NULL,
    "timeZone" character varying(80) NOT NULL,
    "timeZoneProvenance" character varying(40) NOT NULL,
    "accountingMethodVersion" character varying(80) NOT NULL,
    "massResolutionMethodVersion" character varying(80) NOT NULL,
    "massResolutionIdentity" character varying(160) NOT NULL,
    "payloadVersion" character varying(80) NOT NULL,
    payload jsonb NOT NULL,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    CONSTRAINT "StrengthSessionAccountingSnapshot_fingerprint_hex" CHECK ((("inputFingerprint")::text ~ '^[0-9a-f]{64}$'::text)),
    CONSTRAINT "StrengthSessionAccountingSnapshot_positive_revisions" CHECK ((("snapshotRevision" > 0) AND ("accountingInputRevision" > 0)))
);


--
-- Name: StrengthSessionAccountingSnapshot_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public."StrengthSessionAccountingSnapshot_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: StrengthSessionAccountingSnapshot_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public."StrengthSessionAccountingSnapshot_id_seq" OWNED BY public."StrengthSessionAccountingSnapshot".id;


--
-- Name: StrengthSessionExercise; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."StrengthSessionExercise" (
    id integer NOT NULL,
    "sessionId" integer NOT NULL,
    "sourceExerciseCatalogId" integer,
    "snapshotExerciseName" character varying(200) NOT NULL,
    "sortOrder" integer NOT NULL,
    "plannedSets" integer NOT NULL,
    "resistanceType" character varying(32) NOT NULL,
    "muscleMappingSnapshot" jsonb,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) with time zone NOT NULL,
    origin character varying(20) DEFAULT 'PLANNED'::character varying NOT NULL,
    "loadAccountingConfigSnapshot" jsonb,
    "profileId" integer NOT NULL,
    "plannedRepsMin" integer,
    "plannedRepsMax" integer,
    "plannedRir" integer,
    CONSTRAINT "StrengthSessionExercise_planned_reps_positive_check" CHECK (((("plannedRepsMin" IS NULL) OR ("plannedRepsMin" > 0)) AND (("plannedRepsMax" IS NULL) OR ("plannedRepsMax" > 0)) AND (("plannedRepsMin" IS NULL) OR ("plannedRepsMax" IS NULL) OR ("plannedRepsMin" <= "plannedRepsMax")))),
    CONSTRAINT "StrengthSessionExercise_planned_rir_check" CHECK ((("plannedRir" IS NULL) OR (("plannedRir" >= 0) AND ("plannedRir" <= 10))))
);


--
-- Name: StrengthSessionExercise_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public."StrengthSessionExercise_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: StrengthSessionExercise_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public."StrengthSessionExercise_id_seq" OWNED BY public."StrengthSessionExercise".id;


--
-- Name: StrengthSet; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."StrengthSet" (
    id integer NOT NULL,
    "sessionExerciseId" integer NOT NULL,
    "setNumber" integer NOT NULL,
    reps integer NOT NULL,
    "weightKg" numeric(8,2),
    "bandNominalResistanceKg" numeric(8,2),
    "completedAt" timestamp(3) with time zone,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) with time zone NOT NULL,
    comment character varying(280),
    rir integer,
    "loadAccountingOverride" jsonb,
    "restBeforeSeconds" integer,
    CONSTRAINT "StrengthSet_rest_before_seconds_check" CHECK ((("restBeforeSeconds" IS NULL) OR (("restBeforeSeconds" >= 0) AND ("restBeforeSeconds" <= 86400))))
);


--
-- Name: StrengthSet_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public."StrengthSet_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: StrengthSet_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public."StrengthSet_id_seq" OWNED BY public."StrengthSet".id;


--
-- Name: TrainingProgram; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."TrainingProgram" (
    id integer NOT NULL,
    "profileId" integer NOT NULL,
    name character varying(160) NOT NULL,
    "archivedAt" timestamp(3) with time zone,
    "currentVersionId" integer,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) with time zone NOT NULL
);


--
-- Name: TrainingProgramVersion; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."TrainingProgramVersion" (
    id integer NOT NULL,
    "programId" integer NOT NULL,
    "versionNumber" integer NOT NULL,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "profileId" integer NOT NULL
);


--
-- Name: TrainingProgramVersion_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public."TrainingProgramVersion_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: TrainingProgramVersion_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public."TrainingProgramVersion_id_seq" OWNED BY public."TrainingProgramVersion".id;


--
-- Name: TrainingProgram_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public."TrainingProgram_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: TrainingProgram_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public."TrainingProgram_id_seq" OWNED BY public."TrainingProgram".id;


--
-- Name: TrainingRefreshJob; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."TrainingRefreshJob" (
    "profileId" integer NOT NULL,
    "requestedGeneration" integer DEFAULT 0 NOT NULL,
    "completedGeneration" integer DEFAULT 0 NOT NULL,
    "dueAt" timestamp(3) with time zone,
    "dirtyFromDate" character varying(10),
    "dirtyToDate" character varying(10),
    "affectedSessionIds" integer[] DEFAULT ARRAY[]::integer[] NOT NULL,
    "leaseToken" character varying(36),
    "leaseUntil" timestamp(3) with time zone,
    "nextAttemptAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "attemptCount" integer DEFAULT 0 NOT NULL,
    "lastAttemptAt" timestamp(3) with time zone,
    "lastErrorType" character varying(100),
    "lastErrorAt" timestamp(3) with time zone,
    "lastProgressStage" character varying(80),
    "lastProgressAt" timestamp(3) with time zone,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    CONSTRAINT "TrainingRefreshJob_attemptCount_check" CHECK (("attemptCount" >= 0)),
    CONSTRAINT "TrainingRefreshJob_generation_check" CHECK ((("requestedGeneration" >= 0) AND ("completedGeneration" >= 0) AND ("completedGeneration" <= "requestedGeneration")))
);


--
-- Name: TrainingSetCreateOperation; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."TrainingSetCreateOperation" (
    "profileId" integer NOT NULL,
    "operationId" character varying(36) NOT NULL,
    "payloadVersion" integer DEFAULT 1 NOT NULL,
    "payloadDigest" character varying(64) NOT NULL,
    "sessionId" integer NOT NULL,
    "exerciseId" integer NOT NULL,
    "canonicalSetId" integer,
    state character varying(16) DEFAULT 'PENDING'::character varying NOT NULL,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    CONSTRAINT "TrainingSetCreateOperation_payloadVersion_check" CHECK (("payloadVersion" = 1)),
    CONSTRAINT "TrainingSetCreateOperation_result_check" CHECK (((((state)::text = ANY ((ARRAY['PENDING'::character varying, 'REJECTED'::character varying])::text[])) AND ("canonicalSetId" IS NULL)) OR (((state)::text = ANY ((ARRAY['COMMITTED'::character varying, 'TOMBSTONED'::character varying])::text[])) AND ("canonicalSetId" IS NOT NULL)))),
    CONSTRAINT "TrainingSetCreateOperation_state_check" CHECK (((state)::text = ANY ((ARRAY['PENDING'::character varying, 'COMMITTED'::character varying, 'TOMBSTONED'::character varying, 'REJECTED'::character varying])::text[]))),
    CONSTRAINT "TrainingSetCreateOperation_target_check" CHECK ((("sessionId" > 0) AND ("exerciseId" > 0)))
);


--
-- Name: TrainingSourceChange; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."TrainingSourceChange" (
    "sourceChangeId" character varying(36) NOT NULL,
    "profileId" integer NOT NULL,
    generation integer NOT NULL,
    "operationKind" character varying(50) NOT NULL,
    "schemaVersion" integer DEFAULT 1 NOT NULL,
    "evidenceComplete" boolean DEFAULT true NOT NULL,
    "affectedSessionIds" integer[] DEFAULT ARRAY[]::integer[] NOT NULL,
    "affectedExerciseIds" integer[] DEFAULT ARRAY[]::integer[] NOT NULL,
    "affectedSetIds" integer[] DEFAULT ARRAY[]::integer[] NOT NULL,
    "oldSourceIdentity" jsonb,
    "newSourceIdentity" jsonb,
    "oldEventInstants" jsonb,
    "newEventInstants" jsonb,
    "oldModelDates" character varying(10)[] DEFAULT (ARRAY[]::character varying[])::character varying(10)[] NOT NULL,
    "newModelDates" character varying(10)[] DEFAULT (ARRAY[]::character varying[])::character varying(10)[] NOT NULL,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "acknowledgedAt" timestamp(3) with time zone,
    "publicationBlockSourceKeys" character varying(100)[] DEFAULT (ARRAY[]::character varying[])::character varying(100)[] NOT NULL,
    "affectedWorkoutIds" integer[] DEFAULT ARRAY[]::integer[] NOT NULL,
    CONSTRAINT "TrainingSourceChange_generation_check" CHECK ((generation > 0)),
    CONSTRAINT "TrainingSourceChange_schemaVersion_check" CHECK (("schemaVersion" > 0))
);


--
-- Name: UnifiedExperimentalPhysiologyState; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."UnifiedExperimentalPhysiologyState" (
    id integer NOT NULL,
    "profileId" integer NOT NULL,
    date character varying(10) NOT NULL,
    "modelRevision" character varying(120) NOT NULL,
    "sourceFingerprint" character varying(64) NOT NULL,
    "priorStateFingerprint" character varying(64),
    "resultFingerprint" character varying(64) NOT NULL,
    "qualityStatus" character varying(30) NOT NULL,
    "gapSeverity" character varying(30) NOT NULL,
    state jsonb NOT NULL,
    deltas jsonb NOT NULL,
    uncertainty jsonb NOT NULL,
    reconciliation jsonb NOT NULL,
    "energyLedger" jsonb NOT NULL,
    "sourceLineage" jsonb NOT NULL,
    diagnostics jsonb NOT NULL,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) with time zone NOT NULL
);


--
-- Name: UnifiedExperimentalPhysiologyStateV2; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."UnifiedExperimentalPhysiologyStateV2" (
    id integer NOT NULL,
    "profileId" integer NOT NULL,
    "modelEpisodeId" integer NOT NULL,
    date character varying(10) NOT NULL,
    "boundaryAt" timestamp(3) with time zone NOT NULL,
    "modelRevision" character varying(120) NOT NULL,
    "sourceFingerprint" character varying(64) NOT NULL,
    "priorStateFingerprint" character varying(64),
    "resultFingerprint" character varying(64) NOT NULL,
    "qualityStatus" character varying(30) NOT NULL,
    "gapSeverity" character varying(30) NOT NULL,
    state jsonb NOT NULL,
    deltas jsonb NOT NULL,
    uncertainty jsonb NOT NULL,
    reconciliation jsonb NOT NULL,
    "energyLedger" jsonb NOT NULL,
    "sourceLineage" jsonb NOT NULL,
    diagnostics jsonb NOT NULL,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) with time zone NOT NULL
);


--
-- Name: UnifiedExperimentalPhysiologyStateV2_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public."UnifiedExperimentalPhysiologyStateV2_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: UnifiedExperimentalPhysiologyStateV2_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public."UnifiedExperimentalPhysiologyStateV2_id_seq" OWNED BY public."UnifiedExperimentalPhysiologyStateV2".id;


--
-- Name: UnifiedExperimentalPhysiologyState_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public."UnifiedExperimentalPhysiologyState_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: UnifiedExperimentalPhysiologyState_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public."UnifiedExperimentalPhysiologyState_id_seq" OWNED BY public."UnifiedExperimentalPhysiologyState".id;


--
-- Name: UnifiedPublicationBlock; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."UnifiedPublicationBlock" (
    "profileId" integer NOT NULL,
    source character varying(20) NOT NULL,
    "sourceKey" character varying(100) NOT NULL,
    "fromDate" character varying(10) NOT NULL,
    revision integer DEFAULT 1 NOT NULL,
    "updatedAt" timestamp(3) with time zone NOT NULL,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "ownerToken" character varying(36),
    "ownerLeaseUntil" timestamp(3) with time zone,
    CONSTRAINT "UnifiedPublicationBlock_sourceKey_check" CHECK ((length(("sourceKey")::text) > 0)),
    CONSTRAINT "UnifiedPublicationBlock_source_check" CHECK (((source)::text = ANY ((ARRAY['health'::character varying, 'day'::character varying, 'training'::character varying, 'stepper'::character varying, 'active_energy'::character varying])::text[])))
);


--
-- Name: User; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."User" (
    id character varying(36) NOT NULL,
    name character varying(120) NOT NULL,
    email character varying(320) NOT NULL,
    "emailVerified" boolean DEFAULT false NOT NULL,
    image text,
    "passwordChangeRequired" boolean DEFAULT false NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL
);


--
-- Name: Verification; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."Verification" (
    id character varying(36) NOT NULL,
    identifier character varying(320) NOT NULL,
    value text NOT NULL,
    "expiresAt" timestamp(3) without time zone NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL
);


--
-- Name: WorkInterval; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."WorkInterval" (
    id integer NOT NULL,
    date character varying(10) NOT NULL,
    "startAt" timestamp(3) with time zone NOT NULL,
    "endAt" timestamp(3) with time zone NOT NULL,
    timezone character varying(100) NOT NULL,
    category character varying(50) NOT NULL,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) with time zone NOT NULL,
    "breakMinutes" integer,
    "profileId" integer NOT NULL,
    CONSTRAINT "WorkInterval_break_within_interval" CHECK ((("breakMinutes" IS NULL) OR (("breakMinutes" >= 0) AND (("breakMinutes")::numeric < (EXTRACT(epoch FROM ("endAt" - "startAt")) / (60)::numeric))))),
    CONSTRAINT "WorkInterval_positive_duration" CHECK (("endAt" > "startAt"))
);


--
-- Name: WorkInterval_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public."WorkInterval_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: WorkInterval_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public."WorkInterval_id_seq" OWNED BY public."WorkInterval".id;


--
-- Name: Workout; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."Workout" (
    id integer NOT NULL,
    "dailyHealthDataId" integer NOT NULL,
    "externalId" text,
    type text NOT NULL,
    "startAt" timestamp(3) without time zone NOT NULL,
    "endAt" timestamp(3) without time zone NOT NULL,
    "durationMinutes" double precision,
    "energyKcal" double precision,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL,
    "activeEnergyKcal" double precision,
    "sourceIdentity" character varying(320) NOT NULL,
    "syncProtected" boolean DEFAULT false NOT NULL,
    "hiddenFromHistory" boolean DEFAULT false NOT NULL,
    "manualStepCount" integer,
    "manualActiveEnergyKcal" double precision,
    "supersededByWorkoutId" integer,
    "supersededAt" timestamp(3) with time zone,
    "supersessionReason" character varying(80),
    "profileId" integer NOT NULL
);


--
-- Name: Workout_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public."Workout_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: Workout_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public."Workout_id_seq" OWNED BY public."Workout".id;


--
-- Name: profile_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.profile_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: profile_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.profile_id_seq OWNED BY public."Profile".id;


--
-- Name: ActivationRollbackEntry id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."ActivationRollbackEntry" ALTER COLUMN id SET DEFAULT nextval('public."ActivationRollbackEntry_id_seq"'::regclass);


--
-- Name: ActiveEnergyCandidate id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."ActiveEnergyCandidate" ALTER COLUMN id SET DEFAULT nextval('public."ActiveEnergyCandidate_id_seq"'::regclass);


--
-- Name: ActiveEnergyCanonicalEvent id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."ActiveEnergyCanonicalEvent" ALTER COLUMN id SET DEFAULT nextval('public."ActiveEnergyCanonicalEvent_id_seq"'::regclass);


--
-- Name: ActiveEnergyEventAlias id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."ActiveEnergyEventAlias" ALTER COLUMN id SET DEFAULT nextval('public."ActiveEnergyEventAlias_id_seq"'::regclass);


--
-- Name: ActiveEnergyResolutionRevision id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."ActiveEnergyResolutionRevision" ALTER COLUMN id SET DEFAULT nextval('public."ActiveEnergyResolutionRevision_id_seq"'::regclass);


--
-- Name: DailyHealthData id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."DailyHealthData" ALTER COLUMN id SET DEFAULT nextval('public."DailyHealthData_id_seq"'::regclass);


--
-- Name: DailyModelState id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."DailyModelState" ALTER COLUMN id SET DEFAULT nextval('public."DailyModelState_id_seq"'::regclass);


--
-- Name: ExerciseCatalog id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."ExerciseCatalog" ALTER COLUMN id SET DEFAULT nextval('public."ExerciseCatalog_id_seq"'::regclass);


--
-- Name: ExerciseLoadConfiguration id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."ExerciseLoadConfiguration" ALTER COLUMN id SET DEFAULT nextval('public."ExerciseLoadConfiguration_id_seq"'::regclass);


--
-- Name: ExperimentalCessationDetrainingShadow id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."ExperimentalCessationDetrainingShadow" ALTER COLUMN id SET DEFAULT nextval('public."ExperimentalCessationDetrainingShadow_id_seq"'::regclass);


--
-- Name: ExperimentalFatWeightUncertaintyShadow id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."ExperimentalFatWeightUncertaintyShadow" ALTER COLUMN id SET DEFAULT nextval('public."ExperimentalFatWeightUncertaintyShadow_id_seq"'::regclass);


--
-- Name: ExperimentalFfmRetentionShadow id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."ExperimentalFfmRetentionShadow" ALTER COLUMN id SET DEFAULT nextval('public."ExperimentalFfmRetentionShadow_id_seq"'::regclass);


--
-- Name: ExperimentalGlycogenAssociatedWaterShadow id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."ExperimentalGlycogenAssociatedWaterShadow" ALTER COLUMN id SET DEFAULT nextval('public."ExperimentalGlycogenAssociatedWaterShadow_id_seq"'::regclass);


--
-- Name: ExperimentalGlycogenRepletionShadow id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."ExperimentalGlycogenRepletionShadow" ALTER COLUMN id SET DEFAULT nextval('public."ExperimentalGlycogenRepletionShadow_id_seq"'::regclass);


--
-- Name: ExperimentalGlycogenStateShadow id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."ExperimentalGlycogenStateShadow" ALTER COLUMN id SET DEFAULT nextval('public."ExperimentalGlycogenStateShadow_id_seq"'::regclass);


--
-- Name: ExperimentalLocalHypertrophyResponseShadow id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."ExperimentalLocalHypertrophyResponseShadow" ALTER COLUMN id SET DEFAULT nextval('public."ExperimentalLocalHypertrophyResponseShadow_id_seq"'::regclass);


--
-- Name: ExperimentalSkeletalMuscleDeltaShadow id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."ExperimentalSkeletalMuscleDeltaShadow" ALTER COLUMN id SET DEFAULT nextval('public."ExperimentalSkeletalMuscleDeltaShadow_id_seq"'::regclass);


--
-- Name: ExperimentalStepperActiveEnergyShadow id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."ExperimentalStepperActiveEnergyShadow" ALTER COLUMN id SET DEFAULT nextval('public."ExperimentalStepperActiveEnergyShadow_id_seq"'::regclass);


--
-- Name: ExperimentalStepperGlycogenDemandShadow id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."ExperimentalStepperGlycogenDemandShadow" ALTER COLUMN id SET DEFAULT nextval('public."ExperimentalStepperGlycogenDemandShadow_id_seq"'::regclass);


--
-- Name: ExperimentalStrengthEnergyShadow id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."ExperimentalStrengthEnergyShadow" ALTER COLUMN id SET DEFAULT nextval('public."ExperimentalStrengthEnergyShadow_id_seq"'::regclass);


--
-- Name: ExperimentalStrengthGlycogenDemandShadow id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."ExperimentalStrengthGlycogenDemandShadow" ALTER COLUMN id SET DEFAULT nextval('public."ExperimentalStrengthGlycogenDemandShadow_id_seq"'::regclass);


--
-- Name: ExperimentalTransientExerciseWaterShadow id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."ExperimentalTransientExerciseWaterShadow" ALTER COLUMN id SET DEFAULT nextval('public."ExperimentalTransientExerciseWaterShadow_id_seq"'::regclass);


--
-- Name: FatWeightShadowV1Result id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."FatWeightShadowV1Result" ALTER COLUMN id SET DEFAULT nextval('public."FatWeightShadowV1Result_id_seq"'::regclass);


--
-- Name: HealthActivityInterval id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."HealthActivityInterval" ALTER COLUMN id SET DEFAULT nextval('public."HealthActivityInterval_id_seq"'::regclass);


--
-- Name: HealthCheck id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."HealthCheck" ALTER COLUMN id SET DEFAULT nextval('public."HealthCheck_id_seq"'::regclass);


--
-- Name: HealthMetricSample id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."HealthMetricSample" ALTER COLUMN id SET DEFAULT nextval('public."HealthMetricSample_id_seq"'::regclass);


--
-- Name: HealthSyncAudit id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."HealthSyncAudit" ALTER COLUMN id SET DEFAULT nextval('public."HealthSyncAudit_id_seq"'::regclass);


--
-- Name: HealthSyncSnapshot id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."HealthSyncSnapshot" ALTER COLUMN id SET DEFAULT nextval('public."HealthSyncSnapshot_id_seq"'::regclass);


--
-- Name: HeartRateSample id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."HeartRateSample" ALTER COLUMN id SET DEFAULT nextval('public."HeartRateSample_id_seq"'::regclass);


--
-- Name: ModelEpisode id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."ModelEpisode" ALTER COLUMN id SET DEFAULT nextval('public."ModelEpisode_id_seq"'::regclass);


--
-- Name: ModelRecoveryRun id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."ModelRecoveryRun" ALTER COLUMN id SET DEFAULT nextval('public."ModelRecoveryRun_id_seq"'::regclass);


--
-- Name: ModelUnknownInterval id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."ModelUnknownInterval" ALTER COLUMN id SET DEFAULT nextval('public."ModelUnknownInterval_id_seq"'::regclass);


--
-- Name: PhysiologyV7DailyResult id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."PhysiologyV7DailyResult" ALTER COLUMN id SET DEFAULT nextval('public."PhysiologyV7DailyResult_id_seq"'::regclass);


--
-- Name: PhysiologyV7ShadowDiagnostic id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."PhysiologyV7ShadowDiagnostic" ALTER COLUMN id SET DEFAULT nextval('public."PhysiologyV7ShadowDiagnostic_id_seq"'::regclass);


--
-- Name: Profile id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."Profile" ALTER COLUMN id SET DEFAULT nextval('public.profile_id_seq'::regclass);


--
-- Name: ProgramExercise id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."ProgramExercise" ALTER COLUMN id SET DEFAULT nextval('public."ProgramExercise_id_seq"'::regclass);


--
-- Name: RestingHeartRateSample id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."RestingHeartRateSample" ALTER COLUMN id SET DEFAULT nextval('public."RestingHeartRateSample_id_seq"'::regclass);


--
-- Name: SleepSegment id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."SleepSegment" ALTER COLUMN id SET DEFAULT nextval('public."SleepSegment_id_seq"'::regclass);


--
-- Name: StepperEquipmentAssignment id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."StepperEquipmentAssignment" ALTER COLUMN id SET DEFAULT nextval('public."StepperEquipmentAssignment_id_seq"'::regclass);


--
-- Name: StepperReconciliationCandidate id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."StepperReconciliationCandidate" ALTER COLUMN id SET DEFAULT nextval('public."StepperReconciliationCandidate_id_seq"'::regclass);


--
-- Name: StepperReconciliationGroup id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."StepperReconciliationGroup" ALTER COLUMN id SET DEFAULT nextval('public."StepperReconciliationGroup_id_seq"'::regclass);


--
-- Name: StrengthDiaryProgramChange id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."StrengthDiaryProgramChange" ALTER COLUMN id SET DEFAULT nextval('public."StrengthDiaryProgramChange_id_seq"'::regclass);


--
-- Name: StrengthDiarySession id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."StrengthDiarySession" ALTER COLUMN id SET DEFAULT nextval('public."StrengthDiarySession_id_seq"'::regclass);


--
-- Name: StrengthSessionAccountingOperation id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."StrengthSessionAccountingOperation" ALTER COLUMN id SET DEFAULT nextval('public."StrengthSessionAccountingOperation_id_seq"'::regclass);


--
-- Name: StrengthSessionAccountingSnapshot id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."StrengthSessionAccountingSnapshot" ALTER COLUMN id SET DEFAULT nextval('public."StrengthSessionAccountingSnapshot_id_seq"'::regclass);


--
-- Name: StrengthSessionExercise id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."StrengthSessionExercise" ALTER COLUMN id SET DEFAULT nextval('public."StrengthSessionExercise_id_seq"'::regclass);


--
-- Name: StrengthSet id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."StrengthSet" ALTER COLUMN id SET DEFAULT nextval('public."StrengthSet_id_seq"'::regclass);


--
-- Name: TrainingProgram id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."TrainingProgram" ALTER COLUMN id SET DEFAULT nextval('public."TrainingProgram_id_seq"'::regclass);


--
-- Name: TrainingProgramVersion id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."TrainingProgramVersion" ALTER COLUMN id SET DEFAULT nextval('public."TrainingProgramVersion_id_seq"'::regclass);


--
-- Name: UnifiedExperimentalPhysiologyState id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."UnifiedExperimentalPhysiologyState" ALTER COLUMN id SET DEFAULT nextval('public."UnifiedExperimentalPhysiologyState_id_seq"'::regclass);


--
-- Name: UnifiedExperimentalPhysiologyStateV2 id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."UnifiedExperimentalPhysiologyStateV2" ALTER COLUMN id SET DEFAULT nextval('public."UnifiedExperimentalPhysiologyStateV2_id_seq"'::regclass);


--
-- Name: WorkInterval id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."WorkInterval" ALTER COLUMN id SET DEFAULT nextval('public."WorkInterval_id_seq"'::regclass);


--
-- Name: Workout id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."Workout" ALTER COLUMN id SET DEFAULT nextval('public."Workout_id_seq"'::regclass);


--
-- Name: Account Account_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."Account"
    ADD CONSTRAINT "Account_pkey" PRIMARY KEY (id);


--
-- Name: ActivationRollbackEntry ActivationRollbackEntry_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."ActivationRollbackEntry"
    ADD CONSTRAINT "ActivationRollbackEntry_pkey" PRIMARY KEY (id);


--
-- Name: ActiveEnergyCandidate ActiveEnergyCandidate_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."ActiveEnergyCandidate"
    ADD CONSTRAINT "ActiveEnergyCandidate_pkey" PRIMARY KEY (id);


--
-- Name: ActiveEnergyCanonicalEvent ActiveEnergyCanonicalEvent_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."ActiveEnergyCanonicalEvent"
    ADD CONSTRAINT "ActiveEnergyCanonicalEvent_pkey" PRIMARY KEY (id);


--
-- Name: ActiveEnergyCanonicalEvent ActiveEnergyCanonicalEvent_profileId_logicalEventKey_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."ActiveEnergyCanonicalEvent"
    ADD CONSTRAINT "ActiveEnergyCanonicalEvent_profileId_logicalEventKey_key" UNIQUE ("profileId", "logicalEventKey");


--
-- Name: ActiveEnergyEventAlias ActiveEnergyEventAlias_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."ActiveEnergyEventAlias"
    ADD CONSTRAINT "ActiveEnergyEventAlias_pkey" PRIMARY KEY (id);


--
-- Name: ActiveEnergyEventAlias ActiveEnergyEventAlias_profileId_sourceType_sourceId_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."ActiveEnergyEventAlias"
    ADD CONSTRAINT "ActiveEnergyEventAlias_profileId_sourceType_sourceId_key" UNIQUE ("profileId", "sourceType", "sourceId");


--
-- Name: ActiveEnergyResolutionRevision ActiveEnergyResolutionRevision_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."ActiveEnergyResolutionRevision"
    ADD CONSTRAINT "ActiveEnergyResolutionRevision_pkey" PRIMARY KEY (id);


--
-- Name: AuthRateLimitBucket AuthRateLimitBucket_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."AuthRateLimitBucket"
    ADD CONSTRAINT "AuthRateLimitBucket_pkey" PRIMARY KEY ("bucketKey");


--
-- Name: DailyHealthData DailyHealthData_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."DailyHealthData"
    ADD CONSTRAINT "DailyHealthData_pkey" PRIMARY KEY (id);


--
-- Name: DailyModelState DailyModelState_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."DailyModelState"
    ADD CONSTRAINT "DailyModelState_pkey" PRIMARY KEY (id);


--
-- Name: ExerciseCatalog ExerciseCatalog_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."ExerciseCatalog"
    ADD CONSTRAINT "ExerciseCatalog_pkey" PRIMARY KEY (id);


--
-- Name: ExerciseLoadConfiguration ExerciseLoadConfiguration_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."ExerciseLoadConfiguration"
    ADD CONSTRAINT "ExerciseLoadConfiguration_pkey" PRIMARY KEY (id);


--
-- Name: ExperimentalCessationDetrainingShadow ExperimentalCessationDetrainingShadow_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."ExperimentalCessationDetrainingShadow"
    ADD CONSTRAINT "ExperimentalCessationDetrainingShadow_pkey" PRIMARY KEY (id);


--
-- Name: ExperimentalFatWeightUncertaintyShadow ExperimentalFatWeightUncertaintyShadow_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."ExperimentalFatWeightUncertaintyShadow"
    ADD CONSTRAINT "ExperimentalFatWeightUncertaintyShadow_pkey" PRIMARY KEY (id);


--
-- Name: ExperimentalFfmRetentionShadow ExperimentalFfmRetentionShadow_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."ExperimentalFfmRetentionShadow"
    ADD CONSTRAINT "ExperimentalFfmRetentionShadow_pkey" PRIMARY KEY (id);


--
-- Name: ExperimentalGlycogenAssociatedWaterShadow ExperimentalGlycogenAssociatedWaterShadow_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."ExperimentalGlycogenAssociatedWaterShadow"
    ADD CONSTRAINT "ExperimentalGlycogenAssociatedWaterShadow_pkey" PRIMARY KEY (id);


--
-- Name: ExperimentalGlycogenRepletionShadow ExperimentalGlycogenRepletionShadow_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."ExperimentalGlycogenRepletionShadow"
    ADD CONSTRAINT "ExperimentalGlycogenRepletionShadow_pkey" PRIMARY KEY (id);


--
-- Name: ExperimentalGlycogenStateShadow ExperimentalGlycogenStateShadow_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."ExperimentalGlycogenStateShadow"
    ADD CONSTRAINT "ExperimentalGlycogenStateShadow_pkey" PRIMARY KEY (id);


--
-- Name: ExperimentalLocalHypertrophyResponseShadow ExperimentalLocalHypertrophyResponseShadow_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."ExperimentalLocalHypertrophyResponseShadow"
    ADD CONSTRAINT "ExperimentalLocalHypertrophyResponseShadow_pkey" PRIMARY KEY (id);


--
-- Name: ExperimentalSkeletalMuscleDeltaShadow ExperimentalSkeletalMuscleDeltaShadow_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."ExperimentalSkeletalMuscleDeltaShadow"
    ADD CONSTRAINT "ExperimentalSkeletalMuscleDeltaShadow_pkey" PRIMARY KEY (id);


--
-- Name: ExperimentalStepperActiveEnergyShadow ExperimentalStepperActiveEnergyShadow_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."ExperimentalStepperActiveEnergyShadow"
    ADD CONSTRAINT "ExperimentalStepperActiveEnergyShadow_pkey" PRIMARY KEY (id);


--
-- Name: ExperimentalStepperGlycogenDemandShadow ExperimentalStepperGlycogenDemandShadow_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."ExperimentalStepperGlycogenDemandShadow"
    ADD CONSTRAINT "ExperimentalStepperGlycogenDemandShadow_pkey" PRIMARY KEY (id);


--
-- Name: ExperimentalStrengthEnergyShadow ExperimentalStrengthEnergyShadow_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."ExperimentalStrengthEnergyShadow"
    ADD CONSTRAINT "ExperimentalStrengthEnergyShadow_pkey" PRIMARY KEY (id);


--
-- Name: ExperimentalStrengthGlycogenDemandShadow ExperimentalStrengthGlycogenDemandShadow_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."ExperimentalStrengthGlycogenDemandShadow"
    ADD CONSTRAINT "ExperimentalStrengthGlycogenDemandShadow_pkey" PRIMARY KEY (id);


--
-- Name: ExperimentalTransientExerciseWaterShadow ExperimentalTransientExerciseWaterShadow_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."ExperimentalTransientExerciseWaterShadow"
    ADD CONSTRAINT "ExperimentalTransientExerciseWaterShadow_pkey" PRIMARY KEY (id);


--
-- Name: FatWeightShadowV1Result FatWeightShadowV1Result_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."FatWeightShadowV1Result"
    ADD CONSTRAINT "FatWeightShadowV1Result_pkey" PRIMARY KEY (id);


--
-- Name: HealthActivityInterval HealthActivityInterval_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."HealthActivityInterval"
    ADD CONSTRAINT "HealthActivityInterval_pkey" PRIMARY KEY (id);


--
-- Name: HealthCheck HealthCheck_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."HealthCheck"
    ADD CONSTRAINT "HealthCheck_pkey" PRIMARY KEY (id);


--
-- Name: HealthMetricSample HealthMetricSample_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."HealthMetricSample"
    ADD CONSTRAINT "HealthMetricSample_pkey" PRIMARY KEY (id);


--
-- Name: HealthSyncAudit HealthSyncAudit_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."HealthSyncAudit"
    ADD CONSTRAINT "HealthSyncAudit_pkey" PRIMARY KEY (id);


--
-- Name: HealthSyncRefreshJob HealthSyncRefreshJob_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."HealthSyncRefreshJob"
    ADD CONSTRAINT "HealthSyncRefreshJob_pkey" PRIMARY KEY ("profileId");


--
-- Name: HealthSyncSnapshot HealthSyncSnapshot_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."HealthSyncSnapshot"
    ADD CONSTRAINT "HealthSyncSnapshot_pkey" PRIMARY KEY (id);


--
-- Name: HeartRateSample HeartRateSample_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."HeartRateSample"
    ADD CONSTRAINT "HeartRateSample_pkey" PRIMARY KEY (id);


--
-- Name: ModelEpisode ModelEpisode_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."ModelEpisode"
    ADD CONSTRAINT "ModelEpisode_pkey" PRIMARY KEY (id);


--
-- Name: ModelRecoveryRun ModelRecoveryRun_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."ModelRecoveryRun"
    ADD CONSTRAINT "ModelRecoveryRun_pkey" PRIMARY KEY (id);


--
-- Name: ModelUnknownInterval ModelUnknownInterval_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."ModelUnknownInterval"
    ADD CONSTRAINT "ModelUnknownInterval_pkey" PRIMARY KEY (id);


--
-- Name: PhysiologyV7DailyResult PhysiologyV7DailyResult_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."PhysiologyV7DailyResult"
    ADD CONSTRAINT "PhysiologyV7DailyResult_pkey" PRIMARY KEY (id);


--
-- Name: PhysiologyV7Lifecycle PhysiologyV7Lifecycle_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."PhysiologyV7Lifecycle"
    ADD CONSTRAINT "PhysiologyV7Lifecycle_pkey" PRIMARY KEY ("profileId");


--
-- Name: PhysiologyV7ShadowDiagnostic PhysiologyV7ShadowDiagnostic_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."PhysiologyV7ShadowDiagnostic"
    ADD CONSTRAINT "PhysiologyV7ShadowDiagnostic_pkey" PRIMARY KEY (id);


--
-- Name: ProfileApiKey ProfileApiKey_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."ProfileApiKey"
    ADD CONSTRAINT "ProfileApiKey_pkey" PRIMARY KEY (id);


--
-- Name: Profile Profile_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."Profile"
    ADD CONSTRAINT "Profile_pkey" PRIMARY KEY (id);


--
-- Name: ProgramExercise ProgramExercise_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."ProgramExercise"
    ADD CONSTRAINT "ProgramExercise_pkey" PRIMARY KEY (id);


--
-- Name: RestingHeartRateSample RestingHeartRateSample_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."RestingHeartRateSample"
    ADD CONSTRAINT "RestingHeartRateSample_pkey" PRIMARY KEY (id);


--
-- Name: Session Session_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."Session"
    ADD CONSTRAINT "Session_pkey" PRIMARY KEY (id);


--
-- Name: SleepSegment SleepSegment_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."SleepSegment"
    ADD CONSTRAINT "SleepSegment_pkey" PRIMARY KEY (id);


--
-- Name: StepperCreateOperation StepperCreateOperation_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."StepperCreateOperation"
    ADD CONSTRAINT "StepperCreateOperation_pkey" PRIMARY KEY ("profileId", "operationId");


--
-- Name: StepperEquipmentAssignment StepperEquipmentAssignment_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."StepperEquipmentAssignment"
    ADD CONSTRAINT "StepperEquipmentAssignment_pkey" PRIMARY KEY (id);


--
-- Name: StepperReconciliationCandidate StepperReconciliationCandidate_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."StepperReconciliationCandidate"
    ADD CONSTRAINT "StepperReconciliationCandidate_pkey" PRIMARY KEY (id);


--
-- Name: StepperReconciliationGroup StepperReconciliationGroup_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."StepperReconciliationGroup"
    ADD CONSTRAINT "StepperReconciliationGroup_pkey" PRIMARY KEY (id);


--
-- Name: StrengthDiaryProgramChange StrengthDiaryProgramChange_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."StrengthDiaryProgramChange"
    ADD CONSTRAINT "StrengthDiaryProgramChange_pkey" PRIMARY KEY (id);


--
-- Name: StrengthDiarySession StrengthDiarySession_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."StrengthDiarySession"
    ADD CONSTRAINT "StrengthDiarySession_pkey" PRIMARY KEY (id);


--
-- Name: StrengthSessionAccountingOperation StrengthSessionAccountingOperation_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."StrengthSessionAccountingOperation"
    ADD CONSTRAINT "StrengthSessionAccountingOperation_pkey" PRIMARY KEY (id);


--
-- Name: StrengthSessionAccountingOperation StrengthSessionAccountingOperation_sessionId_idempotencyKey_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."StrengthSessionAccountingOperation"
    ADD CONSTRAINT "StrengthSessionAccountingOperation_sessionId_idempotencyKey_key" UNIQUE ("sessionId", "idempotencyKey");


--
-- Name: StrengthSessionAccountingSnapshot StrengthSessionAccountingSnapshot_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."StrengthSessionAccountingSnapshot"
    ADD CONSTRAINT "StrengthSessionAccountingSnapshot_pkey" PRIMARY KEY (id);


--
-- Name: StrengthSessionAccountingSnapshot StrengthSessionAccountingSnapshot_sessionId_snapshotRevisio_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."StrengthSessionAccountingSnapshot"
    ADD CONSTRAINT "StrengthSessionAccountingSnapshot_sessionId_snapshotRevisio_key" UNIQUE ("sessionId", "snapshotRevision");


--
-- Name: StrengthSessionExercise StrengthSessionExercise_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."StrengthSessionExercise"
    ADD CONSTRAINT "StrengthSessionExercise_pkey" PRIMARY KEY (id);


--
-- Name: StrengthSet StrengthSet_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."StrengthSet"
    ADD CONSTRAINT "StrengthSet_pkey" PRIMARY KEY (id);


--
-- Name: TrainingProgramVersion TrainingProgramVersion_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."TrainingProgramVersion"
    ADD CONSTRAINT "TrainingProgramVersion_pkey" PRIMARY KEY (id);


--
-- Name: TrainingProgram TrainingProgram_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."TrainingProgram"
    ADD CONSTRAINT "TrainingProgram_pkey" PRIMARY KEY (id);


--
-- Name: TrainingRefreshJob TrainingRefreshJob_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."TrainingRefreshJob"
    ADD CONSTRAINT "TrainingRefreshJob_pkey" PRIMARY KEY ("profileId");


--
-- Name: TrainingSetCreateOperation TrainingSetCreateOperation_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."TrainingSetCreateOperation"
    ADD CONSTRAINT "TrainingSetCreateOperation_pkey" PRIMARY KEY ("profileId", "operationId");


--
-- Name: TrainingSourceChange TrainingSourceChange_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."TrainingSourceChange"
    ADD CONSTRAINT "TrainingSourceChange_pkey" PRIMARY KEY ("sourceChangeId");


--
-- Name: UnifiedExperimentalPhysiologyStateV2 UnifiedExperimentalPhysiologyStateV2_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."UnifiedExperimentalPhysiologyStateV2"
    ADD CONSTRAINT "UnifiedExperimentalPhysiologyStateV2_pkey" PRIMARY KEY (id);


--
-- Name: UnifiedExperimentalPhysiologyState UnifiedExperimentalPhysiologyState_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."UnifiedExperimentalPhysiologyState"
    ADD CONSTRAINT "UnifiedExperimentalPhysiologyState_pkey" PRIMARY KEY (id);


--
-- Name: UnifiedPublicationBlock UnifiedPublicationBlock_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."UnifiedPublicationBlock"
    ADD CONSTRAINT "UnifiedPublicationBlock_pkey" PRIMARY KEY ("profileId", source, "sourceKey");


--
-- Name: User User_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."User"
    ADD CONSTRAINT "User_pkey" PRIMARY KEY (id);


--
-- Name: Verification Verification_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."Verification"
    ADD CONSTRAINT "Verification_pkey" PRIMARY KEY (id);


--
-- Name: WorkInterval WorkInterval_no_overlap; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."WorkInterval"
    ADD CONSTRAINT "WorkInterval_no_overlap" EXCLUDE USING gist (tstzrange("startAt", "endAt", '[)'::text) WITH &&);


--
-- Name: WorkInterval WorkInterval_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."WorkInterval"
    ADD CONSTRAINT "WorkInterval_pkey" PRIMARY KEY (id);


--
-- Name: Workout Workout_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."Workout"
    ADD CONSTRAINT "Workout_pkey" PRIMARY KEY (id);


--
-- Name: Account_userId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "Account_userId_idx" ON public."Account" USING btree ("userId");


--
-- Name: ActivationRollbackEntry_generationId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "ActivationRollbackEntry_generationId_idx" ON public."ActivationRollbackEntry" USING btree ("generationId");


--
-- Name: ActiveEnergyCandidate_profileId_eventId_createdAt_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "ActiveEnergyCandidate_profileId_eventId_createdAt_idx" ON public."ActiveEnergyCandidate" USING btree ("profileId", "eventId", "createdAt");


--
-- Name: ActiveEnergyCandidate_profileId_eventId_source_sourceIdenti_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "ActiveEnergyCandidate_profileId_eventId_source_sourceIdenti_key" ON public."ActiveEnergyCandidate" USING btree ("profileId", "eventId", source, "sourceIdentity", "sourceFingerprint");


--
-- Name: ActiveEnergyCanonicalEvent_profileId_id_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "ActiveEnergyCanonicalEvent_profileId_id_key" ON public."ActiveEnergyCanonicalEvent" USING btree ("profileId", id);


--
-- Name: ActiveEnergyCanonicalEvent_profileId_modelDate_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "ActiveEnergyCanonicalEvent_profileId_modelDate_idx" ON public."ActiveEnergyCanonicalEvent" USING btree ("profileId", "modelDate");


--
-- Name: ActiveEnergyCanonicalEvent_profileId_occurrenceAt_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "ActiveEnergyCanonicalEvent_profileId_occurrenceAt_idx" ON public."ActiveEnergyCanonicalEvent" USING btree ("profileId", "occurrenceAt");


--
-- Name: ActiveEnergyCanonicalEvent_supersededByEventId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "ActiveEnergyCanonicalEvent_supersededByEventId_idx" ON public."ActiveEnergyCanonicalEvent" USING btree ("supersededByEventId");


--
-- Name: ActiveEnergyEventAlias_eventId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "ActiveEnergyEventAlias_eventId_idx" ON public."ActiveEnergyEventAlias" USING btree ("eventId");


--
-- Name: ActiveEnergyResolutionRevision_profileId_eventId_resolution_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "ActiveEnergyResolutionRevision_profileId_eventId_resolution_idx" ON public."ActiveEnergyResolutionRevision" USING btree ("profileId", "eventId", "resolutionFingerprint");


--
-- Name: ActiveEnergyResolutionRevision_profileId_eventId_revision_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "ActiveEnergyResolutionRevision_profileId_eventId_revision_key" ON public."ActiveEnergyResolutionRevision" USING btree ("profileId", "eventId", revision);


--
-- Name: AuthRateLimitBucket_windowStart_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "AuthRateLimitBucket_windowStart_idx" ON public."AuthRateLimitBucket" USING btree ("windowStart");


--
-- Name: DailyHealthData_profileId_date_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "DailyHealthData_profileId_date_key" ON public."DailyHealthData" USING btree ("profileId", date);


--
-- Name: DailyHealthData_profileId_id_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "DailyHealthData_profileId_id_key" ON public."DailyHealthData" USING btree ("profileId", id);


--
-- Name: DailyModelState_date_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "DailyModelState_date_idx" ON public."DailyModelState" USING btree (date);


--
-- Name: DailyModelState_episodeId_date_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "DailyModelState_episodeId_date_idx" ON public."DailyModelState" USING btree ("episodeId", date);


--
-- Name: DailyModelState_episodeId_date_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "DailyModelState_episodeId_date_key" ON public."DailyModelState" USING btree ("episodeId", date);


--
-- Name: ExerciseCatalog_currentLoadAccountingConfigId_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "ExerciseCatalog_currentLoadAccountingConfigId_key" ON public."ExerciseCatalog" USING btree ("currentLoadAccountingConfigId");


--
-- Name: ExerciseCatalog_profileId_currentLoadAccountingConfigId_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "ExerciseCatalog_profileId_currentLoadAccountingConfigId_key" ON public."ExerciseCatalog" USING btree ("profileId", "currentLoadAccountingConfigId");


--
-- Name: ExerciseCatalog_profileId_id_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "ExerciseCatalog_profileId_id_key" ON public."ExerciseCatalog" USING btree ("profileId", id);


--
-- Name: ExerciseCatalog_profileId_isActive_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "ExerciseCatalog_profileId_isActive_idx" ON public."ExerciseCatalog" USING btree ("profileId", "isActive");


--
-- Name: ExerciseCatalog_profileId_name_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "ExerciseCatalog_profileId_name_key" ON public."ExerciseCatalog" USING btree ("profileId", name);


--
-- Name: ExerciseCatalog_profileId_stableKey_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "ExerciseCatalog_profileId_stableKey_key" ON public."ExerciseCatalog" USING btree ("profileId", "stableKey");


--
-- Name: ExerciseLoadConfiguration_exerciseCatalogId_createdAt_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "ExerciseLoadConfiguration_exerciseCatalogId_createdAt_idx" ON public."ExerciseLoadConfiguration" USING btree ("exerciseCatalogId", "createdAt");


--
-- Name: ExerciseLoadConfiguration_profileId_exerciseCatalogId_confi_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "ExerciseLoadConfiguration_profileId_exerciseCatalogId_confi_key" ON public."ExerciseLoadConfiguration" USING btree ("profileId", "exerciseCatalogId", "configVersion");


--
-- Name: ExerciseLoadConfiguration_profileId_id_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "ExerciseLoadConfiguration_profileId_id_key" ON public."ExerciseLoadConfiguration" USING btree ("profileId", id);


--
-- Name: ExperimentalCessationDetrainingShadow_profileId_updatedAt_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "ExperimentalCessationDetrainingShadow_profileId_updatedAt_idx" ON public."ExperimentalCessationDetrainingShadow" USING btree ("profileId", "updatedAt");


--
-- Name: ExperimentalFatWeightUncertaintyShadow_profileId_date_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "ExperimentalFatWeightUncertaintyShadow_profileId_date_key" ON public."ExperimentalFatWeightUncertaintyShadow" USING btree ("profileId", date);


--
-- Name: ExperimentalFatWeightUncertaintyShadow_profileId_updatedAt_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "ExperimentalFatWeightUncertaintyShadow_profileId_updatedAt_idx" ON public."ExperimentalFatWeightUncertaintyShadow" USING btree ("profileId", "updatedAt");


--
-- Name: ExperimentalFfmRetentionShadow_profileId_date_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "ExperimentalFfmRetentionShadow_profileId_date_key" ON public."ExperimentalFfmRetentionShadow" USING btree ("profileId", date);


--
-- Name: ExperimentalFfmRetentionShadow_profileId_updatedAt_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "ExperimentalFfmRetentionShadow_profileId_updatedAt_idx" ON public."ExperimentalFfmRetentionShadow" USING btree ("profileId", "updatedAt");


--
-- Name: ExperimentalGlycogenAssociatedWaterShadow_profileId_date_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "ExperimentalGlycogenAssociatedWaterShadow_profileId_date_key" ON public."ExperimentalGlycogenAssociatedWaterShadow" USING btree ("profileId", date);


--
-- Name: ExperimentalGlycogenAssociatedWaterShadow_profileId_updated_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "ExperimentalGlycogenAssociatedWaterShadow_profileId_updated_idx" ON public."ExperimentalGlycogenAssociatedWaterShadow" USING btree ("profileId", "updatedAt");


--
-- Name: ExperimentalGlycogenRepletionShadow_profileId_date_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "ExperimentalGlycogenRepletionShadow_profileId_date_key" ON public."ExperimentalGlycogenRepletionShadow" USING btree ("profileId", date);


--
-- Name: ExperimentalGlycogenRepletionShadow_profileId_updatedAt_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "ExperimentalGlycogenRepletionShadow_profileId_updatedAt_idx" ON public."ExperimentalGlycogenRepletionShadow" USING btree ("profileId", "updatedAt");


--
-- Name: ExperimentalGlycogenStateShadow_profileId_date_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "ExperimentalGlycogenStateShadow_profileId_date_key" ON public."ExperimentalGlycogenStateShadow" USING btree ("profileId", date);


--
-- Name: ExperimentalGlycogenStateShadow_profileId_updatedAt_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "ExperimentalGlycogenStateShadow_profileId_updatedAt_idx" ON public."ExperimentalGlycogenStateShadow" USING btree ("profileId", "updatedAt");


--
-- Name: ExperimentalLocalHypertrophyResponseShadow_profileId_update_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "ExperimentalLocalHypertrophyResponseShadow_profileId_update_idx" ON public."ExperimentalLocalHypertrophyResponseShadow" USING btree ("profileId", "updatedAt");


--
-- Name: ExperimentalLocalHypertrophyResponseShadow_profileId_weekSt_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "ExperimentalLocalHypertrophyResponseShadow_profileId_weekSt_key" ON public."ExperimentalLocalHypertrophyResponseShadow" USING btree ("profileId", "weekStartDate");


--
-- Name: ExperimentalSkeletalMuscleDeltaShadow_profileId_updatedAt_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "ExperimentalSkeletalMuscleDeltaShadow_profileId_updatedAt_idx" ON public."ExperimentalSkeletalMuscleDeltaShadow" USING btree ("profileId", "updatedAt");


--
-- Name: ExperimentalStepperActiveEnergyShadow_profileId_updatedAt_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "ExperimentalStepperActiveEnergyShadow_profileId_updatedAt_idx" ON public."ExperimentalStepperActiveEnergyShadow" USING btree ("profileId", "updatedAt");


--
-- Name: ExperimentalStepperActiveEnergyShadow_profileId_workoutId_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "ExperimentalStepperActiveEnergyShadow_profileId_workoutId_key" ON public."ExperimentalStepperActiveEnergyShadow" USING btree ("profileId", "workoutId");


--
-- Name: ExperimentalStepperActiveEnergyShadow_workoutId_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "ExperimentalStepperActiveEnergyShadow_workoutId_key" ON public."ExperimentalStepperActiveEnergyShadow" USING btree ("workoutId");


--
-- Name: ExperimentalStepperGlycogenDemandShadow_profileId_updatedAt_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "ExperimentalStepperGlycogenDemandShadow_profileId_updatedAt_idx" ON public."ExperimentalStepperGlycogenDemandShadow" USING btree ("profileId", "updatedAt");


--
-- Name: ExperimentalStepperGlycogenDemandShadow_profileId_workoutId_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "ExperimentalStepperGlycogenDemandShadow_profileId_workoutId_key" ON public."ExperimentalStepperGlycogenDemandShadow" USING btree ("profileId", "workoutId");


--
-- Name: ExperimentalStepperGlycogenDemandShadow_workoutId_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "ExperimentalStepperGlycogenDemandShadow_workoutId_key" ON public."ExperimentalStepperGlycogenDemandShadow" USING btree ("workoutId");


--
-- Name: ExperimentalStrengthEnergyShadow_profileId_sessionId_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "ExperimentalStrengthEnergyShadow_profileId_sessionId_key" ON public."ExperimentalStrengthEnergyShadow" USING btree ("profileId", "sessionId");


--
-- Name: ExperimentalStrengthEnergyShadow_profileId_updatedAt_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "ExperimentalStrengthEnergyShadow_profileId_updatedAt_idx" ON public."ExperimentalStrengthEnergyShadow" USING btree ("profileId", "updatedAt");


--
-- Name: ExperimentalStrengthEnergyShadow_sessionId_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "ExperimentalStrengthEnergyShadow_sessionId_key" ON public."ExperimentalStrengthEnergyShadow" USING btree ("sessionId");


--
-- Name: ExperimentalStrengthGlycogenDemandShadow_profileId_sessionI_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "ExperimentalStrengthGlycogenDemandShadow_profileId_sessionI_key" ON public."ExperimentalStrengthGlycogenDemandShadow" USING btree ("profileId", "sessionId");


--
-- Name: ExperimentalStrengthGlycogenDemandShadow_profileId_updatedA_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "ExperimentalStrengthGlycogenDemandShadow_profileId_updatedA_idx" ON public."ExperimentalStrengthGlycogenDemandShadow" USING btree ("profileId", "updatedAt");


--
-- Name: ExperimentalStrengthGlycogenDemandShadow_sessionId_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "ExperimentalStrengthGlycogenDemandShadow_sessionId_key" ON public."ExperimentalStrengthGlycogenDemandShadow" USING btree ("sessionId");


--
-- Name: ExperimentalTransientExerciseWaterShadow_profileId_sessionI_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "ExperimentalTransientExerciseWaterShadow_profileId_sessionI_key" ON public."ExperimentalTransientExerciseWaterShadow" USING btree ("profileId", "sessionId");


--
-- Name: ExperimentalTransientExerciseWaterShadow_profileId_updatedA_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "ExperimentalTransientExerciseWaterShadow_profileId_updatedA_idx" ON public."ExperimentalTransientExerciseWaterShadow" USING btree ("profileId", "updatedAt");


--
-- Name: ExperimentalTransientExerciseWaterShadow_sessionId_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "ExperimentalTransientExerciseWaterShadow_sessionId_key" ON public."ExperimentalTransientExerciseWaterShadow" USING btree ("sessionId");


--
-- Name: FatWeightShadowV1Result_profileId_date_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "FatWeightShadowV1Result_profileId_date_key" ON public."FatWeightShadowV1Result" USING btree ("profileId", date);


--
-- Name: FatWeightShadowV1Result_profileId_updatedAt_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "FatWeightShadowV1Result_profileId_updatedAt_idx" ON public."FatWeightShadowV1Result" USING btree ("profileId", "updatedAt");


--
-- Name: HealthActivityInterval_metric_date_startAt_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "HealthActivityInterval_metric_date_startAt_idx" ON public."HealthActivityInterval" USING btree (metric, date, "startAt");


--
-- Name: HealthActivityInterval_metric_startAt_endAt_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "HealthActivityInterval_metric_startAt_endAt_idx" ON public."HealthActivityInterval" USING btree (metric, "startAt", "endAt");


--
-- Name: HealthActivityInterval_profileId_sourceFingerprint_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "HealthActivityInterval_profileId_sourceFingerprint_key" ON public."HealthActivityInterval" USING btree ("profileId", "sourceFingerprint");


--
-- Name: HealthMetricSample_dailyHealthDataId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "HealthMetricSample_dailyHealthDataId_idx" ON public."HealthMetricSample" USING btree ("dailyHealthDataId");


--
-- Name: HealthMetricSample_date_metric_timestamp_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "HealthMetricSample_date_metric_timestamp_idx" ON public."HealthMetricSample" USING btree (date, metric, "timestamp");


--
-- Name: HealthMetricSample_profileId_metric_timestamp_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "HealthMetricSample_profileId_metric_timestamp_key" ON public."HealthMetricSample" USING btree ("profileId", metric, "timestamp");


--
-- Name: HealthSyncAudit_outcome_receivedAt_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "HealthSyncAudit_outcome_receivedAt_idx" ON public."HealthSyncAudit" USING btree (outcome, "receivedAt");


--
-- Name: HealthSyncAudit_receivedAt_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "HealthSyncAudit_receivedAt_idx" ON public."HealthSyncAudit" USING btree ("receivedAt");


--
-- Name: HealthSyncRefreshJob_nextAttemptAt_leaseUntil_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "HealthSyncRefreshJob_nextAttemptAt_leaseUntil_idx" ON public."HealthSyncRefreshJob" USING btree ("nextAttemptAt", "leaseUntil");


--
-- Name: HealthSyncSnapshot_dailyHealthDataId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "HealthSyncSnapshot_dailyHealthDataId_idx" ON public."HealthSyncSnapshot" USING btree ("dailyHealthDataId");


--
-- Name: HealthSyncSnapshot_date_receivedAt_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "HealthSyncSnapshot_date_receivedAt_idx" ON public."HealthSyncSnapshot" USING btree (date, "receivedAt");


--
-- Name: HeartRateSample_dailyHealthDataId_timestamp_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "HeartRateSample_dailyHealthDataId_timestamp_idx" ON public."HeartRateSample" USING btree ("dailyHealthDataId", "timestamp");


--
-- Name: HeartRateSample_date_timestamp_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "HeartRateSample_date_timestamp_idx" ON public."HeartRateSample" USING btree (date, "timestamp");


--
-- Name: HeartRateSample_profileId_timestamp_bpm_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "HeartRateSample_profileId_timestamp_bpm_key" ON public."HeartRateSample" USING btree ("profileId", "timestamp", bpm);


--
-- Name: HeartRateSample_profileId_timestamp_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "HeartRateSample_profileId_timestamp_idx" ON public."HeartRateSample" USING btree ("profileId", "timestamp");


--
-- Name: ModelEpisode_active_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "ModelEpisode_active_idx" ON public."ModelEpisode" USING btree (active);


--
-- Name: ModelEpisode_id_profileId_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "ModelEpisode_id_profileId_key" ON public."ModelEpisode" USING btree (id, "profileId");


--
-- Name: ModelEpisode_profileId_id_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "ModelEpisode_profileId_id_key" ON public."ModelEpisode" USING btree ("profileId", id);


--
-- Name: ModelEpisode_profileId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "ModelEpisode_profileId_idx" ON public."ModelEpisode" USING btree ("profileId");


--
-- Name: ModelEpisode_profileId_one_active_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "ModelEpisode_profileId_one_active_key" ON public."ModelEpisode" USING btree ("profileId") WHERE (active = true);


--
-- Name: ModelEpisode_startDate_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "ModelEpisode_startDate_idx" ON public."ModelEpisode" USING btree ("startDate");


--
-- Name: ModelRecoveryRun_episodeId_algorithmVersion_seed_configFing_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "ModelRecoveryRun_episodeId_algorithmVersion_seed_configFing_key" ON public."ModelRecoveryRun" USING btree ("episodeId", "algorithmVersion", seed, "configFingerprint", "sourceFingerprint");


--
-- Name: ModelRecoveryRun_episodeId_staleAt_updatedAt_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "ModelRecoveryRun_episodeId_staleAt_updatedAt_idx" ON public."ModelRecoveryRun" USING btree ("episodeId", "staleAt", "updatedAt");


--
-- Name: ModelRecoveryRun_episodeId_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "ModelRecoveryRun_episodeId_status_idx" ON public."ModelRecoveryRun" USING btree ("episodeId", status);


--
-- Name: ModelUnknownInterval_episodeId_endDate_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "ModelUnknownInterval_episodeId_endDate_idx" ON public."ModelUnknownInterval" USING btree ("episodeId", "endDate");


--
-- Name: ModelUnknownInterval_episodeId_startDate_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "ModelUnknownInterval_episodeId_startDate_idx" ON public."ModelUnknownInterval" USING btree ("episodeId", "startDate");


--
-- Name: ModelUnknownInterval_episodeId_startDate_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "ModelUnknownInterval_episodeId_startDate_key" ON public."ModelUnknownInterval" USING btree ("episodeId", "startDate");


--
-- Name: PhysiologyV7DailyResult_profileId_date_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "PhysiologyV7DailyResult_profileId_date_idx" ON public."PhysiologyV7DailyResult" USING btree ("profileId", date);


--
-- Name: PhysiologyV7DailyResult_profileId_date_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "PhysiologyV7DailyResult_profileId_date_key" ON public."PhysiologyV7DailyResult" USING btree ("profileId", date);


--
-- Name: PhysiologyV7DailyResult_profileId_resultFingerprint_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "PhysiologyV7DailyResult_profileId_resultFingerprint_idx" ON public."PhysiologyV7DailyResult" USING btree ("profileId", "resultFingerprint");


--
-- Name: PhysiologyV7Lifecycle_productionStaleFromDate_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "PhysiologyV7Lifecycle_productionStaleFromDate_idx" ON public."PhysiologyV7Lifecycle" USING btree ("productionStaleFromDate");


--
-- Name: PhysiologyV7Lifecycle_staleFromDate_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "PhysiologyV7Lifecycle_staleFromDate_idx" ON public."PhysiologyV7Lifecycle" USING btree ("staleFromDate");


--
-- Name: PhysiologyV7ShadowDiagnostic_executionStatus_updatedAt_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "PhysiologyV7ShadowDiagnostic_executionStatus_updatedAt_idx" ON public."PhysiologyV7ShadowDiagnostic" USING btree ("executionStatus", "updatedAt");


--
-- Name: PhysiologyV7ShadowDiagnostic_profileId_date_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "PhysiologyV7ShadowDiagnostic_profileId_date_key" ON public."PhysiologyV7ShadowDiagnostic" USING btree ("profileId", date);


--
-- Name: PhysiologyV7ShadowDiagnostic_profileId_updatedAt_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "PhysiologyV7ShadowDiagnostic_profileId_updatedAt_idx" ON public."PhysiologyV7ShadowDiagnostic" USING btree ("profileId", "updatedAt");


--
-- Name: ProfileApiKey_lookupId_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "ProfileApiKey_lookupId_key" ON public."ProfileApiKey" USING btree ("lookupId");


--
-- Name: ProfileApiKey_profileId_revokedAt_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "ProfileApiKey_profileId_revokedAt_idx" ON public."ProfileApiKey" USING btree ("profileId", "revokedAt");


--
-- Name: Profile_userId_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "Profile_userId_key" ON public."Profile" USING btree ("userId");


--
-- Name: ProgramExercise_exerciseCatalogId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "ProgramExercise_exerciseCatalogId_idx" ON public."ProgramExercise" USING btree ("exerciseCatalogId");


--
-- Name: ProgramExercise_profileId_id_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "ProgramExercise_profileId_id_key" ON public."ProgramExercise" USING btree ("profileId", id);


--
-- Name: ProgramExercise_profileId_programVersionId_sortOrder_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "ProgramExercise_profileId_programVersionId_sortOrder_key" ON public."ProgramExercise" USING btree ("profileId", "programVersionId", "sortOrder");


--
-- Name: ProgramExercise_programVersionId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "ProgramExercise_programVersionId_idx" ON public."ProgramExercise" USING btree ("programVersionId");


--
-- Name: RelMuscleCessation_episode_date_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "RelMuscleCessation_episode_date_key" ON public."ExperimentalCessationDetrainingShadow" USING btree ("profileId", "modelEpisodeId", date) NULLS NOT DISTINCT;


--
-- Name: RelMuscleCessation_episode_profile_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "RelMuscleCessation_episode_profile_idx" ON public."ExperimentalCessationDetrainingShadow" USING btree ("modelEpisodeId", "profileId");


--
-- Name: RelMuscleCessation_episode_stale_date_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "RelMuscleCessation_episode_stale_date_idx" ON public."ExperimentalCessationDetrainingShadow" USING btree ("profileId", "modelEpisodeId", "isStale", date);


--
-- Name: RelMuscleDelta_episode_date_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "RelMuscleDelta_episode_date_key" ON public."ExperimentalSkeletalMuscleDeltaShadow" USING btree ("profileId", "modelEpisodeId", date) NULLS NOT DISTINCT;


--
-- Name: RelMuscleDelta_episode_profile_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "RelMuscleDelta_episode_profile_idx" ON public."ExperimentalSkeletalMuscleDeltaShadow" USING btree ("modelEpisodeId", "profileId");


--
-- Name: RelMuscleDelta_episode_stale_date_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "RelMuscleDelta_episode_stale_date_idx" ON public."ExperimentalSkeletalMuscleDeltaShadow" USING btree ("profileId", "modelEpisodeId", "isStale", date);


--
-- Name: RestingHeartRateSample_dailyHealthDataId_timestamp_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "RestingHeartRateSample_dailyHealthDataId_timestamp_idx" ON public."RestingHeartRateSample" USING btree ("dailyHealthDataId", "timestamp");


--
-- Name: RestingHeartRateSample_date_timestamp_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "RestingHeartRateSample_date_timestamp_idx" ON public."RestingHeartRateSample" USING btree (date, "timestamp");


--
-- Name: RestingHeartRateSample_profileId_timestamp_bpm_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "RestingHeartRateSample_profileId_timestamp_bpm_key" ON public."RestingHeartRateSample" USING btree ("profileId", "timestamp", bpm);


--
-- Name: RestingHeartRateSample_profileId_timestamp_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "RestingHeartRateSample_profileId_timestamp_idx" ON public."RestingHeartRateSample" USING btree ("profileId", "timestamp");


--
-- Name: Session_token_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "Session_token_key" ON public."Session" USING btree (token);


--
-- Name: Session_userId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "Session_userId_idx" ON public."Session" USING btree ("userId");


--
-- Name: SleepSegment_profileId_endAt_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "SleepSegment_profileId_endAt_idx" ON public."SleepSegment" USING btree ("profileId", "endAt");


--
-- Name: SleepSegment_profileId_startAt_endAt_state_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "SleepSegment_profileId_startAt_endAt_state_key" ON public."SleepSegment" USING btree ("profileId", "startAt", "endAt", state);


--
-- Name: SleepSegment_profileId_startAt_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "SleepSegment_profileId_startAt_idx" ON public."SleepSegment" USING btree ("profileId", "startAt");


--
-- Name: StepperCreateOperation_profileId_workoutId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "StepperCreateOperation_profileId_workoutId_idx" ON public."StepperCreateOperation" USING btree ("profileId", "workoutId");


--
-- Name: StepperEquipmentAssignment_profileId_effectiveFrom_effectiv_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "StepperEquipmentAssignment_profileId_effectiveFrom_effectiv_idx" ON public."StepperEquipmentAssignment" USING btree ("profileId", "effectiveFrom", "effectiveTo");


--
-- Name: StepperReconciliationCandidate_confirmed_garmin_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "StepperReconciliationCandidate_confirmed_garmin_key" ON public."StepperReconciliationCandidate" USING btree ("garminWorkoutId") WHERE (("candidateStatus")::text = 'confirmed'::text);


--
-- Name: StepperReconciliationCandidate_confirmed_manual_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "StepperReconciliationCandidate_confirmed_manual_key" ON public."StepperReconciliationCandidate" USING btree ("manualWorkoutId") WHERE (("candidateStatus")::text = 'confirmed'::text);


--
-- Name: StepperReconciliationCandidate_profileId_garminWorkoutId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "StepperReconciliationCandidate_profileId_garminWorkoutId_idx" ON public."StepperReconciliationCandidate" USING btree ("profileId", "garminWorkoutId");


--
-- Name: StepperReconciliationCandidate_profileId_groupId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "StepperReconciliationCandidate_profileId_groupId_idx" ON public."StepperReconciliationCandidate" USING btree ("profileId", "groupId");


--
-- Name: StepperReconciliationCandidate_profileId_id_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "StepperReconciliationCandidate_profileId_id_key" ON public."StepperReconciliationCandidate" USING btree ("profileId", id);


--
-- Name: StepperReconciliationCandidate_profileId_manualWorkoutId_ga_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "StepperReconciliationCandidate_profileId_manualWorkoutId_ga_key" ON public."StepperReconciliationCandidate" USING btree ("profileId", "manualWorkoutId", "garminWorkoutId");


--
-- Name: StepperReconciliationGroup_profileId_id_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "StepperReconciliationGroup_profileId_id_key" ON public."StepperReconciliationGroup" USING btree ("profileId", id);


--
-- Name: StepperReconciliationGroup_profileId_localDate_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "StepperReconciliationGroup_profileId_localDate_idx" ON public."StepperReconciliationGroup" USING btree ("profileId", "localDate");


--
-- Name: StepperReconciliationGroup_profileId_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "StepperReconciliationGroup_profileId_status_idx" ON public."StepperReconciliationGroup" USING btree ("profileId", status);


--
-- Name: StrengthDiaryProgramChange_sessionId_createdAt_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "StrengthDiaryProgramChange_sessionId_createdAt_idx" ON public."StrengthDiaryProgramChange" USING btree ("sessionId", "createdAt");


--
-- Name: StrengthDiarySession_id_currentSnapshotRevision_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "StrengthDiarySession_id_currentSnapshotRevision_key" ON public."StrengthDiarySession" USING btree (id, "currentSnapshotRevision");


--
-- Name: StrengthDiarySession_matchStatus_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "StrengthDiarySession_matchStatus_idx" ON public."StrengthDiarySession" USING btree ("matchStatus");


--
-- Name: StrengthDiarySession_one_active_per_profile; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "StrengthDiarySession_one_active_per_profile" ON public."StrengthDiarySession" USING btree ("profileId") WHERE ((status)::text = 'ACTIVE'::text);


--
-- Name: StrengthDiarySession_profileId_entryMode_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "StrengthDiarySession_profileId_entryMode_idx" ON public."StrengthDiarySession" USING btree ("profileId", "entryMode");


--
-- Name: StrengthDiarySession_profileId_id_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "StrengthDiarySession_profileId_id_key" ON public."StrengthDiarySession" USING btree ("profileId", id);


--
-- Name: StrengthDiarySession_profileId_matchedWorkoutId_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "StrengthDiarySession_profileId_matchedWorkoutId_key" ON public."StrengthDiarySession" USING btree ("profileId", "matchedWorkoutId");


--
-- Name: StrengthDiarySession_profileId_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "StrengthDiarySession_profileId_status_idx" ON public."StrengthDiarySession" USING btree ("profileId", status);


--
-- Name: StrengthDiarySession_profileId_webStartedAt_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "StrengthDiarySession_profileId_webStartedAt_idx" ON public."StrengthDiarySession" USING btree ("profileId", "webStartedAt");


--
-- Name: StrengthSessionAccountingOperation_sessionId_status_created_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "StrengthSessionAccountingOperation_sessionId_status_created_idx" ON public."StrengthSessionAccountingOperation" USING btree ("sessionId", status, "createdAt");


--
-- Name: StrengthSessionAccountingSnapshot_sessionId_accountingInput_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "StrengthSessionAccountingSnapshot_sessionId_accountingInput_idx" ON public."StrengthSessionAccountingSnapshot" USING btree ("sessionId", "accountingInputRevision");


--
-- Name: StrengthSessionAccountingSnapshot_sessionId_inputFingerprin_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "StrengthSessionAccountingSnapshot_sessionId_inputFingerprin_idx" ON public."StrengthSessionAccountingSnapshot" USING btree ("sessionId", "inputFingerprint");


--
-- Name: StrengthSessionExercise_profileId_id_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "StrengthSessionExercise_profileId_id_key" ON public."StrengthSessionExercise" USING btree ("profileId", id);


--
-- Name: StrengthSessionExercise_sessionId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "StrengthSessionExercise_sessionId_idx" ON public."StrengthSessionExercise" USING btree ("sessionId");


--
-- Name: StrengthSessionExercise_sessionId_sortOrder_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "StrengthSessionExercise_sessionId_sortOrder_key" ON public."StrengthSessionExercise" USING btree ("sessionId", "sortOrder");


--
-- Name: StrengthSet_sessionExerciseId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "StrengthSet_sessionExerciseId_idx" ON public."StrengthSet" USING btree ("sessionExerciseId");


--
-- Name: StrengthSet_sessionExerciseId_setNumber_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "StrengthSet_sessionExerciseId_setNumber_key" ON public."StrengthSet" USING btree ("sessionExerciseId", "setNumber");


--
-- Name: TrainingProgramVersion_profileId_id_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "TrainingProgramVersion_profileId_id_key" ON public."TrainingProgramVersion" USING btree ("profileId", id);


--
-- Name: TrainingProgramVersion_profileId_programId_versionNumber_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "TrainingProgramVersion_profileId_programId_versionNumber_key" ON public."TrainingProgramVersion" USING btree ("profileId", "programId", "versionNumber");


--
-- Name: TrainingProgramVersion_programId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "TrainingProgramVersion_programId_idx" ON public."TrainingProgramVersion" USING btree ("programId");


--
-- Name: TrainingProgram_profileId_archivedAt_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "TrainingProgram_profileId_archivedAt_idx" ON public."TrainingProgram" USING btree ("profileId", "archivedAt");


--
-- Name: TrainingProgram_profileId_currentVersionId_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "TrainingProgram_profileId_currentVersionId_key" ON public."TrainingProgram" USING btree ("profileId", "currentVersionId");


--
-- Name: TrainingProgram_profileId_id_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "TrainingProgram_profileId_id_key" ON public."TrainingProgram" USING btree ("profileId", id);


--
-- Name: TrainingRefreshJob_dueAt_nextAttemptAt_leaseUntil_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "TrainingRefreshJob_dueAt_nextAttemptAt_leaseUntil_idx" ON public."TrainingRefreshJob" USING btree ("dueAt", "nextAttemptAt", "leaseUntil");


--
-- Name: TrainingRefreshJob_requestedGeneration_completedGeneration_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "TrainingRefreshJob_requestedGeneration_completedGeneration_idx" ON public."TrainingRefreshJob" USING btree ("requestedGeneration", "completedGeneration");


--
-- Name: TrainingSetCreateOperation_profileId_canonicalSetId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "TrainingSetCreateOperation_profileId_canonicalSetId_idx" ON public."TrainingSetCreateOperation" USING btree ("profileId", "canonicalSetId");


--
-- Name: TrainingSetCreateOperation_profileId_sessionId_state_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "TrainingSetCreateOperation_profileId_sessionId_state_idx" ON public."TrainingSetCreateOperation" USING btree ("profileId", "sessionId", state);


--
-- Name: TrainingSourceChange_profileId_createdAt_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "TrainingSourceChange_profileId_createdAt_idx" ON public."TrainingSourceChange" USING btree ("profileId", "createdAt");


--
-- Name: TrainingSourceChange_profileId_generation_acknowledgedAt_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "TrainingSourceChange_profileId_generation_acknowledgedAt_idx" ON public."TrainingSourceChange" USING btree ("profileId", generation, "acknowledgedAt");


--
-- Name: UnifiedExperimentalPhysiologyStateV2_profileId_boundaryAt_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "UnifiedExperimentalPhysiologyStateV2_profileId_boundaryAt_idx" ON public."UnifiedExperimentalPhysiologyStateV2" USING btree ("profileId", "boundaryAt");


--
-- Name: UnifiedExperimentalPhysiologyStateV2_profileId_modelEpisode_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "UnifiedExperimentalPhysiologyStateV2_profileId_modelEpisode_idx" ON public."UnifiedExperimentalPhysiologyStateV2" USING btree ("profileId", "modelEpisodeId", "boundaryAt");


--
-- Name: UnifiedExperimentalPhysiologyStateV2_profileId_modelEpisode_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "UnifiedExperimentalPhysiologyStateV2_profileId_modelEpisode_key" ON public."UnifiedExperimentalPhysiologyStateV2" USING btree ("profileId", "modelEpisodeId", date);


--
-- Name: UnifiedExperimentalPhysiologyStateV2_profileId_modelRevisio_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "UnifiedExperimentalPhysiologyStateV2_profileId_modelRevisio_idx" ON public."UnifiedExperimentalPhysiologyStateV2" USING btree ("profileId", "modelRevision", "updatedAt");


--
-- Name: UnifiedExperimentalPhysiologyStateV2_profileId_qualityStatu_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "UnifiedExperimentalPhysiologyStateV2_profileId_qualityStatu_idx" ON public."UnifiedExperimentalPhysiologyStateV2" USING btree ("profileId", "qualityStatus", "boundaryAt");


--
-- Name: UnifiedExperimentalPhysiologyStateV2_profileId_resultFinger_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "UnifiedExperimentalPhysiologyStateV2_profileId_resultFinger_idx" ON public."UnifiedExperimentalPhysiologyStateV2" USING btree ("profileId", "resultFingerprint");


--
-- Name: UnifiedExperimentalPhysiologyState_profileId_date_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "UnifiedExperimentalPhysiologyState_profileId_date_idx" ON public."UnifiedExperimentalPhysiologyState" USING btree ("profileId", date);


--
-- Name: UnifiedExperimentalPhysiologyState_profileId_date_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "UnifiedExperimentalPhysiologyState_profileId_date_key" ON public."UnifiedExperimentalPhysiologyState" USING btree ("profileId", date);


--
-- Name: UnifiedExperimentalPhysiologyState_profileId_modelRevision__idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "UnifiedExperimentalPhysiologyState_profileId_modelRevision__idx" ON public."UnifiedExperimentalPhysiologyState" USING btree ("profileId", "modelRevision", "updatedAt");


--
-- Name: UnifiedExperimentalPhysiologyState_profileId_qualityStatus__idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "UnifiedExperimentalPhysiologyState_profileId_qualityStatus__idx" ON public."UnifiedExperimentalPhysiologyState" USING btree ("profileId", "qualityStatus", date);


--
-- Name: UnifiedExperimentalPhysiologyState_profileId_resultFingerpr_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "UnifiedExperimentalPhysiologyState_profileId_resultFingerpr_idx" ON public."UnifiedExperimentalPhysiologyState" USING btree ("profileId", "resultFingerprint");


--
-- Name: UnifiedPublicationBlock_profileId_fromDate_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "UnifiedPublicationBlock_profileId_fromDate_idx" ON public."UnifiedPublicationBlock" USING btree ("profileId", "fromDate");


--
-- Name: User_email_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "User_email_key" ON public."User" USING btree (email);


--
-- Name: Verification_identifier_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "Verification_identifier_idx" ON public."Verification" USING btree (identifier);


--
-- Name: WorkInterval_date_startAt_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "WorkInterval_date_startAt_idx" ON public."WorkInterval" USING btree (date, "startAt");


--
-- Name: WorkInterval_startAt_endAt_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "WorkInterval_startAt_endAt_idx" ON public."WorkInterval" USING btree ("startAt", "endAt");


--
-- Name: Workout_dailyHealthDataId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "Workout_dailyHealthDataId_idx" ON public."Workout" USING btree ("dailyHealthDataId");


--
-- Name: Workout_externalId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "Workout_externalId_idx" ON public."Workout" USING btree ("externalId");


--
-- Name: Workout_profileId_dailyHealthDataId_sourceIdentity_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "Workout_profileId_dailyHealthDataId_sourceIdentity_key" ON public."Workout" USING btree ("profileId", "dailyHealthDataId", "sourceIdentity");


--
-- Name: Workout_profileId_id_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "Workout_profileId_id_key" ON public."Workout" USING btree ("profileId", id);


--
-- Name: Workout_startAt_endAt_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "Workout_startAt_endAt_idx" ON public."Workout" USING btree ("startAt", "endAt");


--
-- Name: DailyHealthData DailyHealthData_v7_invalidate_insert_delete; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER "DailyHealthData_v7_invalidate_insert_delete" AFTER INSERT OR DELETE ON public."DailyHealthData" FOR EACH ROW EXECUTE FUNCTION public.physiology_v7_daily_source_trigger();


--
-- Name: DailyHealthData DailyHealthData_v7_invalidate_update; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER "DailyHealthData_v7_invalidate_update" AFTER UPDATE OF date, "weightKg", "bodyFatPercent", "caloriesKcal", "proteinG", "fatG", "carbsG", steps, "walkingDistanceKm", "workoutFeedObserved" ON public."DailyHealthData" FOR EACH ROW EXECUTE FUNCTION public.physiology_v7_daily_source_trigger();


--
-- Name: HealthSyncSnapshot HealthSyncSnapshot_v7_invalidate_insert_delete; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER "HealthSyncSnapshot_v7_invalidate_insert_delete" AFTER INSERT OR DELETE ON public."HealthSyncSnapshot" FOR EACH ROW EXECUTE FUNCTION public.physiology_v7_daily_source_trigger();


--
-- Name: HealthSyncSnapshot HealthSyncSnapshot_v7_invalidate_update; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER "HealthSyncSnapshot_v7_invalidate_update" AFTER UPDATE OF date, "receivedAt", "syncedAt", steps ON public."HealthSyncSnapshot" FOR EACH ROW EXECUTE FUNCTION public.physiology_v7_daily_source_trigger();


--
-- Name: StrengthDiarySession StrengthDiarySession_v7_invalidate; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER "StrengthDiarySession_v7_invalidate" AFTER INSERT OR DELETE OR UPDATE ON public."StrengthDiarySession" FOR EACH ROW EXECUTE FUNCTION public.physiology_v7_session_source_trigger();


--
-- Name: StrengthSessionExercise StrengthSessionExercise_v7_invalidate; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER "StrengthSessionExercise_v7_invalidate" AFTER INSERT OR DELETE OR UPDATE ON public."StrengthSessionExercise" FOR EACH ROW EXECUTE FUNCTION public.physiology_v7_session_child_source_trigger();


--
-- Name: StrengthSet StrengthSet_v7_invalidate; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER "StrengthSet_v7_invalidate" AFTER INSERT OR DELETE OR UPDATE ON public."StrengthSet" FOR EACH ROW EXECUTE FUNCTION public.physiology_v7_session_child_source_trigger();


--
-- Name: Workout Workout_v7_invalidate; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER "Workout_v7_invalidate" AFTER UPDATE OF "startAt" ON public."Workout" FOR EACH ROW EXECUTE FUNCTION public.physiology_v7_matched_workout_source_trigger();


--
-- Name: Workout Workout_v7_invalidate_insert_delete; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER "Workout_v7_invalidate_insert_delete" AFTER INSERT OR DELETE ON public."Workout" FOR EACH ROW EXECUTE FUNCTION public.physiology_v7_workout_source_trigger();


--
-- Name: Workout Workout_v7_invalidate_matched_delete; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER "Workout_v7_invalidate_matched_delete" BEFORE DELETE ON public."Workout" FOR EACH ROW EXECUTE FUNCTION public.physiology_v7_matched_workout_delete_trigger();


--
-- Name: Workout Workout_v7_invalidate_update; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER "Workout_v7_invalidate_update" AFTER UPDATE OF "dailyHealthDataId", type, "startAt", "endAt", "durationMinutes" ON public."Workout" FOR EACH ROW EXECUTE FUNCTION public.physiology_v7_workout_source_trigger();


--
-- Name: Account Account_userId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."Account"
    ADD CONSTRAINT "Account_userId_fkey" FOREIGN KEY ("userId") REFERENCES public."User"(id) ON UPDATE CASCADE ON DELETE CASCADE;


--
-- Name: ActivationRollbackEntry ActivationRollbackEntry_profileId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."ActivationRollbackEntry"
    ADD CONSTRAINT "ActivationRollbackEntry_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES public."Profile"(id) ON UPDATE CASCADE ON DELETE RESTRICT;


--
-- Name: ActiveEnergyCandidate ActiveEnergyCandidate_profileId_eventId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."ActiveEnergyCandidate"
    ADD CONSTRAINT "ActiveEnergyCandidate_profileId_eventId_fkey" FOREIGN KEY ("profileId", "eventId") REFERENCES public."ActiveEnergyCanonicalEvent"("profileId", id) ON UPDATE CASCADE ON DELETE CASCADE;


--
-- Name: ActiveEnergyCandidate ActiveEnergyCandidate_profileId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."ActiveEnergyCandidate"
    ADD CONSTRAINT "ActiveEnergyCandidate_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES public."Profile"(id) ON UPDATE CASCADE ON DELETE RESTRICT;


--
-- Name: ActiveEnergyCanonicalEvent ActiveEnergyCanonicalEvent_profileId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."ActiveEnergyCanonicalEvent"
    ADD CONSTRAINT "ActiveEnergyCanonicalEvent_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES public."Profile"(id) ON UPDATE CASCADE ON DELETE RESTRICT;


--
-- Name: ActiveEnergyCanonicalEvent ActiveEnergyCanonicalEvent_profileId_supersededByEventId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."ActiveEnergyCanonicalEvent"
    ADD CONSTRAINT "ActiveEnergyCanonicalEvent_profileId_supersededByEventId_fkey" FOREIGN KEY ("profileId", "supersededByEventId") REFERENCES public."ActiveEnergyCanonicalEvent"("profileId", id) ON UPDATE CASCADE ON DELETE RESTRICT;


--
-- Name: ActiveEnergyEventAlias ActiveEnergyEventAlias_profileId_eventId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."ActiveEnergyEventAlias"
    ADD CONSTRAINT "ActiveEnergyEventAlias_profileId_eventId_fkey" FOREIGN KEY ("profileId", "eventId") REFERENCES public."ActiveEnergyCanonicalEvent"("profileId", id) ON UPDATE CASCADE ON DELETE CASCADE;


--
-- Name: ActiveEnergyEventAlias ActiveEnergyEventAlias_profileId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."ActiveEnergyEventAlias"
    ADD CONSTRAINT "ActiveEnergyEventAlias_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES public."Profile"(id) ON UPDATE CASCADE ON DELETE RESTRICT;


--
-- Name: ActiveEnergyEventAlias ActiveEnergyEventAlias_profileId_workoutId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."ActiveEnergyEventAlias"
    ADD CONSTRAINT "ActiveEnergyEventAlias_profileId_workoutId_fkey" FOREIGN KEY ("profileId", "workoutId") REFERENCES public."Workout"("profileId", id) ON UPDATE CASCADE ON DELETE CASCADE;


--
-- Name: ActiveEnergyResolutionRevision ActiveEnergyResolutionRevision_profileId_eventId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."ActiveEnergyResolutionRevision"
    ADD CONSTRAINT "ActiveEnergyResolutionRevision_profileId_eventId_fkey" FOREIGN KEY ("profileId", "eventId") REFERENCES public."ActiveEnergyCanonicalEvent"("profileId", id) ON UPDATE CASCADE ON DELETE CASCADE;


--
-- Name: ActiveEnergyResolutionRevision ActiveEnergyResolutionRevision_profileId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."ActiveEnergyResolutionRevision"
    ADD CONSTRAINT "ActiveEnergyResolutionRevision_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES public."Profile"(id) ON UPDATE CASCADE ON DELETE RESTRICT;


--
-- Name: DailyHealthData DailyHealthData_profileId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."DailyHealthData"
    ADD CONSTRAINT "DailyHealthData_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES public."Profile"(id) ON UPDATE CASCADE ON DELETE RESTRICT;


--
-- Name: DailyModelState DailyModelState_episodeId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."DailyModelState"
    ADD CONSTRAINT "DailyModelState_episodeId_fkey" FOREIGN KEY ("episodeId") REFERENCES public."ModelEpisode"(id) ON UPDATE CASCADE ON DELETE CASCADE;


--
-- Name: ExerciseCatalog ExerciseCatalog_profileId_currentLoadAccountingConfigId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."ExerciseCatalog"
    ADD CONSTRAINT "ExerciseCatalog_profileId_currentLoadAccountingConfigId_fkey" FOREIGN KEY ("profileId", "currentLoadAccountingConfigId") REFERENCES public."ExerciseLoadConfiguration"("profileId", id) ON UPDATE CASCADE ON DELETE RESTRICT;


--
-- Name: ExerciseCatalog ExerciseCatalog_profileId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."ExerciseCatalog"
    ADD CONSTRAINT "ExerciseCatalog_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES public."Profile"(id) ON UPDATE CASCADE ON DELETE RESTRICT;


--
-- Name: ExerciseLoadConfiguration ExerciseLoadConfiguration_profileId_exerciseCatalogId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."ExerciseLoadConfiguration"
    ADD CONSTRAINT "ExerciseLoadConfiguration_profileId_exerciseCatalogId_fkey" FOREIGN KEY ("profileId", "exerciseCatalogId") REFERENCES public."ExerciseCatalog"("profileId", id) ON UPDATE CASCADE ON DELETE CASCADE;


--
-- Name: ExerciseLoadConfiguration ExerciseLoadConfiguration_profileId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."ExerciseLoadConfiguration"
    ADD CONSTRAINT "ExerciseLoadConfiguration_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES public."Profile"(id) ON UPDATE CASCADE ON DELETE RESTRICT;


--
-- Name: ExperimentalCessationDetrainingShadow ExperimentalCessationDetrainingShadow_profileId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."ExperimentalCessationDetrainingShadow"
    ADD CONSTRAINT "ExperimentalCessationDetrainingShadow_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES public."Profile"(id) ON UPDATE CASCADE ON DELETE RESTRICT;


--
-- Name: ExperimentalFatWeightUncertaintyShadow ExperimentalFatWeightUncertaintyShadow_profileId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."ExperimentalFatWeightUncertaintyShadow"
    ADD CONSTRAINT "ExperimentalFatWeightUncertaintyShadow_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES public."Profile"(id) ON UPDATE CASCADE ON DELETE RESTRICT;


--
-- Name: ExperimentalFfmRetentionShadow ExperimentalFfmRetentionShadow_profileId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."ExperimentalFfmRetentionShadow"
    ADD CONSTRAINT "ExperimentalFfmRetentionShadow_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES public."Profile"(id) ON UPDATE CASCADE ON DELETE RESTRICT;


--
-- Name: ExperimentalGlycogenAssociatedWaterShadow ExperimentalGlycogenAssociatedWaterShadow_profileId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."ExperimentalGlycogenAssociatedWaterShadow"
    ADD CONSTRAINT "ExperimentalGlycogenAssociatedWaterShadow_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES public."Profile"(id) ON UPDATE CASCADE ON DELETE RESTRICT;


--
-- Name: ExperimentalGlycogenRepletionShadow ExperimentalGlycogenRepletionShadow_profileId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."ExperimentalGlycogenRepletionShadow"
    ADD CONSTRAINT "ExperimentalGlycogenRepletionShadow_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES public."Profile"(id) ON UPDATE CASCADE ON DELETE RESTRICT;


--
-- Name: ExperimentalGlycogenStateShadow ExperimentalGlycogenStateShadow_profileId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."ExperimentalGlycogenStateShadow"
    ADD CONSTRAINT "ExperimentalGlycogenStateShadow_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES public."Profile"(id) ON UPDATE CASCADE ON DELETE RESTRICT;


--
-- Name: ExperimentalLocalHypertrophyResponseShadow ExperimentalLocalHypertrophyResponseShadow_profileId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."ExperimentalLocalHypertrophyResponseShadow"
    ADD CONSTRAINT "ExperimentalLocalHypertrophyResponseShadow_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES public."Profile"(id) ON UPDATE CASCADE ON DELETE RESTRICT;


--
-- Name: ExperimentalSkeletalMuscleDeltaShadow ExperimentalSkeletalMuscleDeltaShadow_profileId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."ExperimentalSkeletalMuscleDeltaShadow"
    ADD CONSTRAINT "ExperimentalSkeletalMuscleDeltaShadow_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES public."Profile"(id) ON UPDATE CASCADE ON DELETE RESTRICT;


--
-- Name: ExperimentalStepperActiveEnergyShadow ExperimentalStepperActiveEnergyShadow_profileId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."ExperimentalStepperActiveEnergyShadow"
    ADD CONSTRAINT "ExperimentalStepperActiveEnergyShadow_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES public."Profile"(id) ON UPDATE CASCADE ON DELETE RESTRICT;


--
-- Name: ExperimentalStepperActiveEnergyShadow ExperimentalStepperActiveEnergyShadow_profileId_workoutId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."ExperimentalStepperActiveEnergyShadow"
    ADD CONSTRAINT "ExperimentalStepperActiveEnergyShadow_profileId_workoutId_fkey" FOREIGN KEY ("profileId", "workoutId") REFERENCES public."Workout"("profileId", id) ON UPDATE CASCADE ON DELETE CASCADE;


--
-- Name: ExperimentalStepperGlycogenDemandShadow ExperimentalStepperGlycogenDemandShadow_profileId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."ExperimentalStepperGlycogenDemandShadow"
    ADD CONSTRAINT "ExperimentalStepperGlycogenDemandShadow_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES public."Profile"(id) ON UPDATE CASCADE ON DELETE RESTRICT;


--
-- Name: ExperimentalStepperGlycogenDemandShadow ExperimentalStepperGlycogenDemandShadow_profileId_workoutI_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."ExperimentalStepperGlycogenDemandShadow"
    ADD CONSTRAINT "ExperimentalStepperGlycogenDemandShadow_profileId_workoutI_fkey" FOREIGN KEY ("profileId", "workoutId") REFERENCES public."Workout"("profileId", id) ON UPDATE CASCADE ON DELETE CASCADE;


--
-- Name: ExperimentalStrengthEnergyShadow ExperimentalStrengthEnergyShadow_profileId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."ExperimentalStrengthEnergyShadow"
    ADD CONSTRAINT "ExperimentalStrengthEnergyShadow_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES public."Profile"(id) ON UPDATE CASCADE ON DELETE RESTRICT;


--
-- Name: ExperimentalStrengthEnergyShadow ExperimentalStrengthEnergyShadow_profileId_sessionId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."ExperimentalStrengthEnergyShadow"
    ADD CONSTRAINT "ExperimentalStrengthEnergyShadow_profileId_sessionId_fkey" FOREIGN KEY ("profileId", "sessionId") REFERENCES public."StrengthDiarySession"("profileId", id) ON UPDATE CASCADE ON DELETE CASCADE;


--
-- Name: ExperimentalStrengthGlycogenDemandShadow ExperimentalStrengthGlycogenDemandShadow_profileId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."ExperimentalStrengthGlycogenDemandShadow"
    ADD CONSTRAINT "ExperimentalStrengthGlycogenDemandShadow_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES public."Profile"(id) ON UPDATE CASCADE ON DELETE RESTRICT;


--
-- Name: ExperimentalStrengthGlycogenDemandShadow ExperimentalStrengthGlycogenDemandShadow_profileId_session_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."ExperimentalStrengthGlycogenDemandShadow"
    ADD CONSTRAINT "ExperimentalStrengthGlycogenDemandShadow_profileId_session_fkey" FOREIGN KEY ("profileId", "sessionId") REFERENCES public."StrengthDiarySession"("profileId", id) ON UPDATE CASCADE ON DELETE CASCADE;


--
-- Name: ExperimentalTransientExerciseWaterShadow ExperimentalTransientExerciseWaterShadow_profileId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."ExperimentalTransientExerciseWaterShadow"
    ADD CONSTRAINT "ExperimentalTransientExerciseWaterShadow_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES public."Profile"(id) ON UPDATE CASCADE ON DELETE RESTRICT;


--
-- Name: ExperimentalTransientExerciseWaterShadow ExperimentalTransientExerciseWaterShadow_profileId_session_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."ExperimentalTransientExerciseWaterShadow"
    ADD CONSTRAINT "ExperimentalTransientExerciseWaterShadow_profileId_session_fkey" FOREIGN KEY ("profileId", "sessionId") REFERENCES public."StrengthDiarySession"("profileId", id) ON UPDATE CASCADE ON DELETE CASCADE;


--
-- Name: FatWeightShadowV1Result FatWeightShadowV1Result_profileId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."FatWeightShadowV1Result"
    ADD CONSTRAINT "FatWeightShadowV1Result_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES public."Profile"(id) ON UPDATE CASCADE ON DELETE RESTRICT;


--
-- Name: HealthActivityInterval HealthActivityInterval_profileId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."HealthActivityInterval"
    ADD CONSTRAINT "HealthActivityInterval_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES public."Profile"(id) ON UPDATE CASCADE ON DELETE RESTRICT;


--
-- Name: HealthMetricSample HealthMetricSample_profileId_dailyHealthDataId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."HealthMetricSample"
    ADD CONSTRAINT "HealthMetricSample_profileId_dailyHealthDataId_fkey" FOREIGN KEY ("profileId", "dailyHealthDataId") REFERENCES public."DailyHealthData"("profileId", id) ON UPDATE CASCADE ON DELETE RESTRICT;


--
-- Name: HealthMetricSample HealthMetricSample_profileId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."HealthMetricSample"
    ADD CONSTRAINT "HealthMetricSample_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES public."Profile"(id) ON UPDATE CASCADE ON DELETE RESTRICT;


--
-- Name: HealthSyncAudit HealthSyncAudit_profileId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."HealthSyncAudit"
    ADD CONSTRAINT "HealthSyncAudit_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES public."Profile"(id) ON UPDATE CASCADE ON DELETE SET NULL;


--
-- Name: HealthSyncRefreshJob HealthSyncRefreshJob_profileId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."HealthSyncRefreshJob"
    ADD CONSTRAINT "HealthSyncRefreshJob_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES public."Profile"(id) ON UPDATE CASCADE ON DELETE CASCADE;


--
-- Name: HealthSyncSnapshot HealthSyncSnapshot_profileId_dailyHealthDataId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."HealthSyncSnapshot"
    ADD CONSTRAINT "HealthSyncSnapshot_profileId_dailyHealthDataId_fkey" FOREIGN KEY ("profileId", "dailyHealthDataId") REFERENCES public."DailyHealthData"("profileId", id) ON UPDATE CASCADE ON DELETE RESTRICT;


--
-- Name: HealthSyncSnapshot HealthSyncSnapshot_profileId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."HealthSyncSnapshot"
    ADD CONSTRAINT "HealthSyncSnapshot_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES public."Profile"(id) ON UPDATE CASCADE ON DELETE RESTRICT;


--
-- Name: HeartRateSample HeartRateSample_profileId_dailyHealthDataId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."HeartRateSample"
    ADD CONSTRAINT "HeartRateSample_profileId_dailyHealthDataId_fkey" FOREIGN KEY ("profileId", "dailyHealthDataId") REFERENCES public."DailyHealthData"("profileId", id) ON UPDATE CASCADE ON DELETE RESTRICT;


--
-- Name: HeartRateSample HeartRateSample_profileId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."HeartRateSample"
    ADD CONSTRAINT "HeartRateSample_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES public."Profile"(id) ON UPDATE CASCADE ON DELETE RESTRICT;


--
-- Name: ModelEpisode ModelEpisode_profileId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."ModelEpisode"
    ADD CONSTRAINT "ModelEpisode_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES public."Profile"(id) ON UPDATE CASCADE ON DELETE RESTRICT;


--
-- Name: ModelRecoveryRun ModelRecoveryRun_episodeId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."ModelRecoveryRun"
    ADD CONSTRAINT "ModelRecoveryRun_episodeId_fkey" FOREIGN KEY ("episodeId") REFERENCES public."ModelEpisode"(id) ON UPDATE CASCADE ON DELETE CASCADE;


--
-- Name: ModelUnknownInterval ModelUnknownInterval_episodeId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."ModelUnknownInterval"
    ADD CONSTRAINT "ModelUnknownInterval_episodeId_fkey" FOREIGN KEY ("episodeId") REFERENCES public."ModelEpisode"(id) ON UPDATE CASCADE ON DELETE CASCADE;


--
-- Name: PhysiologyV7DailyResult PhysiologyV7DailyResult_profileId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."PhysiologyV7DailyResult"
    ADD CONSTRAINT "PhysiologyV7DailyResult_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES public."Profile"(id) ON UPDATE CASCADE ON DELETE RESTRICT;


--
-- Name: PhysiologyV7Lifecycle PhysiologyV7Lifecycle_profileId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."PhysiologyV7Lifecycle"
    ADD CONSTRAINT "PhysiologyV7Lifecycle_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES public."Profile"(id) ON UPDATE CASCADE ON DELETE RESTRICT;


--
-- Name: PhysiologyV7ShadowDiagnostic PhysiologyV7ShadowDiagnostic_profileId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."PhysiologyV7ShadowDiagnostic"
    ADD CONSTRAINT "PhysiologyV7ShadowDiagnostic_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES public."Profile"(id) ON UPDATE CASCADE ON DELETE RESTRICT;


--
-- Name: ProfileApiKey ProfileApiKey_profileId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."ProfileApiKey"
    ADD CONSTRAINT "ProfileApiKey_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES public."Profile"(id) ON UPDATE CASCADE ON DELETE RESTRICT;


--
-- Name: Profile Profile_userId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."Profile"
    ADD CONSTRAINT "Profile_userId_fkey" FOREIGN KEY ("userId") REFERENCES public."User"(id) ON UPDATE CASCADE ON DELETE RESTRICT;


--
-- Name: ProgramExercise ProgramExercise_profileId_exerciseCatalogId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."ProgramExercise"
    ADD CONSTRAINT "ProgramExercise_profileId_exerciseCatalogId_fkey" FOREIGN KEY ("profileId", "exerciseCatalogId") REFERENCES public."ExerciseCatalog"("profileId", id) ON UPDATE CASCADE ON DELETE RESTRICT;


--
-- Name: ProgramExercise ProgramExercise_profileId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."ProgramExercise"
    ADD CONSTRAINT "ProgramExercise_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES public."Profile"(id) ON UPDATE CASCADE ON DELETE RESTRICT;


--
-- Name: ProgramExercise ProgramExercise_profileId_programVersionId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."ProgramExercise"
    ADD CONSTRAINT "ProgramExercise_profileId_programVersionId_fkey" FOREIGN KEY ("profileId", "programVersionId") REFERENCES public."TrainingProgramVersion"("profileId", id) ON UPDATE CASCADE ON DELETE CASCADE;


--
-- Name: ExperimentalCessationDetrainingShadow RelMuscleCessation_episode_profile_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."ExperimentalCessationDetrainingShadow"
    ADD CONSTRAINT "RelMuscleCessation_episode_profile_fkey" FOREIGN KEY ("modelEpisodeId", "profileId") REFERENCES public."ModelEpisode"(id, "profileId") ON UPDATE CASCADE ON DELETE RESTRICT;


--
-- Name: ExperimentalSkeletalMuscleDeltaShadow RelMuscleDelta_episode_profile_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."ExperimentalSkeletalMuscleDeltaShadow"
    ADD CONSTRAINT "RelMuscleDelta_episode_profile_fkey" FOREIGN KEY ("modelEpisodeId", "profileId") REFERENCES public."ModelEpisode"(id, "profileId") ON UPDATE CASCADE ON DELETE RESTRICT;


--
-- Name: RestingHeartRateSample RestingHeartRateSample_profileId_dailyHealthDataId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."RestingHeartRateSample"
    ADD CONSTRAINT "RestingHeartRateSample_profileId_dailyHealthDataId_fkey" FOREIGN KEY ("profileId", "dailyHealthDataId") REFERENCES public."DailyHealthData"("profileId", id) ON UPDATE CASCADE ON DELETE RESTRICT;


--
-- Name: RestingHeartRateSample RestingHeartRateSample_profileId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."RestingHeartRateSample"
    ADD CONSTRAINT "RestingHeartRateSample_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES public."Profile"(id) ON UPDATE CASCADE ON DELETE RESTRICT;


--
-- Name: Session Session_userId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."Session"
    ADD CONSTRAINT "Session_userId_fkey" FOREIGN KEY ("userId") REFERENCES public."User"(id) ON UPDATE CASCADE ON DELETE CASCADE;


--
-- Name: SleepSegment SleepSegment_profileId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."SleepSegment"
    ADD CONSTRAINT "SleepSegment_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES public."Profile"(id) ON UPDATE CASCADE ON DELETE RESTRICT;


--
-- Name: StepperCreateOperation StepperCreateOperation_profileId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."StepperCreateOperation"
    ADD CONSTRAINT "StepperCreateOperation_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES public."Profile"(id) ON UPDATE CASCADE ON DELETE RESTRICT;


--
-- Name: StepperEquipmentAssignment StepperEquipmentAssignment_profileId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."StepperEquipmentAssignment"
    ADD CONSTRAINT "StepperEquipmentAssignment_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES public."Profile"(id) ON UPDATE CASCADE ON DELETE RESTRICT;


--
-- Name: StepperReconciliationCandidate StepperReconciliationCandidate_profileId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."StepperReconciliationCandidate"
    ADD CONSTRAINT "StepperReconciliationCandidate_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES public."Profile"(id) ON UPDATE CASCADE ON DELETE RESTRICT;


--
-- Name: StepperReconciliationCandidate StepperReconciliationCandidate_profileId_garminWorkoutId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."StepperReconciliationCandidate"
    ADD CONSTRAINT "StepperReconciliationCandidate_profileId_garminWorkoutId_fkey" FOREIGN KEY ("profileId", "garminWorkoutId") REFERENCES public."Workout"("profileId", id) ON UPDATE CASCADE ON DELETE RESTRICT;


--
-- Name: StepperReconciliationCandidate StepperReconciliationCandidate_profileId_groupId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."StepperReconciliationCandidate"
    ADD CONSTRAINT "StepperReconciliationCandidate_profileId_groupId_fkey" FOREIGN KEY ("profileId", "groupId") REFERENCES public."StepperReconciliationGroup"("profileId", id) ON UPDATE CASCADE ON DELETE CASCADE;


--
-- Name: StepperReconciliationCandidate StepperReconciliationCandidate_profileId_manualWorkoutId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."StepperReconciliationCandidate"
    ADD CONSTRAINT "StepperReconciliationCandidate_profileId_manualWorkoutId_fkey" FOREIGN KEY ("profileId", "manualWorkoutId") REFERENCES public."Workout"("profileId", id) ON UPDATE CASCADE ON DELETE RESTRICT;


--
-- Name: StepperReconciliationGroup StepperReconciliationGroup_profileId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."StepperReconciliationGroup"
    ADD CONSTRAINT "StepperReconciliationGroup_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES public."Profile"(id) ON UPDATE CASCADE ON DELETE RESTRICT;


--
-- Name: StepperReconciliationGroup StepperReconciliationGroup_profileId_provisionalWorkoutId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."StepperReconciliationGroup"
    ADD CONSTRAINT "StepperReconciliationGroup_profileId_provisionalWorkoutId_fkey" FOREIGN KEY ("profileId", "provisionalWorkoutId") REFERENCES public."Workout"("profileId", id) ON UPDATE CASCADE ON DELETE RESTRICT;


--
-- Name: StrengthDiaryProgramChange StrengthDiaryProgramChange_sessionId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."StrengthDiaryProgramChange"
    ADD CONSTRAINT "StrengthDiaryProgramChange_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES public."StrengthDiarySession"(id) ON UPDATE CASCADE ON DELETE CASCADE;


--
-- Name: StrengthDiarySession StrengthDiarySession_id_currentSnapshotRevision_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."StrengthDiarySession"
    ADD CONSTRAINT "StrengthDiarySession_id_currentSnapshotRevision_fkey" FOREIGN KEY (id, "currentSnapshotRevision") REFERENCES public."StrengthSessionAccountingSnapshot"("sessionId", "snapshotRevision") DEFERRABLE INITIALLY DEFERRED;


--
-- Name: StrengthDiarySession StrengthDiarySession_profileId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."StrengthDiarySession"
    ADD CONSTRAINT "StrengthDiarySession_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES public."Profile"(id) ON UPDATE CASCADE ON DELETE RESTRICT;


--
-- Name: StrengthDiarySession StrengthDiarySession_profileId_matchedWorkoutId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."StrengthDiarySession"
    ADD CONSTRAINT "StrengthDiarySession_profileId_matchedWorkoutId_fkey" FOREIGN KEY ("profileId", "matchedWorkoutId") REFERENCES public."Workout"("profileId", id) ON UPDATE CASCADE ON DELETE RESTRICT;


--
-- Name: StrengthDiarySession StrengthDiarySession_profileId_programId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."StrengthDiarySession"
    ADD CONSTRAINT "StrengthDiarySession_profileId_programId_fkey" FOREIGN KEY ("profileId", "programId") REFERENCES public."TrainingProgram"("profileId", id) ON UPDATE CASCADE ON DELETE RESTRICT;


--
-- Name: StrengthDiarySession StrengthDiarySession_profileId_programVersionId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."StrengthDiarySession"
    ADD CONSTRAINT "StrengthDiarySession_profileId_programVersionId_fkey" FOREIGN KEY ("profileId", "programVersionId") REFERENCES public."TrainingProgramVersion"("profileId", id) ON UPDATE CASCADE ON DELETE RESTRICT;


--
-- Name: StrengthSessionAccountingOperation StrengthSessionAccountingOperation_sessionId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."StrengthSessionAccountingOperation"
    ADD CONSTRAINT "StrengthSessionAccountingOperation_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES public."StrengthDiarySession"(id) ON UPDATE CASCADE ON DELETE CASCADE;


--
-- Name: StrengthSessionAccountingOperation StrengthSessionAccountingOperation_sessionId_resultSnapsho_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."StrengthSessionAccountingOperation"
    ADD CONSTRAINT "StrengthSessionAccountingOperation_sessionId_resultSnapsho_fkey" FOREIGN KEY ("sessionId", "resultSnapshotRevision") REFERENCES public."StrengthSessionAccountingSnapshot"("sessionId", "snapshotRevision") DEFERRABLE INITIALLY DEFERRED;


--
-- Name: StrengthSessionAccountingSnapshot StrengthSessionAccountingSnapshot_sessionId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."StrengthSessionAccountingSnapshot"
    ADD CONSTRAINT "StrengthSessionAccountingSnapshot_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES public."StrengthDiarySession"(id) ON UPDATE CASCADE ON DELETE CASCADE;


--
-- Name: StrengthSessionExercise StrengthSessionExercise_profileId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."StrengthSessionExercise"
    ADD CONSTRAINT "StrengthSessionExercise_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES public."Profile"(id) ON UPDATE CASCADE ON DELETE RESTRICT;


--
-- Name: StrengthSessionExercise StrengthSessionExercise_profileId_sessionId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."StrengthSessionExercise"
    ADD CONSTRAINT "StrengthSessionExercise_profileId_sessionId_fkey" FOREIGN KEY ("profileId", "sessionId") REFERENCES public."StrengthDiarySession"("profileId", id) ON UPDATE CASCADE ON DELETE CASCADE;


--
-- Name: StrengthSessionExercise StrengthSessionExercise_profileId_sourceExerciseCatalogId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."StrengthSessionExercise"
    ADD CONSTRAINT "StrengthSessionExercise_profileId_sourceExerciseCatalogId_fkey" FOREIGN KEY ("profileId", "sourceExerciseCatalogId") REFERENCES public."ExerciseCatalog"("profileId", id) ON UPDATE CASCADE ON DELETE RESTRICT;


--
-- Name: StrengthSet StrengthSet_sessionExerciseId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."StrengthSet"
    ADD CONSTRAINT "StrengthSet_sessionExerciseId_fkey" FOREIGN KEY ("sessionExerciseId") REFERENCES public."StrengthSessionExercise"(id) ON UPDATE CASCADE ON DELETE CASCADE;


--
-- Name: TrainingProgramVersion TrainingProgramVersion_profileId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."TrainingProgramVersion"
    ADD CONSTRAINT "TrainingProgramVersion_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES public."Profile"(id) ON UPDATE CASCADE ON DELETE RESTRICT;


--
-- Name: TrainingProgramVersion TrainingProgramVersion_profileId_programId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."TrainingProgramVersion"
    ADD CONSTRAINT "TrainingProgramVersion_profileId_programId_fkey" FOREIGN KEY ("profileId", "programId") REFERENCES public."TrainingProgram"("profileId", id) ON UPDATE CASCADE ON DELETE CASCADE;


--
-- Name: TrainingProgram TrainingProgram_profileId_currentVersionId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."TrainingProgram"
    ADD CONSTRAINT "TrainingProgram_profileId_currentVersionId_fkey" FOREIGN KEY ("profileId", "currentVersionId") REFERENCES public."TrainingProgramVersion"("profileId", id) ON UPDATE CASCADE ON DELETE RESTRICT;


--
-- Name: TrainingProgram TrainingProgram_profileId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."TrainingProgram"
    ADD CONSTRAINT "TrainingProgram_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES public."Profile"(id) ON UPDATE CASCADE ON DELETE RESTRICT;


--
-- Name: TrainingRefreshJob TrainingRefreshJob_profileId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."TrainingRefreshJob"
    ADD CONSTRAINT "TrainingRefreshJob_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES public."Profile"(id) ON UPDATE CASCADE ON DELETE CASCADE;


--
-- Name: TrainingSetCreateOperation TrainingSetCreateOperation_profileId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."TrainingSetCreateOperation"
    ADD CONSTRAINT "TrainingSetCreateOperation_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES public."Profile"(id) ON UPDATE CASCADE ON DELETE RESTRICT;


--
-- Name: TrainingSourceChange TrainingSourceChange_profileId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."TrainingSourceChange"
    ADD CONSTRAINT "TrainingSourceChange_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES public."Profile"(id) ON UPDATE CASCADE ON DELETE RESTRICT;


--
-- Name: UnifiedExperimentalPhysiologyStateV2 UnifiedExperimentalPhysiologyStateV2_profileId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."UnifiedExperimentalPhysiologyStateV2"
    ADD CONSTRAINT "UnifiedExperimentalPhysiologyStateV2_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES public."Profile"(id) ON UPDATE CASCADE ON DELETE RESTRICT;


--
-- Name: UnifiedExperimentalPhysiologyStateV2 UnifiedExperimentalPhysiologyStateV2_profileId_modelEpisod_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."UnifiedExperimentalPhysiologyStateV2"
    ADD CONSTRAINT "UnifiedExperimentalPhysiologyStateV2_profileId_modelEpisod_fkey" FOREIGN KEY ("profileId", "modelEpisodeId") REFERENCES public."ModelEpisode"("profileId", id) ON UPDATE CASCADE ON DELETE RESTRICT;


--
-- Name: UnifiedExperimentalPhysiologyState UnifiedExperimentalPhysiologyState_profileId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."UnifiedExperimentalPhysiologyState"
    ADD CONSTRAINT "UnifiedExperimentalPhysiologyState_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES public."Profile"(id) ON UPDATE CASCADE ON DELETE RESTRICT;


--
-- Name: UnifiedPublicationBlock UnifiedPublicationBlock_profileId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."UnifiedPublicationBlock"
    ADD CONSTRAINT "UnifiedPublicationBlock_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES public."Profile"(id) ON UPDATE CASCADE ON DELETE CASCADE;


--
-- Name: WorkInterval WorkInterval_profileId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."WorkInterval"
    ADD CONSTRAINT "WorkInterval_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES public."Profile"(id) ON UPDATE CASCADE ON DELETE RESTRICT;


--
-- Name: Workout Workout_profileId_dailyHealthDataId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."Workout"
    ADD CONSTRAINT "Workout_profileId_dailyHealthDataId_fkey" FOREIGN KEY ("profileId", "dailyHealthDataId") REFERENCES public."DailyHealthData"("profileId", id) ON UPDATE CASCADE ON DELETE RESTRICT;


--
-- Name: Workout Workout_profileId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."Workout"
    ADD CONSTRAINT "Workout_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES public."Profile"(id) ON UPDATE CASCADE ON DELETE RESTRICT;


--
-- Name: Workout Workout_profileId_supersededByWorkoutId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."Workout"
    ADD CONSTRAINT "Workout_profileId_supersededByWorkoutId_fkey" FOREIGN KEY ("profileId", "supersededByWorkoutId") REFERENCES public."Workout"("profileId", id) ON UPDATE CASCADE ON DELETE RESTRICT;


--
-- PostgreSQL database dump complete
--

\unrestrict cfac986e3a555c913b2268a57abcb5b2e3a294326104542c847543ed96806588
