import { describe, expect, it } from "vitest";
import {
  buildInBodyCalibratedTrend,
  buildWeightBodyFatChartRows,
  latestCalibratedSeriesValue,
  normalizeInBodyTrendAnchors,
} from "@/modules/body-composition/inbody-calibrated-trend";

describe("InBody model anchoring", () => {
  it("anchors each segment at its InBody value and moves by the observed change only", () => {
    const trend = buildInBodyCalibratedTrend({
      anchors: [{ measuredOn: "2026-06-01", bodyFatPercent: 20 }],
      observations: [
        { date: "2026-06-01", scaleBodyFatPercent: 18 },
        { date: "2026-06-02", scaleBodyFatPercent: 17.5 },
        { date: "2026-06-03", scaleBodyFatPercent: 19 },
      ],
    });
    expect(trend.anchors[0]).toEqual({
      index: 0,
      anchorDate: "2026-06-01",
      anchorBodyFatPercent: 20,
      endDateExclusive: null,
      baselineDate: "2026-06-01",
      baselineObservedBodyFatPercent: 18,
    });
    expect(trend.calibratedByDate.get("2026-06-01")).toEqual({ segmentIndex: 0, value: 20 });
    expect(trend.calibratedByDate.get("2026-06-02")?.value).toBeCloseTo(19.5, 10);
    expect(trend.calibratedByDate.get("2026-06-03")?.value).toBeCloseTo(21, 10);
  });

  it("smoothly reconciles drift between consecutive InBody anchors into one continuous line", () => {
    const trend = buildInBodyCalibratedTrend({
      anchors: [
        { measuredOn: "2026-06-01", bodyFatPercent: 20 },
        { measuredOn: "2026-07-01", bodyFatPercent: 25 },
      ],
      observations: [
        { date: "2026-06-01", scaleBodyFatPercent: 18 },
        { date: "2026-06-16", scaleBodyFatPercent: 17 },
        { date: "2026-06-30", scaleBodyFatPercent: 16 },
        { date: "2026-07-01", scaleBodyFatPercent: 30 },
        { date: "2026-07-02", scaleBodyFatPercent: 31 },
      ],
    });
    expect(trend.anchors[0]).toMatchObject({ endDateExclusive: "2026-07-01", baselineDate: "2026-06-01" });
    expect(trend.anchors[1]).toMatchObject({ baselineDate: "2026-07-01", baselineObservedBodyFatPercent: 30 });
    // Exact anchor values at both ends and shared continuous segmentIndex 0
    expect(trend.calibratedByDate.get("2026-06-01")).toEqual({ segmentIndex: 0, value: 20 });
    // Raw end on June 30 is 18%, target on July 1 is 25% -> residual +7% distributed linearly over 30 days
    expect(trend.calibratedByDate.get("2026-06-16")?.segmentIndex).toBe(0);
    expect(trend.calibratedByDate.get("2026-06-16")?.value).toBeCloseTo(19 + (15 / 30) * 7, 10);
    expect(trend.calibratedByDate.get("2026-06-30")?.segmentIndex).toBe(0);
    expect(trend.calibratedByDate.get("2026-06-30")?.value).toBeCloseTo(18 + (29 / 30) * 7, 10);
    expect(trend.calibratedByDate.get("2026-07-01")).toEqual({ segmentIndex: 0, value: 25 });
    expect(trend.calibratedByDate.get("2026-07-02")).toEqual({ segmentIndex: 0, value: 26 });
  });

  it("connects the prior modeled day directly to a newly recorded InBody even before that date is modeled", () => {
    const trend = buildInBodyCalibratedTrend({
      anchors: [
        { measuredOn: "2026-11-26", bodyFatPercent: 18.0 },
        { measuredOn: "2026-12-22", bodyFatPercent: 16.9 },
      ],
      observations: [
        { date: "2026-11-26", scaleBodyFatPercent: 18.0 },
        { date: "2026-12-09", scaleBodyFatPercent: 17.4 },
        { date: "2026-12-21", scaleBodyFatPercent: 16.87 },
      ],
    });
    expect(trend.calibratedByDate.get("2026-11-26")).toEqual({ segmentIndex: 0, value: 18.0 });
    expect(trend.calibratedByDate.get("2026-12-21")?.segmentIndex).toBe(0);
    expect(trend.calibratedByDate.get("2026-12-21")?.value).toBeCloseTo(16.87 + (25 / 26) * 0.03, 6);
    expect(trend.calibratedByDate.get("2026-12-22")).toEqual({ segmentIndex: 0, value: 16.9 });
  });

  it("invents no values when no observation is close to the InBody date", () => {
    const trend = buildInBodyCalibratedTrend({
      anchors: [{ measuredOn: "2026-06-01", bodyFatPercent: 20 }],
      observations: [
        { date: "2026-06-10", scaleBodyFatPercent: 15 },
        { date: "2026-06-11", scaleBodyFatPercent: 14 },
      ],
    });
    expect(trend.anchors[0]).toMatchObject({ baselineDate: null, baselineObservedBodyFatPercent: null });
    expect(trend.calibratedByDate.size).toBe(0);
  });

  it("uses the nearest observation within three days when the InBody date itself has none", () => {
    const trend = buildInBodyCalibratedTrend({
      anchors: [{ measuredOn: "2026-06-05", bodyFatPercent: 20 }],
      observations: [
        { date: "2026-06-03", scaleBodyFatPercent: 17 },
        { date: "2026-06-07", scaleBodyFatPercent: 16 },
        { date: "2026-06-08", scaleBodyFatPercent: 15 },
      ],
    });
    expect(trend.anchors[0].baselineDate).toBe("2026-06-03");
    expect(trend.calibratedByDate.get("2026-06-07")?.value).toBeCloseTo(19, 10);
    expect(trend.calibratedByDate.get("2026-06-08")?.value).toBeCloseTo(18, 10);
  });

  it("does not calibrate from a baseline that lies in the next segment", () => {
    const trend = buildInBodyCalibratedTrend({
      anchors: [
        { measuredOn: "2026-06-01", bodyFatPercent: 20 },
        { measuredOn: "2026-06-04", bodyFatPercent: 22 },
      ],
      observations: [{ date: "2026-06-04", scaleBodyFatPercent: 12 }],
    });
    expect(trend.anchors[0].baselineDate).toBeNull();
    expect(trend.anchors[1].baselineDate).toBe("2026-06-04");
  });

  it("keeps the later report for a duplicated measured date and drops anchors without a number", () => {
    expect(normalizeInBodyTrendAnchors([
      { measuredOn: "2026-06-01", bodyFatPercent: 20 },
      { measuredOn: "2026-06-01", bodyFatPercent: 21 },
      { measuredOn: "2026-05-01", bodyFatPercent: Number.NaN },
    ])).toEqual([{ measuredOn: "2026-06-01", bodyFatPercent: 21 }]);
  });

  it("produces nothing when there are no InBody references", () => {
    const trend = buildInBodyCalibratedTrend({
      anchors: [],
      observations: [{ date: "2026-06-01", scaleBodyFatPercent: 18 }],
    });
    expect(trend.anchors).toEqual([]);
    expect(trend.calibratedByDate.size).toBe(0);
  });
});

