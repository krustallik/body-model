import { parseBodyMapUrlStateV1 } from "@/modules/training/body-map-url-state-v1";

export type GlbCacheEvidence = {
  transferSize: number | null;
  encodedBodySize: number | null;
  decodedBodySize: number | null;
  deliveryType?: string | null;
};

export type BodyMapQaRun = {
  runId: string;
  mode: "first-load" | "repeat-load" | "unspecified";
  startedAt: string;
  finishedAt?: string;
  captureComplete: boolean;
  cacheCondition: "unverified";
  environment: Record<string, unknown>;
  viewport: Record<string, unknown>;
  glbResources: Array<GlbCacheEvidence & Record<string, unknown>>;
  scene: Record<string, unknown>;
  frameMetrics: Record<string, unknown>;
  browserAnimationFrameCadence: Record<string, unknown>;
  interactions: Array<Record<string, unknown>>;
  pageErrors: Array<Record<string, unknown>>;
  memory: {
    javascriptHeapBytes: number | null;
    gpuMemoryBytes: null;
    note: string;
  };
};

export type BodyMapQaReport = {
  schemaVersion: 2;
  reportType: "bodycast-b2-iphone-safari-runtime-qa";
  exportedAt: string;
  candidateSha: string;
  targetDeviceLabel: string;
  runs: BodyMapQaRun[];
  cacheComparison: {
    sameVersionedAssetPaths: boolean | null;
    matchingResourcePaths: string[];
    firstLoadEvidence: string[];
    repeatLoadEvidence: string[];
  };
  limitations: string[];
};

export function classifyGlbCacheEvidence(evidence: GlbCacheEvidence): "network-transfer-observed" | "cache-reuse-likely" | "cache-reported" | "unavailable" {
  if (evidence.deliveryType?.toLowerCase() === "cache") return "cache-reported";
  if (evidence.transferSize === 0 && (evidence.encodedBodySize ?? evidence.decodedBodySize ?? 0) > 0) {
    return "cache-reuse-likely";
  }
  if (typeof evidence.transferSize === "number" && evidence.transferSize > 0) {
    return "network-transfer-observed";
  }
  return "unavailable";
}

export function summarizeFrameIntervals(intervals: readonly number[]) {
  const sorted = intervals.filter((value) => Number.isFinite(value) && value > 0).sort((a, b) => a - b);
  if (sorted.length === 0) return { sampleCount: 0, meanMs: null, p50Ms: null, p95Ms: null, maxMs: null };
  const meanMs = sorted.reduce((sum, value) => sum + value, 0) / sorted.length;
  return {
    sampleCount: sorted.length,
    meanMs: Number(meanMs.toFixed(2)),
    p50Ms: Number(sorted[Math.floor((sorted.length - 1) * 0.5)].toFixed(2)),
    p95Ms: Number(sorted[Math.ceil(sorted.length * 0.95) - 1].toFixed(2)),
    maxMs: Number(sorted[sorted.length - 1].toFixed(2)),
  };
}

export function summarizeBodyMapUrl(href: string) {
  const url = new URL(href, "http://localhost");
  const state = parseBodyMapUrlStateV1(url);
  return { pathname: url.pathname, ...state };
}

export function sanitizeResourcePath(href: string) {
  const url = new URL(href, "http://localhost");
  const versions = url.searchParams.getAll("v");
  const version = versions.length === 1 && /^[a-f0-9]{64}$/.test(versions[0] ?? "") ? `?v=${versions[0]}` : "";
  return `${url.pathname}${version}`;
}

export function buildBodyMapQaReport(input: {
  exportedAt: string;
  candidateSha: string;
  targetDeviceLabel: string;
  runs: readonly BodyMapQaRun[];
}): BodyMapQaReport {
  const first = input.runs.find((run) => run.mode === "first-load");
  const repeat = input.runs.find((run) => run.mode === "repeat-load");
  const paths = (run: BodyMapQaRun | undefined) => new Set((run?.glbResources ?? []).map((item) => String(item.resourcePath ?? "")).filter(Boolean));
  const firstPaths = paths(first);
  const repeatPaths = paths(repeat);
  const matchingResourcePaths = [...firstPaths].filter((path) => repeatPaths.has(path)).sort();
  const sameVersionedAssetPaths = first && repeat
    ? firstPaths.size > 0 && firstPaths.size === repeatPaths.size && matchingResourcePaths.length === firstPaths.size
    : null;
  return {
    schemaVersion: 2,
    reportType: "bodycast-b2-iphone-safari-runtime-qa",
    exportedAt: input.exportedAt,
    candidateSha: input.candidateSha.trim() || "not-provided",
    targetDeviceLabel: input.targetDeviceLabel.trim() || "not-provided",
    runs: [...input.runs],
    cacheComparison: {
      sameVersionedAssetPaths,
      matchingResourcePaths,
      firstLoadEvidence: (first?.glbResources ?? []).map((item) => String(item.cacheEvidence ?? "unavailable")),
      repeatLoadEvidence: (repeat?.glbResources ?? []).map((item) => String(item.cacheEvidence ?? "unavailable")),
    },
    limitations: [
      "The web page cannot directly measure GPU memory in bytes. Renderer geometry/texture counts are object counts, not memory estimates.",
      "GLB cache classification uses Resource Timing fields when Safari exposes them; cache reuse marked likely is not proof of a CDN cache hit.",
      "Scene-ready observation includes parse and rendering work and is not a pure GLB parser duration.",
      "Browser animation-frame cadence is separate from renderer frame timing; the runtime p95 comes from the existing BodyMap renderer counters.",
      "Candidate SHA and target device identity are self-reported/build-labeled context, not cryptographic proof of the running build or physical device.",
      "First-load and repeat-load name the automatic sequence only. A cache miss is never inferred from sequence position; cache condition stays unverified unless browser timing reports evidence, and a network transfer can include cache revalidation.",
      "The comparison only confirms that the same versioned GLB paths appeared in both runs. It does not prove a CDN cache hit or a cold cache.",
    ],
  };
}
