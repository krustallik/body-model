/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import * as THREE from "three";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { normalizeStaticPublicBodyMapManifestV1, type StaticPublicBodyMapManifestV1 } from "@/modules/body-map/static-public-manifest-adapter-v1";
import { buildBodyMapStatsV2 } from "@/modules/training/body-map-stats-v2";
import { trainingExerciseMappingSnapshotJsonV1 } from "@/modules/training/exercise-mapping-snapshot";

const mocks = vi.hoisted(() => ({
  scene: null as unknown,
  state: null as unknown,
  locale: "en" as "en" | "uk",
  useGLTF: vi.fn(),
  frameCallbacks: [] as Array<(state: unknown, delta: number) => void>,
}));

vi.mock("@react-three/fiber", async () => {
  const React = await vi.importActual<typeof import("react")>("react");
  return {
    Canvas: ({ children, onCreated }: { children: React.ReactNode; onCreated?: (state: { gl: unknown }) => void }) => {
      const attachRenderer = React.useCallback((element: HTMLDivElement | null) => {
        const state = mocks.state as { gl: { domElement: HTMLElement } } | null;
        if (!element || !state) return;
        state.gl.domElement = element;
        Object.defineProperties(element, {
          clientWidth: { configurable: true, value: 400 },
          clientHeight: { configurable: true, value: 600 },
        });
        element.getBoundingClientRect = () => ({
          x: 0, y: 0, left: 0, top: 0, right: 400, bottom: 600, width: 400, height: 600, toJSON: () => ({}),
        });
        onCreated?.(state);
      }, [onCreated]);
      return React.createElement("div", { ref: attachRenderer, "data-testid": "mock-r3f-canvas" }, children);
    },
    useThree: (selector: (state: unknown) => unknown) => selector(mocks.state),
    useFrame: (callback: (state: unknown, delta: number) => void) => { mocks.frameCallbacks.push(callback); },
  };
});

vi.mock("@react-three/drei", () => ({
  OrbitControls: () => null,
  useGLTF: (...args: unknown[]) => mocks.useGLTF(...args),
}));
vi.mock("@/i18n/i18n-provider", () => ({
  useI18n: () => ({ locale: mocks.locale, intlLocale: mocks.locale === "uk" ? "uk-UA" : "en-US" }),
}));
import BodyMapExperience from "@/components/body-map/body-map-experience";

const sourceManifest = JSON.parse(readFileSync(
  resolve(process.cwd(), "public/body-map/bodyparts3d-v3/manifest.json"),
  "utf8",
)) as StaticPublicBodyMapManifestV1;
let priorDeviceMemory: PropertyDescriptor | undefined;
let priorHardwareConcurrency: PropertyDescriptor | undefined;
let priorDevicePixelRatio: PropertyDescriptor | undefined;

function makeRuntimeManifest() {
  const manifest = normalizeStaticPublicBodyMapManifestV1(structuredClone(sourceManifest));
  const demoGroups = manifest.bodyMapGroups.flatMap((group, index) => index === manifest.bodyMapGroups.length - 1 ? [] : [{
    groupId: group.groupId,
    source: "DEMO DATA",
    status: index === 0 ? "recorded-direct" : index === 1 ? "recorded-indirect" : index === 2 ? "partial-mapping" : index === 3 ? "no-recorded-mapped-exposure" : "unavailable",
    directUniqueSetCount: index < 2 ? 3 : null,
    indirectUniqueSetCount: index < 2 ? 1 : null,
    totalUniqueSetCount: index < 2 ? 4 : null,
    mappingCoverage: index < 2 ? "complete-for-input" : "unknown",
    note: "Synthetic component-test fixture; no user history.",
  }]);
  manifest.trainingExposure.groups = demoGroups as unknown as typeof manifest.trainingExposure.groups;
  return manifest;
}

