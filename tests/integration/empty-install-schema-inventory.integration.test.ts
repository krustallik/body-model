import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readEmptyInstallSchemaInventory } from "../../scripts/production-empty-install-bootstrap.mjs";
import {
  EMPTY_INSTALL_TEST_DATABASE_NAME,
  POSTCOMMIT_TEST_DATABASE_PORT,
  POSTCOMMIT_TEST_DATABASE_ROLE,
  requireIsolatedStage01Database,
} from "@/modules/training/testing/require-isolated-database";

const databaseUrl = process.env.DATABASE_URL;
const target = requireIsolatedStage01Database(databaseUrl, process.env.BODYCAST_STAGE01_MODE, "test");
if (target.databaseName !== EMPTY_INSTALL_TEST_DATABASE_NAME
  || target.role !== POSTCOMMIT_TEST_DATABASE_ROLE
  || target.port !== POSTCOMMIT_TEST_DATABASE_PORT && target.port !== 55583) {
  throw new Error("Schema inventory integration requires the isolated empty-install PostgreSQL database");
}

const prisma = new PrismaClient({ datasourceUrl: databaseUrl });
const relationProbe = "bodycast_empty_install_inventory_relation";
const sequenceProbe = "bodycast_empty_install_inventory_sequence";
const typeProbe = "bodycast_empty_install_inventory_type";
const routineProbe = "bodycast_empty_install_inventory_routine";
let connected = false;
const created = { schema: false, relation: false, sequence: false, type: false, routine: false, extension: false };

async function assertProbeNamesAvailable() {
  const [objects] = await prisma.$queryRaw<Array<Record<string, boolean>>>`
    SELECT
      EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'pgdata') AS "schemaExists",
      EXISTS (
        SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relname = ${sequenceProbe}
      ) AS "sequenceExists",
      EXISTS (
        SELECT 1 FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
        WHERE n.nspname = 'public' AND t.typname = ${typeProbe}
      ) AS "typeExists",
      EXISTS (
        SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public' AND p.proname = ${routineProbe}
      ) AS "routineExists",
      EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'hstore') AS "extensionExists"
  `;
  if (objects && Object.values(objects).some(Boolean)) {
    throw new Error("Schema inventory integration sentinel names are already in use");
  }
}

async function removeCreatedProbeObjects() {
  if (!connected) return;
  if (created.extension) {
    await prisma.$executeRawUnsafe(`DROP EXTENSION hstore`);
    created.extension = false;
  }
  if (created.routine) {
    await prisma.$executeRawUnsafe(`DROP FUNCTION public.${routineProbe}()`);
    created.routine = false;
  }
  if (created.type) {
    await prisma.$executeRawUnsafe(`DROP TYPE public.${typeProbe}`);
    created.type = false;
  }
  if (created.sequence) {
    await prisma.$executeRawUnsafe(`DROP SEQUENCE public.${sequenceProbe}`);
    created.sequence = false;
  }
  if (created.relation) {
    await prisma.$executeRawUnsafe(`DROP TABLE pgdata.${relationProbe}`);
    created.relation = false;
  }
  if (created.schema) {
    await prisma.$executeRawUnsafe(`DROP SCHEMA pgdata`);
    created.schema = false;
  }
}

describe("fresh empty-install catalog inventory query", () => {
  beforeAll(async () => {
    await prisma.$connect();
    const [identity] = await prisma.$queryRaw<Array<{ databaseName: string; databaseUser: string }>>`
      SELECT current_database() AS "databaseName", current_user AS "databaseUser"
    `;
    if (identity?.databaseName !== target.databaseName || identity.databaseUser !== target.role) {
      throw new Error("Schema inventory integration connected outside its isolated PostgreSQL identity");
    }
    connected = true;
  });

  afterAll(async () => {
    try { await removeCreatedProbeObjects(); } finally { await prisma.$disconnect(); }
  });

  it("detects user catalog objects and treats pgdata as a non-system schema", async () => {
    try {
      await assertProbeNamesAvailable();
      await prisma.$executeRawUnsafe(`CREATE SCHEMA pgdata`);
      created.schema = true;
      await prisma.$executeRawUnsafe(`CREATE TABLE pgdata.${relationProbe} (id integer)`);
      created.relation = true;
      await prisma.$executeRawUnsafe(`CREATE SEQUENCE public.${sequenceProbe}`);
      created.sequence = true;
      await prisma.$executeRawUnsafe(`CREATE TYPE public.${typeProbe} AS (id integer)`);
      created.type = true;
      await prisma.$executeRawUnsafe(`CREATE FUNCTION public.${routineProbe}() RETURNS integer LANGUAGE SQL IMMUTABLE AS 'SELECT 1'`);
      created.routine = true;
      await prisma.$executeRawUnsafe(`CREATE EXTENSION hstore WITH SCHEMA public`);
      created.extension = true;

      const inventory = await readEmptyInstallSchemaInventory(prisma);
      expect(inventory).toEqual({
        hasAdditionalSchemas: true,
        hasRelations: true,
        hasRoutines: true,
        hasTypes: true,
        hasExtensions: true,
      });
    } finally {
      await removeCreatedProbeObjects();
    }
  });
});
