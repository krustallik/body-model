import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { CANONICAL_EXERCISE_IDENTITIES } from "@/modules/training/canonical-exercise-identity";
import {
  EMPTY_INSTALL_TEST_DATABASE_NAME,
  POSTCOMMIT_TEST_DATABASE_ROLE,
  requireIsolatedStage01Database,
} from "@/modules/training/testing/require-isolated-database";

vi.mock("@/modules/auth/email-flow", () => ({
  runAuthEmailFlow: async (_action: string, task: () => Promise<void>) => {
    try { await task(); } catch { /* public registration acknowledgements stay generic */ }
  },
}));

const databaseUrl = process.env.DATABASE_URL;
const isolatedDatabase = requireIsolatedStage01Database(databaseUrl, process.env.BODYCAST_STAGE01_MODE, "test");
if (isolatedDatabase.databaseName !== EMPTY_INSTALL_TEST_DATABASE_NAME
  || isolatedDatabase.role !== POSTCOMMIT_TEST_DATABASE_ROLE) {
  throw new Error("Fresh empty-install integration requires its dedicated isolated PostgreSQL database");
}

const prisma = new PrismaClient({ datasourceUrl: databaseUrl });
const mailbox = new Map<string, string>();
const createdUserIds = new Set<string>();
const createdProfileIds = new Set<number>();
const origin = "http://localhost:3000";
let registrationStart: typeof import("@/app/api/registration/start/route").POST;
let registrationVerify: typeof import("@/app/api/auth/[...all]/route").POST;

function request(path: string, body: unknown, ip: string): Request {
  return new Request(`${origin}${path}`, {
    method: "POST",
    headers: { origin, "content-type": "application/json", "x-forwarded-for": ip },
    body: JSON.stringify(body),
  });
}

async function registerNormally(email: string, name: string, ip: string) {
  const response = await registrationStart(request("/api", { email, name }, ip));
  expect(response.status).toBe(202);
  expect(await response.json()).toEqual({ requestReceived: true });

  const pending = await prisma.user.findUniqueOrThrow({
    where: { email },
    select: { id: true, emailVerified: true, profile: { select: { id: true } } },
  });
  createdUserIds.add(pending.id);
  expect(pending).toMatchObject({ emailVerified: false, profile: null });

  const otp = mailbox.get(email);
  if (!otp) throw new Error("Isolated email provider did not capture the verification code");
  const verified = await registrationVerify(request("/api/auth/email-otp/verify-email", { email, otp }, ip));
  expect(verified.status).toBe(200);

  const user = await prisma.user.findUniqueOrThrow({
    where: { id: pending.id },
    select: { id: true, emailVerified: true, profile: { select: { id: true, userId: true, sex: true, dateOfBirth: true, heightCm: true } } },
  });
  if (!user.profile) throw new Error("Ordinary email registration did not provision its Profile");
  createdProfileIds.add(user.profile.id);
  expect(user.emailVerified).toBe(true);
  expect(user.profile).toMatchObject({ userId: user.id, sex: null, dateOfBirth: null, heightCm: null });
  return { user, profile: user.profile };
}

