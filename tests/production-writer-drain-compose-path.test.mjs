import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";

// The preflight tooling archive ships production-writer-drain.sh without the deployed
// docker-compose.prod.yml, so the drain must use the compose file its caller passes.
describe("production writer drain compose file", () => {
  it("resolves the compose file from the caller and never from the tooling directory alone", async () => {
    const script = (await readFile(new URL("../scripts/production-writer-drain.sh", import.meta.url), "utf8"))
      .replace(/\r\n/g, "\n");
    expect(script).toContain('COMPOSE_FILE="${BODYCAST_PRODUCTION_COMPOSE_FILE:-$ROOT_DIR/docker-compose.prod.yml}"');
    const composeCalls = script.split("\n").filter((line) => line.includes("docker compose -f"));
    expect(composeCalls.length).toBeGreaterThan(0);
    for (const line of composeCalls) {
      expect(line).toContain('docker compose -f "$COMPOSE_FILE"');
      expect(line).not.toContain('"$ROOT_DIR/docker-compose.prod.yml"');
    }
  });
});