function makeScene() {
  const scene = new THREE.Group();
  const geometry = new THREE.BoxGeometry(0.08, 0.08, 0.08);
  const material = new THREE.MeshStandardMaterial({ color: 0xb9a596 });
  for (const [index, region] of sourceManifest.visualIdentity.supportedRegions.entries()) {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.x = index * 0.0001;
    mesh.userData.bodycastMeshId = region.meshId;
    mesh.userData.bodycastSelectable = true;
    mesh.userData.bodycastRole = "mapped-muscle";
    mesh.userData.bodycastSourceObjectName = region.sourceObjectName;
    scene.add(mesh);
  }
  const defaultHiddenContextIds = new Set(sourceManifest.visualIdentity.contextVisibility?.defaultHiddenContextMeshIds ?? []);
  const contextNode = sourceManifest.visualIdentity.contextNodes.find(({ meshId }) => !defaultHiddenContextIds.has(meshId));
  if (contextNode) {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.set(0, 0.085, 0);
    mesh.userData.bodycastMeshId = contextNode.meshId;
    mesh.userData.bodycastSelectable = false;
    mesh.userData.bodycastRole = "context-only";
    mesh.userData.bodycastContextPresentation = contextNode.contextPresentation;
    mesh.userData.bodycastContextLayer = contextNode.contextLayer;
    mesh.userData.bodycastSourceObjectName = contextNode.sourceObjectName;
    scene.add(mesh);
  }
  const hiddenContextNode = sourceManifest.visualIdentity.contextNodes.find(({ meshId }) => defaultHiddenContextIds.has(meshId));
  if (hiddenContextNode) {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.set(-0.2, 0, 0);
    mesh.userData.bodycastMeshId = hiddenContextNode.meshId;
    mesh.userData.bodycastSelectable = false;
    mesh.userData.bodycastRole = "context-only";
    mesh.userData.bodycastContextPresentation = hiddenContextNode.contextPresentation;
    mesh.userData.bodycastContextLayer = hiddenContextNode.contextLayer;
    mesh.userData.bodycastSourceObjectName = hiddenContextNode.sourceObjectName;
    scene.add(mesh);
  }
  const silhouetteNode = sourceManifest.visualIdentity.contextNodes.find(({ contextPresentation }) => contextPresentation === "body-silhouette-context");
  if (silhouetteNode) {
    const silhouetteMaterial = new THREE.MeshStandardMaterial({ color: 0xb9a596 });
    silhouetteMaterial.userData.bodycastOpaqueFaceClosure = true;
    const mesh = new THREE.Mesh(geometry, silhouetteMaterial);
    mesh.position.set(0, -0.2, 0);
    mesh.userData.bodycastMeshId = silhouetteNode.meshId;
    mesh.userData.bodycastSelectable = false;
    mesh.userData.bodycastRole = "context-only";
    mesh.userData.bodycastContextPresentation = silhouetteNode.contextPresentation;
    mesh.userData.bodycastContextLayer = silhouetteNode.contextLayer;
    mesh.userData.bodycastSourceObjectName = silhouetteNode.sourceObjectName;
    scene.add(mesh);
  }
  return scene;
}

function makeRendererState() {
  const camera = new THREE.PerspectiveCamera(35, 1, 0.01, 100);
  camera.position.set(0, 0, 4.5);
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld(true);
  const domElement = document.createElement("canvas");
  Object.defineProperties(domElement, {
    clientWidth: { configurable: true, value: 400 },
    clientHeight: { configurable: true, value: 600 },
  });
  domElement.getBoundingClientRect = () => ({
    x: 0, y: 0, left: 0, top: 0, right: 400, bottom: 600, width: 400, height: 600, toJSON: () => ({}),
  });
  const context = {
    MAX_TEXTURE_SIZE: 3379,
    RENDERER: 7937,
    VENDOR: 7936,
    getParameter: (key: number) => key === 3379 ? 8192 : "Mock WebGL renderer",
    getExtension: () => null,
  };
  const gl = {
    domElement,
    info: { render: { calls: 1, triangles: 12, frame: 1 }, memory: { geometries: 1, textures: 1 } },
    capabilities: { isWebGL2: true },
    getContext: () => context,
    getPixelRatio: () => 1,
    getDrawingBufferSize: (target: THREE.Vector2) => target.set(400, 600),
  };
  const controlListeners = new Map<string, () => void>();
  const controls = {
    target: new THREE.Vector3(),
    update: vi.fn(),
    addEventListener: (type: string, listener: () => void) => controlListeners.set(type, listener),
    removeEventListener: (type: string) => controlListeners.delete(type),
    dispatchStart: () => controlListeners.get("start")?.(),
  };
  return { camera, gl, controls, invalidate: vi.fn(), clock: { elapsedTime: 1 } };
}

