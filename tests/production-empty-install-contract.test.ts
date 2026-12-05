import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const workflow = readFileSync(resolve(".github/workflows/deploy-production.yml"), "utf8").replace(/\r\n/g, "\n");
const ci = readFileSync(resolve(".github/workflows/ci.yml"), "utf8").replace(/\r\n/g, "\n");
const deployGate = readFileSync(resolve("scripts/ci/production-deploy-gate.ts"), "utf8");
const hostBootstrap = readFileSync(resolve("scripts/production-empty-install-host.sh"), "utf8").replace(/\r\n/g, "\n");

describe("fresh empty install release mode", () => {
  it("requires exact current main, both CI workflows, and a distinct owner confirmation", () => {
    expect(workflow).toContain("fresh_empty_install:");
    expect(workflow).toContain('freshEmptyInstall: process.env.FRESH_EMPTY_INSTALL === "true"');
    expect(workflow).toContain("initialize-empty-bodycast-db");
    expect(workflow).toContain("production-migration-safety-ci.yml");
    expect(workflow).toContain('environment: production');
    expect(workflow).toContain('bash scripts/production-empty-install-host.sh "$DEPLOY_SHA" "$RELEASE_WORKFLOW_RUN_ID" "$RELEASE_WORKFLOW_RUN_ATTEMPT"');
    expect(deployGate).toContain('dispatchConfirm !== "initialize-empty-bodycast-db"');
    expect(deployGate).toContain('freshEmptyInstall ? "fresh-empty-install"');
  });

  it("preflights before DDL and uses only the schema baseline plus standard Prisma migration commands", () => {
    const imageLoadAt = hostBootstrap.indexOf('docker load --input "$CI_IMAGE_TAR"');
    const imageShaCheckAt = hostBootstrap.indexOf('org.bodycast.release-sha');
    const baselineDdlAt = hostBootstrap.indexOf('< "$ROOT_DIR/prisma/empty-install-baseline.sql"');
    expect(imageLoadAt).toBeGreaterThan(-1);
    expect(imageLoadAt).toBeLessThan(baselineDdlAt);
    expect(imageShaCheckAt).toBeGreaterThan(imageLoadAt);
    expect(imageShaCheckAt).toBeLessThan(baselineDdlAt);
    expect(hostBootstrap).toContain('BODYCAST_CI_IMAGE_PRELOADED=1');
    expect(hostBootstrap).toContain('trap cleanup_fresh_install EXIT');
    expect(hostBootstrap.indexOf('trap cleanup_fresh_install EXIT')).toBeLessThan(baselineDdlAt);
    expect(hostBootstrap).toContain('docker image rm "$CI_IMAGE"');
    expect(ci).toContain('docker save "bodycast-app:$RELEASE_SHA" "bodycast-migrator:$RELEASE_SHA"');
    expect(hostBootstrap).toContain('readonly CI_MIGRATOR_IMAGE="bodycast-migrator:$RELEASE_SHA"');
    expect(hostBootstrap).toContain('docker image rm "$CI_MIGRATOR_IMAGE"');
    expect(hostBootstrap.indexOf("--production-empty-install-preflight")).toBeLessThan(
      hostBootstrap.indexOf('< "$ROOT_DIR/prisma/empty-install-baseline.sql"'),
    );
    expect(hostBootstrap).toContain("compose exec -T db psql");
    expect(hostBootstrap).toContain("--production-empty-install");
    expect(hostBootstrap).toContain("bodycast_acquire_production_release_lock");
    expect(hostBootstrap).toContain("BODYCAST_EMPTY_INSTALL_CONFIRMATION");
    expect(hostBootstrap).toContain('postgres_psql_version="$(compose exec -T db psql --version)"');
    expect(hostBootstrap.match(/BODYCAST_EMPTY_INSTALL_PSQL_VERSION=\$postgres_psql_version/g)).toHaveLength(2);
    expect(hostBootstrap).toContain("AUTH_PUBLIC_REGISTRATION_ENABLED=true\\nAUTH_PROFILE_ONE_BOOTSTRAP_ENABLED=false");
    expect(ci.indexOf("Verify empty-install schema inventory detection")).toBeLessThan(
      ci.indexOf("Bootstrap the empty PostgreSQL schema through Prisma"),
    );
    expect(ci).toContain("--exclude=tests/integration/empty-install-schema-inventory.integration.test.ts");
    expect(ci).toContain("--exclude=tests/integration/fresh-empty-install.integration.test.ts");
    expect(ci).toContain("run: npm run test:integration -- tests/integration/empty-install-schema-inventory.integration.test.ts");
    expect(ci).toContain("run: npm run test:integration -- tests/integration/fresh-empty-install.integration.test.ts");
  });
});
