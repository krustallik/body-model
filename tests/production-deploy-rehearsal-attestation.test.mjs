import { generateKeyPairSync, sign } from "node:crypto";
import { describe, expect, it } from "vitest";
import { verifyRehearsalDeployAttestation } from "../scripts/production-deploy-attestation.mjs";

const releaseSha = "a".repeat(40);
const expected = { releaseSha, runId: "12345", runAttempt: "2" };
const now = Date.UTC(2026, 10, 29, 12, 0, 0);
const nowSeconds = Math.floor(now / 1000);
const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: "jwk" }), kid: "rehearsal-test-key", alg: "RS256", use: "sig" };
const jwks = { keys: [jwk] };

function tokenFor(overrides = {}, key = privateKey) {
  const claims = {
    iss: "https://token.actions.githubusercontent.com",
    aud: "bodycast-isolated-rehearsal",
    repository: "krustallik/body-model",
    actor_id: 126446430,
    event_name: "workflow_dispatch",
    ref: "refs/heads/main",
    workflow_ref: "krustallik/body-model/.github/workflows/deploy-rehearsal.yml@refs/heads/main",
    environment: "bodycast-rehearsal",
    runner_environment: "github-hosted",
    sha: releaseSha,
    workflow_sha: releaseSha,
    run_id: expected.runId,
    run_attempt: expected.runAttempt,
    jti: "bodycast-rehearsal-test-jti-0001",
    iat: nowSeconds,
    exp: nowSeconds + 300,
    ...overrides,
  };
  const header = { alg: "RS256", kid: "rehearsal-test-key", typ: "JWT" };
  const signingInput = `${Buffer.from(JSON.stringify(header)).toString("base64url")}.${Buffer.from(JSON.stringify(claims)).toString("base64url")}`;
  const signature = sign("RSA-SHA256", Buffer.from(signingInput), key).toString("base64url");
  return `${signingInput}.${signature}`;
}

function verify(overrides = {}, callExpected = expected) {
  return verifyRehearsalDeployAttestation({
    token: tokenFor(overrides),
    jwks,
    expected: callExpected,
  }, now);
}

describe("isolated rehearsal deploy OIDC attestation", () => {
  it("accepts the signed exact-SHA rehearsal workflow and run attempt", () => {
    const verified = verify();

    expect(verified).toMatchObject({
      schemaVersion: 1,
      releaseSha,
      runId: expected.runId,
      runAttempt: expected.runAttempt,
      actorId: "126446430",
    });
    expect(verified.jtiDigest).toMatch(/^[a-f0-9]{64}$/);
  });

  it.each([
    [{ iss: "https://example.invalid" }, /issuer/],
    [{ repository: "someone-else/body-model" }, /repository/],
    [{ actor_id: 7 }, /pinned owner actor/],
    [{ event_name: "push" }, /manual owner dispatch/],
    [{ ref: "refs/heads/feature/rehearsal" }, /main ref/],
    [{ workflow_ref: "krustallik/body-model/.github/workflows/deploy-production.yml@refs/heads/main" }, /workflow/],
    [{ environment: "production" }, /environment/],
    [{ runner_environment: "self-hosted" }, /runner/],
    [{ sha: "b".repeat(40) }, /release SHA/],
    [{ workflow_sha: "b".repeat(40) }, /workflow SHA/],
    [{ run_id: "54321" }, /workflow run ID/],
    [{ run_attempt: "3" }, /workflow run attempt/],
    [{ jti: undefined }, /token ID|jti/i],
    [{ jti: "" }, /token ID|jti/i],
  ])("rejects a token with a mismatched rehearsal claim", (overrides, message) => {
    expect(() => verify(overrides)).toThrow(message);
  });

  it.each([
    [{ releaseSha: "b".repeat(40), runId: expected.runId, runAttempt: expected.runAttempt }, /release SHA/],
    [{ releaseSha, runId: "54321", runAttempt: expected.runAttempt }, /run ID/],
    [{ releaseSha, runId: expected.runId, runAttempt: "3" }, /run attempt/],
  ])("rejects an attestation that does not match the expected release context", (callExpected, message) => {
    expect(() => verify({}, callExpected)).toThrow(message);
  });

  it("rejects production workflow, environment, and audience claims", () => {
    const productionClaims = [
      { aud: "bodycast-production-migration-free-serving" },
      { workflow_ref: "krustallik/body-model/.github/workflows/deploy-production.yml@refs/heads/main" },
      { environment: "production" },
    ];

    for (const override of productionClaims) expect(() => verify(override)).toThrow();
  });

  it("rejects an extra audience even when the rehearsal audience is present", () => {
    expect(() => verify({ aud: ["bodycast-isolated-rehearsal", "additional-audience"] })).toThrow(/audience/);
  });

  it("rejects malformed tokens and invalid signatures", () => {
    expect(() => verifyRehearsalDeployAttestation({ token: "not.a.jwt", jwks, expected }, now)).toThrow();

    const otherKey = generateKeyPairSync("rsa", { modulusLength: 2048 });
    expect(() => verifyRehearsalDeployAttestation({ token: tokenFor({}, otherKey.privateKey), jwks, expected }, now))
      .toThrow(/signature/i);
  });

  it("rejects expired, future, and overlong tokens", () => {
    expect(() => verify({ exp: nowSeconds - 120 })).toThrow(/expiration|expired/i);
    expect(() => verify({ iat: nowSeconds + 120 })).toThrow(/issued|future|time/i);
    expect(() => verify({ nbf: nowSeconds + 120 })).toThrow(/not.before|future|time/i);
    expect(() => verify({ exp: nowSeconds + 3600 })).toThrow(/lifetime|short|expiration/i);
  });
});
