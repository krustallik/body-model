import { Prisma, type PrismaClient } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";

export type TrainerInviteRow = { id: string; createdAt: Date; expiresAt: Date };
export type OpenInviteRow = { id: string; trainerProfileId: number; trainerName: string };
export type TrainerLinkRow = {
  id: string;
  traineeProfileId: number;
  traineeName: string;
  connectedAt: Date;
  /** The trainee's stored module switches; the service resolves them. */
  healthSyncPreferences: unknown;
};
export type ConnectResult = "connected" | "invalid_code" | "own_code" | "already_connected";

const linkSelect = {
  id: true,
  traineeProfileId: true,
  connectedAt: true,
  trainee: { select: { healthSyncPreferences: true, user: { select: { name: true } } } },
} satisfies Prisma.TrainerLinkSelect;

function toLink(row: Prisma.TrainerLinkGetPayload<{ select: typeof linkSelect }>): TrainerLinkRow {
  return {
    id: row.id,
    traineeProfileId: row.traineeProfileId,
    traineeName: row.trainee.user?.name ?? "",
    connectedAt: row.connectedAt,
    healthSyncPreferences: row.trainee.healthSyncPreferences,
  };
}

/** An invitation works while it is unused, not cancelled, not expired, and its author is still a trainer. */
function openInvite(now: Date) {
  return { usedAt: null, cancelledAt: null, expiresAt: { gt: now }, trainer: { trainerMode: true } } satisfies Prisma.TrainerInviteWhereInput;
}

const hasCode = (error: unknown, code: string) => error instanceof Prisma.PrismaClientKnownRequestError && error.code === code;

export class TrainerRepository {
  constructor(private readonly client: PrismaClient = prisma) {}

  async isTrainer(profileId: number): Promise<boolean> {
    const row = await this.client.profile.findUnique({ where: { id: profileId }, select: { trainerMode: true } });
    return row?.trainerMode === true;
  }

  /** Switching off closes the trainer area; invitations and connections stay stored. */
  async setTrainerMode(profileId: number, trainerMode: boolean): Promise<boolean> {
    const result = await this.client.profile.updateMany({ where: { id: profileId }, data: { trainerMode } });
    return result.count === 1;
  }

  createInvite(input: { trainerProfileId: number; codeHash: string; expiresAt: Date }): Promise<TrainerInviteRow> {
    return this.client.trainerInvite.create({ data: input, select: { id: true, createdAt: true, expiresAt: true } });
  }

  listOpenInvites(trainerProfileId: number, now: Date): Promise<TrainerInviteRow[]> {
    return this.client.trainerInvite.findMany({
      where: { trainerProfileId, ...openInvite(now) },
      orderBy: [{ createdAt: "desc" }, { id: "asc" }],
      select: { id: true, createdAt: true, expiresAt: true },
    });
  }

  async cancelInvite(trainerProfileId: number, id: string, now: Date): Promise<boolean> {
    const result = await this.client.trainerInvite.updateMany({
      where: { id, trainerProfileId, usedAt: null, cancelledAt: null },
      data: { cancelledAt: now },
    });
    return result.count === 1;
  }

  async findOpenInvite(codeHash: string, now: Date): Promise<OpenInviteRow | null> {
    const row = await this.client.trainerInvite.findFirst({
      where: { codeHash, ...openInvite(now) },
      select: { id: true, trainerProfileId: true, trainer: { select: { user: { select: { name: true } } } } },
    });
    return row ? { id: row.id, trainerProfileId: row.trainerProfileId, trainerName: row.trainer.user?.name ?? "" } : null;
  }

  /**
   * Uses the code and stores the connection in one transaction. The conditional update lets one of two simultaneous
   * uses win; the unique trainee keeps one trainer per trainee, and a refused connection leaves the code unused.
   */
  async connect(input: { codeHash: string; traineeProfileId: number; consentVersion: string; now: Date }): Promise<ConnectResult> {
    try {
      return await this.client.$transaction(async (tx) => {
        const invite = await tx.trainerInvite.findFirst({
          where: { codeHash: input.codeHash, ...openInvite(input.now) },
          select: { id: true, trainerProfileId: true },
        });
        if (!invite) return "invalid_code";
        if (invite.trainerProfileId === input.traineeProfileId) return "own_code";
        const claimed = await tx.trainerInvite.updateMany({
          where: { id: invite.id, usedAt: null, cancelledAt: null },
          data: { usedAt: input.now },
        });
        if (claimed.count !== 1) return "invalid_code";
        await tx.trainerLink.create({
          data: {
            trainerProfileId: invite.trainerProfileId,
            traineeProfileId: input.traineeProfileId,
            consentVersion: input.consentVersion,
            connectedAt: input.now,
          },
        });
        return "connected";
      });
    } catch (error) {
      if (hasCode(error, "P2002")) return "already_connected";
      throw error;
    }
  }

  async trainerOf(traineeProfileId: number): Promise<{ trainerName: string; connectedAt: Date } | null> {
    const row = await this.client.trainerLink.findUnique({
      where: { traineeProfileId },
      select: { connectedAt: true, trainer: { select: { user: { select: { name: true } } } } },
    });
    return row ? { trainerName: row.trainer.user?.name ?? "", connectedAt: row.connectedAt } : null;
  }

  async endAsTrainee(traineeProfileId: number): Promise<boolean> {
    return (await this.client.trainerLink.deleteMany({ where: { traineeProfileId } })).count > 0;
  }

  async endAsTrainer(trainerProfileId: number, linkId: string): Promise<boolean> {
    return (await this.client.trainerLink.deleteMany({ where: { id: linkId, trainerProfileId } })).count === 1;
  }

  async listLinks(trainerProfileId: number): Promise<TrainerLinkRow[]> {
    const rows = await this.client.trainerLink.findMany({
      where: { trainerProfileId, trainer: { trainerMode: true } },
      orderBy: [{ connectedAt: "asc" }, { id: "asc" }],
      select: linkSelect,
    });
    return rows.map(toLink);
  }

  /** The connection, only when it belongs to this trainer and the trainer mode is on. */
  async findLink(trainerProfileId: number, linkId: string): Promise<TrainerLinkRow | null> {
    const row = await this.client.trainerLink.findFirst({
      where: { id: linkId, trainerProfileId, trainer: { trainerMode: true } },
      select: linkSelect,
    });
    return row ? toLink(row) : null;
  }
}

export const trainerRepository = new TrainerRepository();
