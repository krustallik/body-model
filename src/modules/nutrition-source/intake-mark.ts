/** The person's own rough note for a day without any food record: how much they ate that day. */
export const INTAKE_MARK_LEVELS = ["less", "usual", "more", "much-more"] as const;

export type IntakeMarkLevel = (typeof INTAKE_MARK_LEVELS)[number];

export type IntakeMark = { date: string; level: IntakeMarkLevel };

/** intake-mark-v1: the share of the person's usual day added to an unrecorded day. */
export const INTAKE_MARK_SHARE_V1: Record<IntakeMarkLevel, number> = {
  less: -0.3,
  usual: 0,
  more: 0.35,
  "much-more": 0.8,
};

export function isIntakeMarkLevel(value: unknown): value is IntakeMarkLevel {
  return (INTAKE_MARK_LEVELS as readonly unknown[]).includes(value);
}
