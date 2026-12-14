import type { PrismaClient } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";

export type FibrePreferenceRow = {
  fibreTracking: boolean;
  sex: "male" | "female" | null;
  dateOfBirth: string | null;
};

export class FibrePreferenceRepository {
  constructor(private readonly client: PrismaClient = prisma) {}

  async get(profileId: number): Promise<FibrePreferenceRow | null> {
    const row = await this.client.profile.findUnique({
      where: { id: profileId },
      select: { fibreTracking: true, sex: true, dateOfBirth: true },
    });
    if (!row) return null;
    return {
      fibreTracking: row.fibreTracking,
      sex: row.sex === "male" || row.sex === "female" ? row.sex : null,
      dateOfBirth: row.dateOfBirth ? row.dateOfBirth.toISOString().slice(0, 10) : null,
    };
  }

  /** Turning the option off hides fibre; nothing stored is deleted, and turning it on again shows it back. */
  async setTracking(profileId: number, fibreTracking: boolean): Promise<FibrePreferenceRow | null> {
    try {
      await this.client.profile.update({ where: { id: profileId }, data: { fibreTracking }, select: { id: true } });
    } catch (error) {
      if (error && typeof error === "object" && "code" in error && error.code === "P2025") return null;
      throw error;
    }
    return this.get(profileId);
  }
}

export const fibrePreferenceRepository = new FibrePreferenceRepository();
