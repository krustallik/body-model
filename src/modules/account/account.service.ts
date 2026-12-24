import { getEnv } from "@/lib/env";
import { REGISTRATION_CONSENT_VERSION } from "@/modules/auth/registration-consent";
import { deleteAccountData, findAccount, readExportPage, saveConsent, type AccountRow } from "./account-data.repository";
import { ACCOUNT_EXPORT } from "./account-tables";

type AccountOwner = { userId: string; email: string; profileId: number };

export type AccountConsentDto = { currentVersion: string; acceptedAt: string | null };

export async function getAccountConsent(userId: string): Promise<AccountConsentDto> {
  const { consents } = await findAccount(userId);
  const current = consents.find(({ version }) => version === REGISTRATION_CONSENT_VERSION);
  return { currentVersion: REGISTRATION_CONSENT_VERSION, acceptedAt: current?.acceptedAt.toISOString() ?? null };
}

export async function acceptCurrentConsent(userId: string): Promise<AccountConsentDto> {
  await saveConsent(userId, REGISTRATION_CONSENT_VERSION);
  return getAccountConsent(userId);
}

/** The person's data as the pieces of one JSON file. It reads page by page, so a long history does not fill the memory. */
export async function* exportAccount(owner: AccountOwner, now: Date): AsyncGenerator<string> {
  const { email, name, createdAt, consents } = await findAccount(owner.userId);
  yield `{"service":"BodyCast","exportedAt":${JSON.stringify(now)},"account":${JSON.stringify({ email, name, createdAt, consents })},"data":{`;
  for (const [index, source] of ACCOUNT_EXPORT.entries()) {
    yield `${index === 0 ? "" : ","}\n${JSON.stringify(source.name)}:[`;
    let after: AccountRow["id"] | null = null;
    for (;;) {
      const rows = await readExportPage(source, owner.profileId, after);
      if (rows.length === 0) break;
      yield `${after === null ? "" : ","}${rows.map((row) => JSON.stringify(row)).join(",\n")}`;
      after = rows.at(-1)!.id;
    }
    yield "]";
  }
  yield "}}\n";
}

/** The service cannot work without its owner's account, so that one is not deleted from the page. */
export function isServiceOwner(email: string): boolean {
  return getEnv().AUTH_PROFILE_ONE_OWNER_EMAIL?.trim().toLowerCase() === email.trim().toLowerCase();
}

export async function deleteAccount(owner: AccountOwner): Promise<"deleted" | "service-owner"> {
  if (isServiceOwner(owner.email)) return "service-owner";
  await deleteAccountData(owner);
  return "deleted";
}
