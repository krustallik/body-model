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

async function removeProbeObjects() {
  await prisma.$executeRawUnsafe(`DROP EXTENSION IF EXISTS hstore`);
  await prisma.$executeRawUnsafe(`DROP FUNCTION IF EXISTS public.${routineProbe}()`);
  await prisma.$executeRawUnsafe(`DROP TYPE IF EXISTS public.${typeProbe}`);
  await prisma.$executeRawUnsafe(`DROP SEQUENCE IF EXISTS public.${sequenceProbe}`);
  await prisma.$executeRawUnsafe(`DROP SCHEMA IF EXISTS pgdata CASCADE`);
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
    await removeProbeObjects();
  });

  afterAll(async () => {
    try { await removeProbeObjects(); } finally { await prisma.$disconnect(); }
  });

  it("detects user catalog objects and treats pgdata as a non-system schema", async () => {
    try {
      await prisma.$executeRawUnsafe(`CREATE SCHEMA pgdata`);
      await prisma.$executeRawUnsafe(`CREATE TABLE pgdata.${relationProbe} (id integer)`);
      await prisma.$executeRawUnsafe(`CREATE SEQUENCE public.${sequenceProbe}`);
      await prisma.$executeRawUnsafe(`CREATE TYPE public.${typeProbe} AS (id integer)`);
      await prisma.$executeRawUnsafe(`CREATE FUNCTION public.${routineProbe}() RETURNS integer LANGUAGE SQL IMMUTABLE AS 'SELECT 1'`);
      await prisma.$executeRawUnsafe(`CREATE EXTENSION hstore WITH SCHEMA public`);

      const inventory = await readEmptyInstallSchemaInventory(prisma);
      expect(inventory).toEqual({
        hasAdditionalSchemas: true,
        hasRelations: true,
        hasRoutines: true,
        hasTypes: true,
        hasExtensions: true,
      });
    } finally {
      await removeProbeObjects();
    }
  });
});
