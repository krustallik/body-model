export type WorkIntervalDto = {
  id: number;
  date: string;
  startTime: string;
  endTime: string;
  startAt: string;
  endAt: string;
  timezone: string;
  category: string;
  breakMinutes: number | null;
  breakSource: "user-entered" | "legacy-unreported";
  createdAt: string;
  updatedAt: string;
};
