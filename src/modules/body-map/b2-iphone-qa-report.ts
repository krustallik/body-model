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
  cacheCondition: "cache-reported" | "cache-reuse-likely" | "network-transfer-observed" | "unavailable";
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
  schemaVersion: 5;
  reportType: "bodycast-b2-iphone-safari-runtime-qa";
  exportedAt: string;
  targetDeviceLabel: string;
  loadedBuildIdentity: "unverified";
  runs: BodyMapQaRun[];
  cacheComparison: {
    sameVersionedAssetPaths: boolean | null;
    matchingResourcePaths: string[];
    firstLoadEvidence: string[];
    repeatLoadEvidence: string[];
    browserCachePolicy: "fresh-qa-key-reused-for-pair";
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
  const cacheKeys = url.searchParams.getAll("qaRun");
  const version = versions.length === 1 && /^[a-f0-9]{64}$/.test(versions[0] ?? "")
    ? `?v=${versions[0]}${cacheKeys.length === 1 && /^[a-f0-9]{32}$/.test(cacheKeys[0] ?? "") ? `&qaRun=${cacheKeys[0]}` : ""}`
    : "";
  return `${url.pathname}${version}`;
}

export function buildBodyMapQaReport(input: {
  exportedAt: string;
  targetDeviceLabel: string;
  runs: readonly BodyMapQaRun[];
}): BodyMapQaReport {
  const first = input.runs.find((run) => run.mode === "first-load");
  const repeat = input.runs.find((run) => run.mode === "repeat-load");
  const paths = (run: BodyMapQaRun | undefined) => (run?.glbResources ?? []).map((item) => String(item.resourcePath ?? "")).filter(Boolean);
  const firstResources = paths(first);
  const repeatResources = paths(repeat);
  const firstPaths = new Set(firstResources);
  const repeatPaths = new Set(repeatResources);
  const matchingResourcePaths = [...firstPaths].filter((path) => repeatPaths.has(path)).sort();
  const versionedGlbPath = (path: string) => /^\/[^?]+\.glb\?v=[a-f0-9]{64}&qaRun=[a-f0-9]{32}$/.test(path);
  const sameVersionedAssetPaths = first && repeat
    ? firstResources.length > 0
      && repeatResources.length > 0
      && firstResources.every(versionedGlbPath)
      && repeatResources.every(versionedGlbPath)
      && firstPaths.size === repeatPaths.size
      && matchingResourcePaths.length === firstPaths.size
    : null;
  return {
    schemaVersion: 5,
    reportType: "bodycast-b2-iphone-safari-runtime-qa",
    exportedAt: input.exportedAt,
    targetDeviceLabel: input.targetDeviceLabel.trim() || "not-provided",
    loadedBuildIdentity: "unverified",
    runs: [...input.runs],
    cacheComparison: {
      sameVersionedAssetPaths,
      matchingResourcePaths,
      firstLoadEvidence: (first?.glbResources ?? []).map((item) => String(item.cacheEvidence ?? "unavailable")),
      repeatLoadEvidence: (repeat?.glbResources ?? []).map((item) => String(item.cacheEvidence ?? "unavailable")),
      browserCachePolicy: "fresh-qa-key-reused-for-pair",
    },
    limitations: [
      "The web page cannot directly measure GPU memory in bytes. Renderer geometry/texture counts are object counts, not memory estimates.",
      "The first request uses a newly generated random qaRun URL. It is called cold only when Resource Timing observes network transfer; a fresh key alone and CDN cache state are not reported as a cache miss.",
      "Scene-ready observation includes parse and rendering work and is not a pure GLB parser duration.",
      "Browser animation-frame cadence is separate from renderer frame timing; the runtime p95 comes from the existing BodyMap renderer counters.",
      "Loaded build identity is unverified because a page-provided build label cannot attest the loaded bundle's identity. Target device label is self-reported, not proof of physical hardware.",
      "Automated touch orbit and zoom checks use synthetic touch PointerEvents in mobile browser emulation; they do not establish physical iPhone gesture behavior.",
      "The repeat request reuses the same versioned GLB URL and fresh qaRun key. Warm browser-cache reuse is claimed only when Resource Timing reports cache evidence; network transfer may include cache revalidation, and CDN cache state is not observable here.",
      "The comparison is true only when every captured GLB path in both runs includes the same lowercase 64-character v hash and the same test-specific qaRun key.",
    ],
  };
}
