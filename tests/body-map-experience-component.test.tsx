/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import * as THREE from "three";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { normalizeStaticPublicBodyMapManifestV1, type StaticPublicBodyMapManifestV1 } from "@/modules/body-map/static-public-manifest-adapter-v1";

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

  it("loads the manifest and mapped scene, then navigates through group and subregion selection", async () => {
    render(<BodyMapExperience delivery="public" qaCacheKey="0123456789abcdef0123456789abcdef" />);

    expect(await screen.findByTestId("body-map-data-status")).toBeTruthy();
    await waitFor(() => expect(screen.getByTestId("glb-viewport").getAttribute("data-scene-root-uuid")).not.toBe("loading"));
    expect(screen.getByTestId("glb-viewport").getAttribute("data-scene-mesh-count")).toBe("155");
    expect(screen.getByTestId("glb-viewport").getAttribute("data-render-quality")).toBe("high");

    const chest = screen.getByTestId("group-select-chest");
    fireEvent.mouseEnter(chest);
    expect(screen.getByTestId("glb-viewport").getAttribute("data-hover-group-id")).toBe("chest");
    fireEvent.mouseLeave(chest);
    fireEvent.focus(chest);
    fireEvent.blur(chest);
    for (const view of ["view-front", "view-back", "view-left", "view-right", "view-reset"]) {
      fireEvent.click(screen.getByTestId(view));
    }
    fireEvent.click(screen.getByTestId("group-select-chest"));
    await waitFor(() => expect(screen.getByTestId("glb-viewport").getAttribute("data-focus-ready")).toBe("true"));
    fireEvent.click(screen.getByTestId("viewer-size-toggle"));
    const details = screen.getByText("Layers & quality").closest("details");
    if (!details) throw new Error("Expected view-layer details control");
    fireEvent.click(screen.getByText("Layers & quality"));
    for (const label of ["Fascia and tendons", "Skeleton", "Deep muscles", "Muscles", "Group view"]) {
      fireEvent.click(screen.getByText(label));
    }
    fireEvent.change(screen.getByTestId("graphics-quality"), { target: { value: "high" } });
    expect(screen.getByTestId("glb-viewport").getAttribute("data-render-quality")).toBe("high");
    fireEvent.change(screen.getByTestId("graphics-quality"), { target: { value: "balanced" } });
    expect(screen.getByTestId("glb-viewport").getAttribute("data-render-quality")).toBe("balanced");
    fireEvent.change(screen.getByTestId("graphics-quality"), { target: { value: "low" } });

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

    fireEvent.click(screen.getByTestId("group-select-chest"));
    expect(await screen.findByTestId("subregion-pectoralis_major_clavicular_head")).toBeTruthy();
    fireEvent.click(screen.getByTestId("subregion-pectoralis_major_clavicular_head"));
    await waitFor(() => expect(screen.getByTestId("glb-viewport").getAttribute("data-navigation-region"))
      .toBe("pectoralis_major_clavicular_head"));
    expect(window.location.search).toContain("pectoralis_major_clavicular_head");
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
    await waitFor(() => expect(screen.getByTestId("glb-viewport").getAttribute("data-navigation-group")).toBe(mappedPick.groupId));
    await waitFor(() => expect(screen.getByTestId("glb-viewport").getAttribute("data-focus-ready")).toBe("true"));

    fireEvent.click(screen.getByRole("button", { name: /← Back/ }));
    await waitFor(() => expect(screen.getByTestId("glb-viewport").getAttribute("data-navigation-level")).toBe("OVERVIEW"));
    fireEvent.click(screen.getByTestId("group-select-chest"));
    await waitFor(() => expect(screen.getByTestId("glb-viewport").getAttribute("data-focus-ready")).toBe("true"));
    fireEvent.click(screen.getByRole("button", { name: "Body Map overview" }));
    await waitFor(() => expect(screen.getByTestId("glb-viewport").getAttribute("data-navigation-level")).toBe("OVERVIEW"));

    const viewer = screen.getByTestId("glb-viewport");
    fireEvent.pointerDown(viewer, { pointerId: 7, button: 0, clientX: 100, clientY: 100 });
    fireEvent.pointerMove(viewer, { pointerId: 7, clientX: 120, clientY: 100 });
    fireEvent.pointerUp(viewer, { pointerId: 7, button: 0, clientX: 120, clientY: 100 });
    fireEvent.pointerDown(viewer, { pointerId: 8, button: 0, clientX: 100, clientY: 100 });
    fireEvent.pointerMove(viewer, { pointerId: 8, clientX: 104, clientY: 100 });
    fireEvent.pointerUp(viewer, { pointerId: 8, button: 0, clientX: 104, clientY: 100 });
    (mocks.state as ReturnType<typeof makeRendererState>).controls.dispatchStart();
  });

  it("shows an accessible error when the runtime manifest request fails", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false, status: 503, text: async () => "synthetic manifest unavailable" })));

    render(<BodyMapExperience delivery="development" />);

    expect((await screen.findByRole("alert")).textContent).toContain("Body Map is unavailable.");
  });

  it.each([
    { mapping: "partial", expectedBadge: "PARTIAL DIARY DATA" },
    { mapping: "complete-for-input", expectedBadge: "DIARY DATA" },
    { mapping: "unknown", expectedBadge: "NO DIARY RECORDS" },
  ])("presents successful analytics with $mapping mapping coverage", async ({ mapping, expectedBadge }) => {
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/analytics?")) return {
        ok: true,
        status: 200,
        json: async () => ({ analytics: {
          period: { from: "2026-01-01", to: "2026-01-31" },
          coverage: {
            completedSessionCount: 0,
            recordedSetCount: 0,
            mappedSetCount: 0,
            partiallyMappedSetCount: 0,
            unmappedSetCount: 0,
            mapping,
            sources: [],
          },
          sessions: [],
          groups: [],
          sessionContexts: [],
        } }),
      };
      return { ok: true, status: 200, json: async () => structuredClone(sourceManifest) };
    }));

    render(<BodyMapExperience delivery="public" />);

    await waitFor(() => expect(screen.getByTestId("body-map-data-status").textContent).toBe(expectedBadge));
    expect(screen.getByTestId("body-map-training-analytics")).toBeTruthy();
    expect(screen.getByText(/Jan 1, 2026 – Jan 31, 2026/)).toBeTruthy();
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

  it("shows partial anatomy provenance in the selected region detail", async () => {
    const chestExposure = {
      groupId: "chest",
      source: "canonical-analytics-contract",
      status: "recorded-direct",
      directUniqueSetCount: 1,
      indirectUniqueSetCount: 0,
      totalUniqueSetCount: 1,
      mappingCoverage: "partial",
      note: "Synthetic valid analytics response.",
      loggedTrainingDayCount: 1,
      loggedExposureIntervals: [],
      reportedRirSetCount: 0,
      unreportedRirSetCount: 1,
      rirCounts: [],
      anatomy: [{
        anatomyId: "pectoralis_major_clavicular_head",
        directUniqueSetCount: 1,
        indirectUniqueSetCount: 0,
        totalUniqueSetCount: 1,
        loggedTrainingDayCount: 1,
        loggedExposureIntervals: [],
        mappingCoverage: "partial",
      }],
      weekly: [],
      exercises: [],
    };
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/analytics?")) return {
        ok: true,
        status: 200,
        json: async () => ({ analytics: {
          contract: "bodycast-body-map-training-analytics-v1",
          weeks: 4,
          period: { from: "2026-01-01", to: "2026-01-31" },
          coverage: {
            completedSessionCount: 1,
            recordedSetCount: 1,
            mappedSetCount: 1,
            partiallyMappedSetCount: 1,
            unmappedSetCount: 0,
            mapping: "partial",
            note: "Synthetic valid analytics response.",
            sources: [],
          },
          sessions: [],
          groups: [chestExposure],
          sessionContexts: [],
        } }),
      };
      return { ok: true, status: 200, json: async () => structuredClone(sourceManifest) };
    }));

    render(<BodyMapExperience delivery="public" />);

    await waitFor(() => expect(screen.getByTestId("body-map-data-status").textContent).toBe("PARTIAL DIARY DATA"));
    fireEvent.click(screen.getByTestId("group-select-chest"));
    await waitFor(() => expect(screen.getByTestId("glb-viewport").getAttribute("data-focus-ready")).toBe("true"));
    fireEvent.click(screen.getByTestId("subregion-pectoralis_major_clavicular_head"));
    await waitFor(() => expect(screen.getByTestId("glb-viewport").getAttribute("data-navigation-region"))
      .toBe("pectoralis_major_clavicular_head"));
    expect(screen.getByText(/count is partial because exercise mappings do not cover all relevant anatomy/)).toBeTruthy();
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
    fireEvent.click(await screen.findByTestId("group-select-chest"));
    await waitFor(() => expect(screen.getByTestId("glb-viewport").getAttribute("data-focus-ready")).toBe("true"));
    expect(screen.getByText("М’язи та частини")).toBeTruthy();
    fireEvent.click(screen.getByText("Шари та якість"));
    expect(screen.getByText("Якість зображення")).toBeTruthy();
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
  });
});
