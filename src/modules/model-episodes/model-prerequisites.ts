import type { PrismaClient } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";

export type ModelProfileField = "sex" | "dateOfBirth" | "heightCm";

export type ModelPrerequisites = {
  /** Profile fields the model needs and the person has not filled in. */
  missingProfileFields: ModelProfileField[];
  /** Days with a recorded weight. One is enough for a first, formula-based model. */
  weighInCount: number;
};

/**
 * What a first model needs. Without a history the model still starts from
 * general formulas, using only the profile (sex, birth date, height) and one
 * weigh-in. This tells the person exactly which of those is missing.
 */
export async function getModelPrerequisites(
  profileId: number,
  client: Pick<PrismaClient, "profile" | "dailyHealthData"> = prisma,
): Promise<ModelPrerequisites> {
  const [profile, weighInCount] = await Promise.all([
    client.profile.findUnique({
      where: { id: profileId },
      select: { sex: true, dateOfBirth: true, heightCm: true },
    }),
    client.dailyHealthData.count({ where: { profileId, weightKg: { gt: 0 } } }),
  ]);
  const missingProfileFields: ModelProfileField[] = [];
  if (!profile?.sex) missingProfileFields.push("sex");
  if (!profile?.dateOfBirth) missingProfileFields.push("dateOfBirth");
  if (profile?.heightCm === null || profile?.heightCm === undefined) missingProfileFields.push("heightCm");
  return { missingProfileFields, weighInCount };
}

/** Same as {@link getModelPrerequisites}, but a lookup failure never hides the original "no model" answer. */
export async function getModelPrerequisitesOrNull(profileId: number): Promise<ModelPrerequisites | null> {
  try {
    return await getModelPrerequisites(profileId);
  } catch {
    return null;
  }
}
