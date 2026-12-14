import { todayInCalendarTimeZone } from "@/modules/days/calendar-range";
import { fibreReferenceV1, type FibreReference } from "./fibre-reference";
import { fibrePreferenceRepository, type FibrePreferenceRow } from "./fibre-preference.repository";

export type FibrePreferenceDto = {
  fibreTracking: boolean;
  /** Computed from the profile's sex and date of birth; null when it cannot be stated. Never entered by hand. */
  reference: FibreReference | null;
};

export function toFibrePreferenceDto(row: FibrePreferenceRow, today: string): FibrePreferenceDto {
  return { fibreTracking: row.fibreTracking, reference: fibreReferenceV1({ sex: row.sex, dateOfBirth: row.dateOfBirth, today }) };
}

export class FibrePreferenceService {
  constructor(private readonly repository = fibrePreferenceRepository, private readonly today = todayInCalendarTimeZone) {}

  async get(profileId: number): Promise<FibrePreferenceDto | null> {
    const row = await this.repository.get(profileId);
    return row ? toFibrePreferenceDto(row, this.today()) : null;
  }

  async setTracking(profileId: number, fibreTracking: boolean): Promise<FibrePreferenceDto | null> {
    const row = await this.repository.setTracking(profileId, fibreTracking);
    return row ? toFibrePreferenceDto(row, this.today()) : null;
  }
}

export const fibrePreferenceService = new FibrePreferenceService();
