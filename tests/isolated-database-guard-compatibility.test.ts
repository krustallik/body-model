import { describe, expect, it } from "vitest";
import {
  requireIsolatedStage01Database,
  STAGE01_TEST_DATABASE_NAME,
  STAGE01_TEST_DATABASE_ROLE,
} from "../src/modules/training/testing/require-isolated-database";

const stage01Url = `postgresql://${STAGE01_TEST_DATABASE_ROLE}:test-only@127.0.0.1:5432/${STAGE01_TEST_DATABASE_NAME}`;

describe("isolated database guard compatibility", () => {
  it("continues accepting the exact existing Stage 01 test target", () => {
    expect(requireIsolatedStage01Database(stage01Url, "test", "test")).toMatchObject({
      databaseName: STAGE01_TEST_DATABASE_NAME,
      role: STAGE01_TEST_DATABASE_ROLE,
      host: "127.0.0.1",
      port: 5432,
      mode: "test",
    });
  });

  it("continues rejecting production and mismatched identities", () => {
    for (const databaseUrl of [
      "postgresql://bodycast:test-only@127.0.0.1:5432/bodycast",
      stage01Url.replace("127.0.0.1", "192.0.2.1"),
      stage01Url.replace(STAGE01_TEST_DATABASE_ROLE, "wrong_role"),
      stage01Url.replace(":5432/", ":5433/"),
    ]) {
      expect(() => requireIsolatedStage01Database(databaseUrl, "test", "test")).toThrow();
    }
  });
});
