import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";

// An agent key is kept twice: its hash, which checks the key on every request, and a sealed copy, which lets the owner
// copy the key again. The sealing key is derived from BETTER_AUTH_SECRET (HKDF), so no new secret is needed. Changing
// that secret makes sealed copies unreadable; the keys keep working, because they are checked by hash.
const VERSION = "v1";
const HKDF_INFO = "bodycast calorie agent key seal v1";

export class AgentKeySealingUnavailableError extends Error {
  constructor() { super("BETTER_AUTH_SECRET must be set to seal agent keys"); this.name = "AgentKeySealingUnavailableError"; }
}

function sealingKey(): Buffer {
  const secret = process.env.BETTER_AUTH_SECRET;
  if (!secret || secret.length < 32) throw new AgentKeySealingUnavailableError();
  return Buffer.from(hkdfSync("sha256", secret, Buffer.alloc(0), HKDF_INFO, 32));
}

/** Encrypts an agent token with AES-256-GCM. The result is text that can be stored in a column. */
export function sealAgentToken(token: string): string {
  const key = sealingKey();
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const body = Buffer.concat([cipher.update(token, "utf8"), cipher.final()]);
  return [VERSION, iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), body.toString("base64url")].join(".");
}

/** The token from a sealed copy, or null when the copy is malformed or was sealed with another secret. */
export function openAgentToken(sealed: string): string | null {
  const key = sealingKey();
  const [version, ivPart, tagPart, bodyPart, ...rest] = sealed.split(".");
  if (version !== VERSION || !ivPart || !tagPart || !bodyPart || rest.length > 0) return null;
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(ivPart, "base64url"));
    decipher.setAuthTag(Buffer.from(tagPart, "base64url"));
    return Buffer.concat([decipher.update(Buffer.from(bodyPart, "base64url")), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}