describe("BodyMapExperience component lifecycle", () => {
  beforeEach(() => {
    vi.stubEnv("NODE_ENV", "development");
    mocks.locale = "en";
    window.history.replaceState(null, "", "/body-map");
    priorDeviceMemory = Object.getOwnPropertyDescriptor(navigator, "deviceMemory");
    priorHardwareConcurrency = Object.getOwnPropertyDescriptor(navigator, "hardwareConcurrency");
    priorDevicePixelRatio = Object.getOwnPropertyDescriptor(window, "devicePixelRatio");
    Object.defineProperty(navigator, "deviceMemory", { configurable: true, value: 8 });
    Object.defineProperty(navigator, "hardwareConcurrency", { configurable: true, value: 8 });
    mocks.frameCallbacks = [];
    mocks.scene = makeScene();
    mocks.state = makeRendererState();
    mocks.useGLTF.mockReset().mockImplementation(() => ({ scene: mocks.scene }));
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/analytics?")) return { ok: false, status: 401, json: async () => ({}) };
      return { ok: true, status: 200, json: async () => url.includes("/bodyparts3d-v3/manifest.json") ? structuredClone(sourceManifest) : makeRuntimeManifest() };
    }));
    vi.stubGlobal("matchMedia", vi.fn((media: string) => ({
      media,
      matches: true,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })));
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    if (priorDeviceMemory) Object.defineProperty(navigator, "deviceMemory", priorDeviceMemory);
    else Reflect.deleteProperty(navigator, "deviceMemory");
    if (priorHardwareConcurrency) Object.defineProperty(navigator, "hardwareConcurrency", priorHardwareConcurrency);
    else Reflect.deleteProperty(navigator, "hardwareConcurrency");
    if (priorDevicePixelRatio) Object.defineProperty(window, "devicePixelRatio", priorDevicePixelRatio);
    else Reflect.deleteProperty(window, "devicePixelRatio");
    const debugWindow = window as Window & { __bodycastBodyMapDebug?: unknown };
    delete debugWindow.__bodycastBodyMapDebug;
  });

  it("loads the manifest and mapped scene, then navigates through coarse group selection and debug APIs", async () => {
    render(<BodyMapExperience delivery="public" qaCacheKey="0123456789abcdef0123456789abcdef" />);

    expect(await screen.findByTestId("body-map-data-status")).toBeTruthy();
    await waitFor(() => expect(screen.getByTestId("glb-viewport").getAttribute("data-scene-root-uuid")).not.toBe("loading"));
    expect(screen.getByTestId("glb-viewport").getAttribute("data-scene-mesh-count")).toBe("155");
    expect(screen.getByTestId("glb-viewport").getAttribute("data-render-quality")).toBe("high");
    expect(screen.queryByTestId("body-map-3d-spinner")).toBeNull();

    for (const view of ["view-front", "view-back", "view-left", "view-right", "view-reset"]) {
      fireEvent.click(screen.getByTestId(view));
    }
    fireEvent.change(screen.getByTestId("coarse-muscle-select"), { target: { value: "chest" } });
    await waitFor(() => expect(screen.getByTestId("glb-viewport").getAttribute("data-focus-ready")).toBe("true"));
    fireEvent.click(screen.getByTestId("viewer-size-toggle"));
    expect(screen.queryByText("Layers & quality")).toBeNull();
    expect(screen.queryByTestId("graphics-quality")).toBeNull();
    expect(screen.getByTestId("glb-viewport").getAttribute("data-render-quality")).toBe("high");

    const rendererState = mocks.state as ReturnType<typeof makeRendererState>;
    await act(async () => {
      for (const callback of mocks.frameCallbacks) callback(rendererState, 0.05);
    });
    const firstFrameMetrics = JSON.parse(screen.getByTestId("runtime-performance").textContent ?? "{}") as { p95FrameMs: number };
    expect(firstFrameMetrics.p95FrameMs).toBe(50);

    await act(async () => {
      for (let frame = 1; frame < 50; frame += 1) {
        rendererState.clock.elapsedTime += 0.1;
        for (const callback of mocks.frameCallbacks) callback(rendererState, 0.01);
      }
    });
    const rollingFrameMetrics = JSON.parse(screen.getByTestId("runtime-performance").textContent ?? "{}") as { p95FrameMs: number };
    expect(rollingFrameMetrics.p95FrameMs).toBe(10);

    fireEvent.click(screen.getByRole("navigation", { name: "Body Map breadcrumb" }).querySelectorAll("button")[1]!);

    const debugWindow = window as Window & { __bodycastBodyMapDebug?: { getModelBounds: () => { visibleMin: number[]; visibleMax: number[] } } };
    const bounds = debugWindow.__bodycastBodyMapDebug?.getModelBounds();
    expect(bounds?.visibleMin).toHaveLength(3);
    expect(bounds?.visibleMax).toHaveLength(3);

    const debugApi = debugWindow.__bodycastBodyMapDebug as unknown as {
      getFocusRequest: () => { kind: string };
      getVisiblePresentationCounts: () => Record<string, number>;
      getPickCandidates: () => Array<{ groupId: string; meshId: string; x: number; y: number }>;
      getContextPickCandidates: (presentation: string) => Array<{ x: number; y: number; meshId: string }>;
      getPickAtClient: (x: number, y: number) => { groupId: string | null; role: string | null } | null;
      getCameraPosition: () => number[];
      getCameraTarget: () => number[];
      getRendererInfo: () => { renderer: string; drawingBuffer: number[] };
      getMaterialHighlights: (anatomyId: string) => Array<{ meshId: string }>;
      getModelBounds: () => { visibleMin: number[]; visibleMax: number[]; allMin: number[]; allMax: number[] };
      setMeshVisibility: (meshId: string, visible: boolean) => number;
    };
    expect(debugApi.getFocusRequest().kind).toBe("group");
    expect(debugApi.getVisiblePresentationCounts()["mapped-muscle"]).toBeGreaterThan(0);
    expect(debugApi.getVisiblePresentationCounts()["supplemental-muscle"]).toBeGreaterThan(0);
    const mappedPickCandidates = debugApi.getPickCandidates();
    expect(mappedPickCandidates.length).toBeGreaterThan(0);
    const contextCandidates = debugApi.getContextPickCandidates("supplemental-muscle");
    expect(contextCandidates).toBeTruthy();
    const projectedContextPosition = new THREE.Vector3(0, 0.085, 0).project((mocks.state as ReturnType<typeof makeRendererState>).camera);
    const contextClientX = (projectedContextPosition.x + 1) * 200;
    const contextClientY = (1 - projectedContextPosition.y) * 300;
    expect(debugApi.getPickAtClient(contextClientX, contextClientY)).toMatchObject({ groupId: null, role: "context-only" });
    expect(debugApi.getPickAtClient(500, 300)).toBeNull();
    expect(debugApi.getCameraPosition()).toHaveLength(3);
    expect(debugApi.getCameraTarget()).toHaveLength(3);
    expect(debugApi.getRendererInfo()).toMatchObject({ renderer: "Mock WebGL renderer", drawingBuffer: [400, 600] });
    expect(debugApi.getMaterialHighlights("pectoralis_major_clavicular_head").length).toBeGreaterThan(0);
    expect(debugApi.setMeshVisibility(sourceManifest.visualIdentity.supportedRegions.at(-1)!.meshId, false)).toBe(1);
    const boundsAfterHiding = debugApi.getModelBounds();
    expect(boundsAfterHiding.visibleMax[0]).toBeLessThan(boundsAfterHiding.allMax[0]);

    const pointerTarget = screen.getByTestId("mock-r3f-canvas");
    fireEvent.pointerDown(pointerTarget, { pointerId: 6, pointerType: "mouse", button: 0, clientX: contextClientX, clientY: contextClientY });
    fireEvent.pointerUp(pointerTarget, { pointerId: 6, pointerType: "mouse", button: 0, clientX: contextClientX, clientY: contextClientY });
    expect(screen.getByText(/context geometry; only validated analytics-group surfaces are selectable/).textContent).toContain("context geometry");
    const mappedPick = mappedPickCandidates.find(({ groupId }) => groupId === "chest") ?? mappedPickCandidates[0]!;
    fireEvent.pointerMove(pointerTarget, { pointerType: "mouse", buttons: 0, clientX: mappedPick.x, clientY: mappedPick.y });
    await waitFor(() => expect(screen.getByTestId("glb-viewport").getAttribute("data-hover-group-id")).toBe(mappedPick.groupId));
    fireEvent.pointerLeave(pointerTarget, { pointerType: "mouse" });
    await waitFor(() => expect(screen.getByTestId("glb-viewport").getAttribute("data-hover-group-id")).toBe(""));
    fireEvent.pointerDown(pointerTarget, { pointerId: 9, pointerType: "mouse", button: 0, clientX: mappedPick.x, clientY: mappedPick.y });
    fireEvent.pointerUp(pointerTarget, { pointerId: 9, pointerType: "mouse", button: 0, clientX: mappedPick.x, clientY: mappedPick.y });
    await waitFor(() => expect(screen.getByTestId("glb-viewport").getAttribute("data-navigation-group")).toBeTruthy());
    await waitFor(() => expect(screen.getByTestId("glb-viewport").getAttribute("data-focus-ready")).toBe("true"));

    fireEvent.click(screen.getByRole("navigation", { name: "Body Map breadcrumb" }).querySelectorAll("button")[0]!);
    await waitFor(() => expect(screen.getByTestId("glb-viewport").getAttribute("data-navigation-level")).toBe("OVERVIEW"));

    const viewer = screen.getByTestId("glb-viewport");
    fireEvent.pointerDown(viewer, { pointerId: 7, button: 0, clientX: 100, clientY: 100 });
    fireEvent.pointerMove(viewer, { pointerId: 7, clientX: 120, clientY: 100 });
    fireEvent.pointerUp(viewer, { pointerId: 7, button: 0, clientX: 120, clientY: 100 });
    fireEvent.pointerDown(viewer, { pointerId: 8, button: 0, clientX: 100, clientY: 100 });
    fireEvent.pointerMove(viewer, { pointerId: 8, clientX: 104, clientY: 100 });
    fireEvent.pointerUp(viewer, { pointerId: 8, button: 0, clientX: 104, clientY: 100 });
    (mocks.state as ReturnType<typeof makeRendererState>).controls.dispatchStart();
  }, 15_000);

  it("shows an accessible error when the runtime manifest request fails", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false, status: 503, text: async () => "synthetic manifest unavailable" })));

    render(<BodyMapExperience delivery="development" />);

    expect((await screen.findByRole("alert")).textContent).toContain("Body Map is unavailable.");
  });

  it("renders BodyMap v2 overview, period switching, heatmap, coarse group, and exercise drill-down", async () => {
    const stats = buildBodyMapStatsV2({
      period: "1m",
      now: new Date("2026-12-22T12:00:00.000Z"),
      sessions: [{
        id: 1,
        entryMode: "LIVE",
        trainingLocalDate: null,
        effectiveAccountingAt: new Date("2026-12-10T17:00:00.000Z"),
        matchedWorkout: null,
        webStartedAt: new Date("2026-12-10T17:00:00.000Z"),
        createdAt: new Date("2026-12-10T17:00:00.000Z"),
        accountingTimeZone: "UTC",
        sessionIntent: "regular",
        sessionLoadAssessment: "NOT_LIGHTER",
        trainingBlockLabel: null,
        trainingWeekNumber: null,
        exercises: [{
          id: 10,
          snapshotExerciseName: "Bench press",
          sortOrder: 1,
          plannedSets: 2,
          plannedRepsMin: 8,
          plannedRepsMax: 12,
          plannedRir: 2,
          resistanceType: "EXTERNAL_WEIGHT",
          muscleMappingSnapshot: trainingExerciseMappingSnapshotJsonV1("flat_dumbbell_bench_press"),
          sourceExerciseCatalog: { stableKey: "flat_dumbbell_bench_press" },
          sets: [
            { id: 100, setNumber: 1, reps: 10, weightKg: 25, bandNominalResistanceKg: null, rir: 2, restBeforeSeconds: null, completedAt: new Date("2026-12-10T17:00:00.000Z") },
          ],
        }],
      }],
    });
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/analytics?period=")) return { ok: true, status: 200, json: async () => ({ stats }) };
      return { ok: true, status: 200, json: async () => structuredClone(sourceManifest) };
    }));

    render(<BodyMapExperience delivery="public" />);

    await waitFor(() => expect(screen.getByTestId("body-map-data-status").textContent).toBe("DIARY DATA"));
    expect(screen.getByTestId("bodymap-overview-view")).toBeTruthy();
    fireEvent.click(screen.getByTestId("distribution-group-chest"));
    expect(await screen.findByTestId("bodymap-group-view")).toBeTruthy();
    fireEvent.click(screen.getByTestId("exercise-select-flat_dumbbell_bench_press"));
    expect(await screen.findByTestId("bodymap-exercise-view")).toBeTruthy();
    expect(screen.queryByTestId("subregion-pectoralis_major_clavicular_head")).toBeNull();
    // Test back from exercise to group and back to overview
    fireEvent.click(screen.getByRole("button", { name: /← Chest/ }));
    expect(await screen.findByTestId("bodymap-group-view")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /← Back to overview/ }));
    expect(await screen.findByTestId("bodymap-overview-view")).toBeTruthy();
    // Switch period to all-time
    fireEvent.click(screen.getByTestId("period-all"));
    await waitFor(() => expect(screen.getByTestId("period-all").getAttribute("aria-pressed")).toBe("true"));
    expect(screen.queryByText("Layers & quality")).toBeNull();
    expect(screen.queryByTestId("graphics-quality")).toBeNull();
  });

  it("localizes BodyMap v2 overview, breadcrumbs, and empty-analytics status in Ukrainian", async () => {
    mocks.locale = "uk";
    const stats = buildBodyMapStatsV2({
      period: "1m",
      now: new Date("2026-12-22T12:00:00.000Z"),
      sessions: [{
        id: 1,
        entryMode: "LIVE",
        trainingLocalDate: null,
        effectiveAccountingAt: new Date("2026-12-10T17:00:00.000Z"),
        matchedWorkout: null,
        webStartedAt: new Date("2026-12-10T17:00:00.000Z"),
        createdAt: new Date("2026-12-10T17:00:00.000Z"),
        accountingTimeZone: "UTC",
        sessionIntent: "regular",
        sessionLoadAssessment: "NOT_LIGHTER",
        trainingBlockLabel: null,
        trainingWeekNumber: null,
        exercises: [{
          id: 10,
          snapshotExerciseName: "Жим гантелей",
          sortOrder: 1,
          plannedSets: 2,
          plannedRepsMin: 8,
          plannedRepsMax: 12,
          plannedRir: 2,
          resistanceType: "EXTERNAL_WEIGHT",
          muscleMappingSnapshot: trainingExerciseMappingSnapshotJsonV1("flat_dumbbell_bench_press"),
          sourceExerciseCatalog: { stableKey: "flat_dumbbell_bench_press" },
          sets: [
            { id: 100, setNumber: 1, reps: 10, weightKg: 25, bandNominalResistanceKg: null, rir: 2, restBeforeSeconds: null, completedAt: new Date("2026-12-10T17:00:00.000Z") },
          ],
        }],
      }],
    });
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/analytics?period=")) return { ok: true, status: 200, json: async () => ({ stats }) };
      return { ok: true, status: 200, json: async () => structuredClone(sourceManifest) };
    }));

    render(<BodyMapExperience delivery="public" />);

    await waitFor(() => expect(screen.getByTestId("body-map-data-status").textContent).toBe("ДАНІ З ЖУРНАЛУ"));
    expect(screen.queryByText("Шари та якість")).toBeNull();
    expect(screen.queryByTestId("graphics-quality")).toBeNull();
    fireEvent.click(screen.getByTestId("distribution-group-chest"));
    expect(await screen.findByTestId("bodymap-group-view")).toBeTruthy();
    fireEvent.click(screen.getByTestId("exercise-select-flat_dumbbell_bench_press"));
    expect(await screen.findByTestId("bodymap-exercise-view")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /← Груди/ }));
    expect(await screen.findByTestId("bodymap-group-view")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /← До загального огляду/ }));
    expect(await screen.findByTestId("bodymap-overview-view")).toBeTruthy();
  });

  it("shows the 3D spinner inside the viewport while the GLB model is loading", async () => {
    mocks.useGLTF.mockImplementation(() => {
      throw new Promise(() => undefined);
    });

    render(<BodyMapExperience delivery="public" />);

    // Wait for manifest to finish loading and the 3D viewport to mount
    const viewport = await screen.findByTestId("glb-viewport");
    expect(viewport.getAttribute("data-scene-root-uuid")).toBe("loading");
    expect(viewport.querySelector('[data-testid="body-map-3d-spinner"]')).toBeTruthy();
  });

  it("reports unavailable analytics when its request fails", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/analytics?")) return { ok: false, status: 503, json: async () => ({}) };
      return { ok: true, status: 200, json: async () => structuredClone(sourceManifest) };
    }));

    render(<BodyMapExperience delivery="public" />);

    await waitFor(() => expect(screen.getByTestId("body-map-data-status").textContent).toBe("ANALYTICS UNAVAILABLE"));
  });

  it("chooses conservative automatic quality on a low-core device", async () => {
    Object.defineProperty(navigator, "deviceMemory", { configurable: true, value: 2 });
    Object.defineProperty(navigator, "hardwareConcurrency", { configurable: true, value: 2 });

    render(<BodyMapExperience delivery="development" />);

    await waitFor(() => expect(screen.getByTestId("glb-viewport").getAttribute("data-scene-root-uuid")).not.toBe("loading"));
    expect(screen.getByTestId("glb-viewport").getAttribute("data-render-quality")).toBe("low");
  });

  it("balances automatic rendering quality on a high-density display", async () => {
    Object.defineProperty(window, "devicePixelRatio", { configurable: true, value: 2 });

    render(<BodyMapExperience delivery="development" />);

    await waitFor(() => expect(screen.getByTestId("glb-viewport").getAttribute("data-scene-root-uuid")).not.toBe("loading"));
    expect(screen.getByTestId("glb-viewport").getAttribute("data-render-quality")).toBe("balanced");
  });

  it("opens a real deep-only region and the compact all-groups list", async () => {
    render(<BodyMapExperience delivery="development" />);

    await screen.findByTestId("group-select-hip_adductors");
    fireEvent.click(screen.getByTestId("group-select-hip_adductors"));
    await waitFor(() => expect(screen.getByTestId("glb-viewport").getAttribute("data-focus-ready")).toBe("true"));
    fireEvent.click(screen.getByTestId("subregion-adductor_brevis"));
    await waitFor(() => expect(screen.getByTestId("glb-viewport").getAttribute("data-navigation-region")).toBe("adductor_brevis"));
    await waitFor(() => expect(screen.getByTestId("deep-context-status")).toBeTruthy());

    fireEvent.click(screen.getByRole("button", { name: /← Back/ }));
    await waitFor(() => expect(screen.getByTestId("glb-viewport").getAttribute("data-focus-ready")).toBe("true"));
    fireEvent.click(screen.getByText("All muscle groups"));
    expect(screen.getAllByTestId("group-select-chest").length).toBeGreaterThan(0);
  });

  it("keeps group and viewer controls localized in Ukrainian", async () => {
    mocks.locale = "uk";
    render(<BodyMapExperience delivery="development" />);

    expect((await screen.findByTestId("body-map-data-status")).textContent).toBe("ДЕМОНСТРАЦІЙНІ ДАНІ");
    const chestButton = await screen.findByTestId("group-select-chest");
    fireEvent.mouseEnter(chestButton);
    expect(screen.getByTestId("glb-viewport").getAttribute("data-hover-group-id")).toBe("chest");
    fireEvent.mouseLeave(chestButton);
    fireEvent.focus(chestButton);
    fireEvent.blur(chestButton);
    fireEvent.click(chestButton);
    await waitFor(() => expect(screen.getByTestId("glb-viewport").getAttribute("data-focus-ready")).toBe("true"));
    expect(screen.getByText("М’язи та частини")).toBeTruthy();
    expect(screen.queryByText("Шари та якість")).toBeNull();
  });

  it("falls back to the selectable 2D map when scene mesh identity validation fails", async () => {
    const scene = makeScene();
    const missingMeshId = sourceManifest.visualIdentity.supportedRegions[0]!.meshId;
    const missingMesh = scene.children.find((child) => child.userData.bodycastMeshId === missingMeshId);
    if (!missingMesh) throw new Error("Expected the fixture mesh to exist");
    scene.remove(missingMesh);
    mocks.useGLTF.mockReturnValue({ scene });

    render(<BodyMapExperience delivery="development" />);

    expect(await screen.findByTestId("body-map-2d-fallback")).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toContain("failed validation");
    fireEvent.click(screen.getByTestId("fallback-group-back"));
    expect(screen.getByTestId("glb-viewport").getAttribute("data-navigation-group")).toBe("back");
  });

  it("shows the selectable 2D fallback and still opens the selected group when GLTF loading fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    mocks.useGLTF.mockImplementation(() => { throw new Error("synthetic asset decode failure"); });

    render(<BodyMapExperience delivery="development" />);

    expect(await screen.findByTestId("body-map-2d-fallback")).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toContain("simplified map");
    fireEvent.click(screen.getByTestId("fallback-list-chest"));
    expect(await screen.findByTestId("subregion-pectoralis_major")).toBeTruthy();
    expect(screen.getByTestId("glb-viewport").getAttribute("data-navigation-group")).toBe("chest");
    fireEvent.click(screen.getByTestId("fallback-group-back"));
    expect(screen.getByTestId("glb-viewport").getAttribute("data-navigation-group")).toBe("back");
  });

  it("keeps the WebGL failure fallback and group navigation localized in Ukrainian", async () => {
    mocks.locale = "uk";
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    mocks.useGLTF.mockImplementation(() => { throw new Error("synthetic asset decode failure"); });

    render(<BodyMapExperience delivery="development" />);

    expect(await screen.findByTestId("body-map-2d-fallback")).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toContain("3D-модель недоступна");
    expect(screen.getByText("РЕЗЕРВНА 2D КАРТА ТІЛА")).toBeTruthy();
    expect(screen.getByText("Вибери групу")).toBeTruthy();
    expect(screen.getByRole("group", { name: "Схематичний вибір групи м’язів" })).toBeTruthy();
    expect(screen.getByText(/Схематичні ділянки слугують для навігації/)).toBeTruthy();

    fireEvent.click(screen.getByTestId("fallback-list-chest"));
    expect(await screen.findByTestId("subregion-pectoralis_major")).toBeTruthy();
    expect(screen.getByTestId("glb-viewport").getAttribute("data-navigation-group")).toBe("chest");
    fireEvent.click(screen.getByTestId("subregion-pectoralis_major"));
    expect(screen.getByTestId("glb-viewport").getAttribute("data-navigation-region")).toBe("pectoralis_major");
    fireEvent.click(screen.getByRole("navigation", { name: "Навігація картою тіла" }).querySelectorAll("button")[0]!);
    expect(screen.getByTestId("glb-viewport").getAttribute("data-navigation-level")).toBe("OVERVIEW");
  });

  it("localizes public unauthorized, error, and manifest failure states in Ukrainian and restores deep URL state on popstate", async () => {
    mocks.locale = "uk";
    window.history.replaceState(null, "", "/body-map?group=hip_adductors&region=adductor_brevis&deep=1&view=back&side=left");
    let analyticsStatus = 401;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/analytics?")) return { ok: false, status: analyticsStatus, json: async () => ({}) };
      return { ok: true, status: 200, json: async () => structuredClone(sourceManifest) };
    }));

    const { unmount } = render(<BodyMapExperience delivery="public" />);
    await waitFor(() => expect(screen.getByTestId("body-map-data-status").textContent).toBe("ПОТРІБЕН ВХІД"));
    await waitFor(() => expect(screen.getByTestId("glb-viewport").getAttribute("data-navigation-deep")).toBe("true"));

    await act(async () => {
      window.history.pushState(null, "", "/body-map?group=chest&view=left");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    await waitFor(() => expect(screen.getByTestId("glb-viewport").getAttribute("data-navigation-group")).toBe("chest"));
    unmount();

    analyticsStatus = 503;
    window.history.replaceState(null, "", "/body-map");
    const second = render(<BodyMapExperience delivery="public" />);
    await waitFor(() => expect(screen.getByTestId("body-map-data-status").textContent).toBe("АНАЛІТИКА НЕДОСТУПНА"));
    second.unmount();

    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false, status: 500, text: async () => "boom" })));
    render(<BodyMapExperience delivery="public" />);
    expect((await screen.findByRole("alert")).textContent).toBe("Карта тіла недоступна.");
  });
});
