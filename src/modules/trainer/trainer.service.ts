import { resolveFeatureAvailability } from "@/modules/profile/feature-availability";
import { resolveHealthSyncPreferences } from "@/modules/profile/profile.preferences";
import {
  TRAINER_INVITE_DAYS, TRAINER_MAX_OPEN_INVITES, type CreatedTrainerInviteDto, type MyTrainerDto, type TrainerInviteDto,
} from "./trainer.contract";
import { newTrainerCode, normalizeTrainerCode, trainerCodeHash } from "./trainer-code";
import { trainerRepository, type ConnectResult, type TrainerInviteRow, type TrainerLinkRow, type TrainerRepository } from "./trainer.repository";

/** A trainee whose data this trainer may read, as resolved from an active connection. */
export type AccessibleTrainee = {
  linkId: string;
  profileId: number;
  name: string;
  connectedAt: string;
  trainingEnabled: boolean;
  nutritionEnabled: boolean;
};

const toInvite = (row: TrainerInviteRow): TrainerInviteDto => ({
  id: row.id, createdAt: row.createdAt.toISOString(), expiresAt: row.expiresAt.toISOString(),
});

function toTrainee(row: TrainerLinkRow): AccessibleTrainee {
  const available = resolveFeatureAvailability(resolveHealthSyncPreferences(row.healthSyncPreferences));
  return {
    linkId: row.id,
    profileId: row.traineeProfileId,
    name: row.traineeName,
    connectedAt: row.connectedAt.toISOString(),
    trainingEnabled: available.training,
    nutritionEnabled: available.nutrition,
  };
}

/** Trainer mode, invitations and connections. Every read of a trainee starts at `trainee()` or `trainees()`. */
export class TrainerService {
  constructor(
    private readonly repository: TrainerRepository = trainerRepository,
    private readonly now: () => Date = () => new Date(),
  ) {}

  isTrainer(profileId: number): Promise<boolean> {
    return this.repository.isTrainer(profileId);
  }

  setTrainerMode(profileId: number, trainerMode: boolean): Promise<boolean> {
    return this.repository.setTrainerMode(profileId, trainerMode);
  }

  async listInvites(trainerProfileId: number): Promise<TrainerInviteDto[]> {
    return (await this.repository.listOpenInvites(trainerProfileId, this.now())).map(toInvite);
  }

  async createInvite(trainerProfileId: number): Promise<CreatedTrainerInviteDto | "not_a_trainer" | "too_many_invites"> {
    if (!await this.repository.isTrainer(trainerProfileId)) return "not_a_trainer";
    const now = this.now();
    if ((await this.repository.listOpenInvites(trainerProfileId, now)).length >= TRAINER_MAX_OPEN_INVITES) return "too_many_invites";
    const code = newTrainerCode();
    const invite = await this.repository.createInvite({
      trainerProfileId,
      codeHash: trainerCodeHash(normalizeTrainerCode(code)!),
      expiresAt: new Date(now.getTime() + TRAINER_INVITE_DAYS * 86_400_000),
    });
    return { ...toInvite(invite), code };
  }

  cancelInvite(trainerProfileId: number, id: string): Promise<boolean> {
    return this.repository.cancelInvite(trainerProfileId, id, this.now());
  }

  /** Who the code belongs to, for the trainee to check before agreeing. Changes nothing. */
  async previewCode(traineeProfileId: number, input: string): Promise<{ trainerName: string } | "invalid_code" | "own_code"> {
    const code = normalizeTrainerCode(input);
    const invite = code ? await this.repository.findOpenInvite(trainerCodeHash(code), this.now()) : null;
    if (!invite) return "invalid_code";
    return invite.trainerProfileId === traineeProfileId ? "own_code" : { trainerName: invite.trainerName };
  }

  async connect(traineeProfileId: number, input: { code: string; consentVersion: string }): Promise<ConnectResult> {
    const code = normalizeTrainerCode(input.code);
    if (!code) return "invalid_code";
    return this.repository.connect({
      codeHash: trainerCodeHash(code), traineeProfileId, consentVersion: input.consentVersion, now: this.now(),
    });
  }

  async myTrainer(traineeProfileId: number): Promise<MyTrainerDto | null> {
    const link = await this.repository.trainerOf(traineeProfileId);
    return link ? { trainerName: link.trainerName, connectedAt: link.connectedAt.toISOString() } : null;
  }

  leaveTrainer(traineeProfileId: number): Promise<boolean> {
    return this.repository.endAsTrainee(traineeProfileId);
  }

  removeTrainee(trainerProfileId: number, linkId: string): Promise<boolean> {
    return this.repository.endAsTrainer(trainerProfileId, linkId);
  }

  async trainees(trainerProfileId: number): Promise<AccessibleTrainee[]> {
    return (await this.repository.listLinks(trainerProfileId)).map(toTrainee);
  }

  /** The only way from a request to a trainee's profile id. Null for a stranger, an ended connection, or trainer mode off. */
  async trainee(trainerProfileId: number, linkId: string): Promise<AccessibleTrainee | null> {
    const link = await this.repository.findLink(trainerProfileId, linkId);
    return link ? toTrainee(link) : null;
  }
}

export const trainerService = new TrainerService();
