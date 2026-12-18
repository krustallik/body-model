import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { AGENT_POLICY_VERSION } from "./agent-policy";

const TTL = 15 * 60 * 1000;
function secret(): string {
  const value = process.env.BETTER_AUTH_SECRET;
  if (!value || value.length < 32) throw new Error("Agent policy signing is unavailable");
  return value;
}
function sign(payload: string, key: string) {
  return createHmac("sha256", key).update(payload).digest("base64url");
}
export function issuePolicyChallenge(keyId: string, now = Date.now(), key = secret()): string {
  const payload = Buffer.from(JSON.stringify([keyId, AGENT_POLICY_VERSION, now + TTL, randomBytes(16).toString("base64url")])).toString("base64url");
  return `${payload}.${sign(payload, key)}`;
}
export function verifyPolicyChallenge(keyId: string, challenge: string, now = Date.now(), key = secret()): boolean {
  if (challenge.length > 512) return false;
  const [payload, signature, extra] = challenge.split(".");
  if (!payload || !signature || extra !== undefined) return false;
  const expected = Buffer.from(sign(payload, key));
  const supplied = Buffer.from(signature);
  if (expected.length !== supplied.length || !timingSafeEqual(expected, supplied)) return false;
  try {
    const [id, version, expires] = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as unknown[];
    return id === keyId && version === AGENT_POLICY_VERSION && typeof expires === "number" && expires >= now && expires <= now + TTL;
  } catch { return false; }
}