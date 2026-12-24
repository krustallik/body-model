import { createHash, randomBytes } from "node:crypto";

// 32 symbols without the look-alikes I, O, 0 and 1, so one random byte gives one symbol without bias.
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const CODE_LENGTH = 10;

/** A one-time code of 50 random bits, shown as two groups of five. */
export function newTrainerCode(random: (size: number) => Uint8Array = randomBytes): string {
  const symbols = Array.from(random(CODE_LENGTH), (byte) => ALPHABET[byte % ALPHABET.length]!).join("");
  return `${symbols.slice(0, CODE_LENGTH / 2)}-${symbols.slice(CODE_LENGTH / 2)}`;
}

/** What the person typed, without case, spaces and dashes; null when it cannot be a code. */
export function normalizeTrainerCode(input: string): string | null {
  const symbols = input.toUpperCase().replace(/[\s\p{Pd}]/gu, "");
  return symbols.length === CODE_LENGTH && [...symbols].every((symbol) => ALPHABET.includes(symbol)) ? symbols : null;
}

/** Only this hash is stored. */
export function trainerCodeHash(normalizedCode: string): string {
  return createHash("sha256").update(`trainer-invite:${normalizedCode}`, "utf8").digest("hex");
}