describe("fresh empty PostgreSQL install and ordinary multi-user registration", () => {
  beforeAll(async () => {
    process.env.IOS_SHORTCUT_API_KEY = "isolated-empty-install-shortcut-key";
    process.env.BETTER_AUTH_SECRET = "isolated-empty-install-auth-secret-32-chars";
    process.env.BETTER_AUTH_URL = origin;
    process.env.AUTH_TRUSTED_ORIGINS = origin;
    process.env.AUTH_TRUSTED_PROXIES = "127.0.0.1/32";
    process.env.AUTH_PUBLIC_REGISTRATION_ENABLED = "true";
    process.env.AUTH_PROFILE_ONE_BOOTSTRAP_ENABLED = "false";
    delete process.env.AUTH_PROFILE_ONE_OWNER_EMAIL;
    process.env.BREVO_API_KEY = "isolated-test-provider-key";
    process.env.BREVO_SENDER_EMAIL = "noreply@example.invalid";
    process.env.BREVO_SENDER_NAME = "BodyCast Test";
    process.env.AUTH_EMAIL_DAILY_LIMIT = "1000";
    process.env.AUTH_EMAIL_PUBLIC_OTP_DAILY_LIMIT = "500";

    vi.stubGlobal("fetch", vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const payload = JSON.parse(String(init?.body)) as { to?: Array<{ email: string }>; textContent?: string };
      const email = payload.to?.[0]?.email?.toLowerCase();
      const otp = payload.textContent?.match(/Код:\s*(\d{6})/)?.[1];
      if (email && otp) mailbox.set(email, otp);
      return new Response(JSON.stringify({ messageId: "isolated-provider-accepted" }), { status: 201 });
    }));

    await prisma.$connect();
    const [identity] = await prisma.$queryRaw<Array<{ databaseName: string; databaseUser: string }>>`
      SELECT current_database() AS "databaseName", current_user AS "databaseUser"
    `;
    if (identity?.databaseName !== isolatedDatabase.databaseName || identity.databaseUser !== isolatedDatabase.role) {
      throw new Error("Fresh install integration connected outside its isolated PostgreSQL identity");
    }
    expect(await prisma.user.count()).toBe(0);
    expect(await prisma.profile.count()).toBe(0);
    expect(await prisma.exerciseCatalog.count()).toBe(0);
    expect(await prisma.dailyHealthData.count()).toBe(0);
    expect(await prisma.workout.count()).toBe(0);
    const [sequence] = await prisma.$queryRaw<Array<{ lastValue: bigint; isCalled: boolean }>>`
      SELECT last_value AS "lastValue", is_called AS "isCalled" FROM public.profile_id_seq
    `;
    expect(sequence).toMatchObject({ lastValue: BigInt(1), isCalled: false });

    ({ POST: registrationStart } = await import("@/app/api/registration/start/route"));
    ({ POST: registrationVerify } = await import("@/app/api/auth/[...all]/route"));
  });

  afterAll(async () => {
    if (createdProfileIds.size) {
      await prisma.exerciseCatalog.deleteMany({ where: { profileId: { in: [...createdProfileIds] } } });
      await prisma.profile.deleteMany({ where: { id: { in: [...createdProfileIds] } } });
    }
    if (createdUserIds.size) await prisma.user.deleteMany({ where: { id: { in: [...createdUserIds] } } });
    await prisma.$disconnect();
  });

  it("creates two independent profiles and catalogs without a bootstrap identity", async () => {
    const first = await registerNormally("fresh-one@example.invalid", "First User", "198.51.100.11");
    const second = await registerNormally("fresh-two@example.invalid", "Second User", "198.51.100.12");

    expect(first.profile.id).toBe(1);
    expect(second.profile.id).toBe(2);
    expect(first.profile.userId).not.toBe(second.profile.userId);
    expect(await prisma.user.count()).toBe(2);
    expect(await prisma.profile.count()).toBe(2);

    const catalog = await prisma.exerciseCatalog.findMany({
      where: { profileId: { in: [first.profile.id, second.profile.id] } },
      select: { profileId: true, stableKey: true, name: true },
      orderBy: [{ stableKey: "asc" }, { name: "asc" }],
    });
    const firstCatalog = catalog.filter(({ profileId }) => profileId === first.profile.id);
    const secondCatalog = catalog.filter(({ profileId }) => profileId === second.profile.id);
    const canonicalCatalog = new Map(CANONICAL_EXERCISE_IDENTITIES.map(({ stableKey, displayName }) => [stableKey, displayName]));
    expect(firstCatalog).toHaveLength(CANONICAL_EXERCISE_IDENTITIES.length);
    expect(secondCatalog).toHaveLength(CANONICAL_EXERCISE_IDENTITIES.length);
    expect(new Map(firstCatalog.map(({ stableKey, name }) => [stableKey, name]))).toEqual(canonicalCatalog);
    expect(new Map(secondCatalog.map(({ stableKey, name }) => [stableKey, name]))).toEqual(canonicalCatalog);
    expect(firstCatalog.every(({ stableKey }) => Boolean(stableKey))).toBe(true);
    expect(catalog.every(({ profileId }) => [first.profile.id, second.profile.id].includes(profileId))).toBe(true);

    expect(await prisma.dailyHealthData.count()).toBe(0);
    expect(await prisma.workout.count()).toBe(0);
  });
});