describe("weight and body-fat chart rows", () => {
  const days = [
    { date: "2026-06-01", weightKg: 80, scaleBodyFatPercent: 18 },
    { date: "2026-06-02", weightKg: 79.5, scaleBodyFatPercent: 17.5 },
    { date: "2026-07-01", weightKg: 78, scaleBodyFatPercent: 30 },
  ];
  const modelDays = [
    { date: "2026-06-01", modelBodyFatPercent: 19 },
    { date: "2026-06-02", modelBodyFatPercent: 18.5 },
    { date: "2026-07-01", modelBodyFatPercent: 24 },
  ];

  it("keeps the raw scale body fat unchanged and starts one model line per InBody segment", () => {
    const model = buildWeightBodyFatChartRows({
      days,
      modelDays,
      anchors: [
        { measuredOn: "2026-06-01", bodyFatPercent: 20 },
        { measuredOn: "2026-07-01", bodyFatPercent: 25 },
      ],
      from: "2026-06-01",
      to: "2026-07-01",
    });
    expect(model.hasInBody).toBe(true);
    expect(model.modelSegmentIndexes).toEqual([0, 1]);
    expect(model.rows).toEqual([
      { date: "2026-06-01", weightKg: 80, scaleBodyFatPercent: 18, inbodyBodyFatPercent: 20, modelBodyFat0: 20 },
      { date: "2026-06-02", weightKg: 79.5, scaleBodyFatPercent: 17.5, inbodyBodyFatPercent: null, modelBodyFat0: 19.5 },
      { date: "2026-07-01", weightKg: 78, scaleBodyFatPercent: 30, inbodyBodyFatPercent: 25, modelBodyFat1: 25 },
    ]);
  });

  it("joins consecutive InBody anchors into one continuous model line when modeled days reach the second report", () => {
    const model = buildWeightBodyFatChartRows({
      days: [
        { date: "2026-11-26", weightKg: 87.3, scaleBodyFatPercent: 26.2 },
        { date: "2026-12-21", weightKg: 84.7, scaleBodyFatPercent: 25.4 },
        { date: "2026-12-22", weightKg: 84.85, scaleBodyFatPercent: 25.5 },
      ],
      modelDays: [
        { date: "2026-11-26", modelBodyFatPercent: 18.0 },
        { date: "2026-12-21", modelBodyFatPercent: 16.87 },
      ],
      anchors: [
        { measuredOn: "2026-11-26", bodyFatPercent: 18.0 },
        { measuredOn: "2026-12-22", bodyFatPercent: 16.9 },
      ],
      from: "2026-11-24",
      to: "2026-12-22",
    });
    expect(model.modelSegmentIndexes).toEqual([0]);
    expect(model.rows).toEqual([
      { date: "2026-11-26", weightKg: 87.3, scaleBodyFatPercent: 26.2, inbodyBodyFatPercent: 18, modelBodyFat0: 18 },
      { date: "2026-12-21", weightKg: 84.7, scaleBodyFatPercent: 25.4, inbodyBodyFatPercent: null, modelBodyFat0: 16.9 },
      { date: "2026-12-22", weightKg: 84.85, scaleBodyFatPercent: 25.5, inbodyBodyFatPercent: 16.9, modelBodyFat0: 16.9 },
    ]);
  });

  it("shows only weight and raw scale body fat before the first InBody", () => {
    const model = buildWeightBodyFatChartRows({
      days,
      modelDays,
      anchors: [],
      from: "2026-06-01",
      to: "2026-07-01",
    });
    expect(model.hasInBody).toBe(false);
    expect(model.modelSegmentIndexes).toEqual([]);
    expect(model.rows.every((row) => !Object.keys(row).some((key) => key.startsWith("modelBodyFat")))).toBe(true);
    expect(model.rows[0]).toEqual({ date: "2026-06-01", weightKg: 80, scaleBodyFatPercent: 18, inbodyBodyFatPercent: null });
  });

  it("leaves a model line out when no model value sits near the InBody date", () => {
    const model = buildWeightBodyFatChartRows({
      days,
      modelDays: [{ date: "2026-06-20", modelBodyFatPercent: 19 }],
      anchors: [{ measuredOn: "2026-06-01", bodyFatPercent: 20 }],
      from: "2026-06-01",
      to: "2026-07-01",
    });
    expect(model.modelSegmentIndexes).toEqual([]);
    expect(model.rows.find((row) => row.date === "2026-06-01")?.inbodyBodyFatPercent).toBe(20);
  });

  it("marks only InBody reports inside the selected range", () => {
    const model = buildWeightBodyFatChartRows({
      days: [{ date: "2026-06-10", weightKg: 80, scaleBodyFatPercent: 18 }],
      modelDays: [],
      anchors: [
        { measuredOn: "2026-05-01", bodyFatPercent: 19 },
        { measuredOn: "2026-06-10", bodyFatPercent: 21 },
      ],
      from: "2026-06-01",
      to: "2026-06-30",
    });
    expect(model.rows.filter((row) => row.inbodyBodyFatPercent !== null).map((row) => row.date)).toEqual(["2026-06-10"]);
  });

  it("picks the latest available calibrated date on or before asOfDate", () => {
    const map = new Map<string, number>([
      ["2026-12-19", 24.8],
      ["2026-12-21", 24.4],
      ["2026-12-20", 24.6],
      ["2026-12-23", 24.1],
    ]);
    expect(latestCalibratedSeriesValue(map, "2026-12-22")).toEqual({
      date: "2026-12-21",
      value: 24.4,
    });
    expect(latestCalibratedSeriesValue(new Map([["2026-12-23", 24.1]]), "2026-12-22")).toBeNull();
  });
});
