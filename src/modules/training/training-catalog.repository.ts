import { Prisma, type PrismaClient } from "@prisma/client";
import { requireProfileId } from "@/modules/profile/profile-scope";
import { CANONICAL_EXERCISE_IDENTITIES } from "./canonical-exercise-identity";
import type { ExerciseCatalogDto } from "./training.types";
import { catalogSelect, toCatalogDto } from "./session-records";

/** The exercises of a profile and how their load is counted. */
export class TrainingCatalogRepository {
  constructor(private readonly db: PrismaClient) {}

  async listCatalog(options: {
    profileId: number;
    activeOnly?: boolean;
  }): Promise<ExerciseCatalogDto[]> {
    const profileId = requireProfileId(options.profileId);
    await this.ensureProfileCanonicalExercises(profileId);
    const activeOnly = options.activeOnly ?? true;
    const rows = await this.db.exerciseCatalog.findMany({
      where: {
        profileId,
        ...(activeOnly ? { isActive: true } : {}),
      },
      select: catalogSelect,
      orderBy: [{ name: "asc" }, { id: "asc" }],
    });
    return rows.map(toCatalogDto);
  }

  /**
   * Fill missing canonical rows on a profile's catalog read without a schema
   * migration. Existing rows and custom exercises are preserved; conflicts
   * between canonical names and stable keys fail closed.
   */
  private async ensureProfileCanonicalExercises(profileId: number): Promise<void> {
    const identities = CANONICAL_EXERCISE_IDENTITIES;
    const where = {
      profileId,
      OR: [
        { stableKey: { in: identities.map(({ stableKey }) => stableKey) } },
        { name: { in: identities.map(({ displayName }) => displayName) } },
      ],
    };
    const existing = await this.db.exerciseCatalog.findMany({
      where,
      select: { id: true, name: true, stableKey: true, isActive: true },
    });
    const additions: Array<{
      profileId: number;
      name: string;
      stableKey: string;
      isActive: true;
    }> = [];

    for (const identity of identities) {
      const byKey = existing.filter((row) => row.stableKey === identity.stableKey);
      const byName = existing.filter((row) => row.name === identity.displayName);
      if (byKey.length > 1 || byName.length > 1) {
        throw new Error(`ExerciseCatalog duplicate identity for ${identity.stableKey}`);
      }
      const keyed = byKey[0];
      const named = byName[0];
      if (keyed) {
        if (named && keyed.id !== named.id) {
          throw new Error(`ExerciseCatalog conflict for ${identity.stableKey}`);
        }
        continue;
      }
      if (named) {
        if (named.stableKey != null && named.stableKey !== identity.stableKey) {
          throw new Error(`ExerciseCatalog conflict for ${identity.stableKey}`);
        }
        continue;
      }
      additions.push({
        profileId,
        name: identity.displayName,
        stableKey: identity.stableKey,
        isActive: true,
      });
    }

    if (additions.length === 0) return;
    await this.db.exerciseCatalog.createMany({ data: additions, skipDuplicates: true });

    const persisted = await this.db.exerciseCatalog.findMany({
      where,
      select: { id: true, name: true, stableKey: true, isActive: true },
    });
    for (const identity of additions) {
      const keyed = persisted.filter((row) => row.stableKey === identity.stableKey);
      const named = persisted.filter((row) => row.name === identity.name);
      if (keyed.length !== 1 || named.length !== 1 || keyed[0]!.id !== named[0]!.id
        || !keyed[0]!.isActive || keyed[0]!.name !== identity.name) {
        throw new Error(`ExerciseCatalog conflict while adding ${identity.stableKey}`);
      }
    }
  }

  /**
   * Bootstrap/upsert the supported exercises with explicit portable keys.
   * Never silently overwrites a conflicting non-null stableKey. Display-name
   * renames of already-keyed rows are left untouched.
   */
  async ensureCanonicalExerciseCatalog(
    profileId: number,
  ): Promise<ExerciseCatalogDto[]> {
    profileId = requireProfileId(profileId);
    for (const identity of CANONICAL_EXERCISE_IDENTITIES) {
      const byKey = await this.db.exerciseCatalog.findFirst({
        where: { profileId, stableKey: identity.stableKey },
        select: catalogSelect,
      });
      if (byKey) {
        continue;
      }

      const byName = await this.db.exerciseCatalog.findFirst({
        where: { profileId, name: identity.displayName },
        select: catalogSelect,
      });
      if (byName) {
        if (byName.stableKey != null && byName.stableKey !== identity.stableKey) {
          throw new Error(
            `ExerciseCatalog stableKey conflict for canonical exercise ${identity.stableKey}`,
          );
        }
        if (byName.stableKey == null) {
          await this.db.exerciseCatalog.update({
            where: { id: byName.id },
            data: { stableKey: identity.stableKey },
          });
        }
        continue;
      }

      await this.db.exerciseCatalog.create({
        data: {
          profileId,
          name: identity.displayName,
          stableKey: identity.stableKey,
          isActive: true,
        },
      });
    }

    return this.listCatalog({ profileId, activeOnly: false });
  }

  async findCatalogByIds(ids: number[], profileId: number) {
    profileId = requireProfileId(profileId);
    return this.db.exerciseCatalog.findMany({
      where: { profileId, id: { in: ids } },
      select: {
        id: true, name: true, stableKey: true, isActive: true, muscleMapping: true,
        currentLoadAccountingConfig: { select: { configVersion: true, configuration: true } },
      },
    });
  }

  async setCatalogLoadAccountingConfig(input: {
    catalogId: number;
    profileId: number;
    config: Prisma.InputJsonValue | null;
    configVersion?: string;
  }): Promise<boolean> {
    const profileId = requireProfileId(input.profileId);
    return this.db.$transaction(async (tx) => {
      const catalog = await tx.exerciseCatalog.findFirst({
        where: { id: input.catalogId, profileId },
        select: { id: true },
      });
      if (!catalog) return false;
      if (input.config === null || input.configVersion === undefined) {
        await tx.exerciseCatalog.update({
          where: { profileId_id: { profileId, id: catalog.id } },
          data: { currentLoadAccountingConfigId: null },
        });
        return true;
      }
      const version = await tx.exerciseLoadConfiguration.create({
        data: {
          profileId,
          exerciseCatalogId: catalog.id,
          configVersion: input.configVersion,
          configuration: input.config,
        },
        select: { id: true },
      });
      await tx.exerciseCatalog.update({
        where: { profileId_id: { profileId, id: catalog.id } },
        data: { currentLoadAccountingConfigId: version.id },
      });
      return true;
    });
  }
}
