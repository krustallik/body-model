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
  useGLTF: vi.fn(),
  frameCallbacks: [] as Array<(state: unknown, delta: number) => void>,
}));

vi.mock("@react-three/fiber", async () => {
  const React = await vi.importActual<typeof import("react")>("react");
  return {
    Canvas: ({ children, onCreated }: { children: React.ReactNode; onCreated?: (state: { gl: unknown }) => void }) => {
      React.useEffect(() => {
        const state = mocks.state as { gl: unknown } | null;
        if (state) onCreated?.(state);
      }, [onCreated]);
      return React.createElement("div", { "data-testid": "mock-r3f-canvas" }, children);
    },
    useThree: (selector: (state: unknown) => unknown) => selector(mocks.state),
    useFrame: (callback: (state: unknown, delta: number) => void) => { mocks.frameCallbacks.push(callback); },
  };
});

vi.mock("@react-three/drei", () => ({
  OrbitControls: () => null,
  useGLTF: (...args: unknown[]) => mocks.useGLTF(...args),
}));
vi.mock("@/i18n/i18n-provider", () => ({ useI18n: () => ({ locale: "en" }) }));
vi.mock("@/components/body-map/body-map-training-analytics-panel", () => ({ BodyMapTrainingAnalyticsPanel: () => null }));

import BodyMapExperience from "@/components/body-map/body-map-experience";

const sourceManifest = JSON.parse(readFileSync(
  resolve(process.cwd(), "public/body-map/bodyparts3d-v3/manifest.json"),
  "utf8",
)) as StaticPublicBodyMapManifestV1;

function makeRuntimeManifest() {
  const manifest = normalizeStaticPublicBodyMapManifestV1(structuredClone(sourceManifest));
  manifest.trainingExposure.groups = manifest.bodyMapGroups.map((group, index) => ({
    groupId: group.groupId,
    source: "DEMO DATA",
    status: index === 0 ? "recorded-direct" : index === 1 ? "recorded-indirect" : index === 2 ? "partial-mapping" : "unavailable",
    directUniqueSetCount: index < 2 ? 3 : null,
    indirectUniqueSetCount: index < 2 ? 1 : null,
    totalUniqueSetCount: index < 2 ? 4 : null,
    mappingCoverage: index < 2 ? "complete-for-input" : "unknown",
    note: "Synthetic component-test fixture; no user history.",
  }));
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
    const debugWindow = window as Window & { __bodycastBodyMapDebug?: unknown };
    delete debugWindow.__bodycastBodyMapDebug;
  });

  it("loads the manifest and mapped scene, then navigates through group and subregion selection", async () => {
    render(<BodyMapExperience delivery="public" qaCacheKey="0123456789abcdef0123456789abcdef" />);

    expect(await screen.findByTestId("body-map-data-status")).toBeTruthy();
    await waitFor(() => expect(screen.getByTestId("glb-viewport").getAttribute("data-scene-root-uuid")).not.toBe("loading"));
    expect(screen.getByTestId("glb-viewport").getAttribute("data-scene-mesh-count")).toBe("152");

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
    fireEvent.click(screen.getByTestId("viewer-size-toggle"));
    const viewer = screen.getByTestId("glb-viewport");
    fireEvent.pointerDown(viewer, { pointerId: 7, button: 0, clientX: 100, clientY: 100 });
    fireEvent.pointerMove(viewer, { pointerId: 7, clientX: 120, clientY: 100 });
    fireEvent.pointerUp(viewer, { pointerId: 7, button: 0, clientX: 120, clientY: 100 });
    fireEvent.pointerDown(viewer, { pointerId: 8, button: 0, clientX: 100, clientY: 100 });
    fireEvent.pointerMove(viewer, { pointerId: 8, clientX: 104, clientY: 100 });
    fireEvent.pointerUp(viewer, { pointerId: 8, button: 0, clientX: 104, clientY: 100 });
    (mocks.state as ReturnType<typeof makeRendererState>).controls.dispatchStart();
    const details = screen.getByText("Layers & quality").closest("details");
    if (!details) throw new Error("Expected view-layer details control");
    fireEvent.click(screen.getByText("Layers & quality"));
    for (const label of ["Fascia and tendons", "Skeleton", "Deep muscles", "Muscles", "Group view"]) {
      fireEvent.click(screen.getByText(label));
    }
    fireEvent.change(screen.getByTestId("graphics-quality"), { target: { value: "low" } });

    await act(async () => {
      for (const callback of mocks.frameCallbacks) callback(mocks.state, 1 / 60);
    });
    expect(screen.getByTestId("runtime-performance").textContent).toContain("p95FrameMs");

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
      getPickCandidates: () => unknown[];
      getContextPickCandidates: (presentation: string) => unknown[];
      getPickAtClient: (x: number, y: number) => unknown;
      getCameraPosition: () => number[];
      getCameraTarget: () => number[];
      getRendererInfo: () => { renderer: string; drawingBuffer: number[] };
      getMaterialHighlights: (anatomyId: string) => Array<{ meshId: string }>;
      setMeshVisibility: (meshId: string, visible: boolean) => number;
    };
    expect(debugApi.getFocusRequest().kind).toBe("group");
    expect(debugApi.getVisiblePresentationCounts()["mapped-muscle"]).toBeGreaterThan(0);
    expect(debugApi.getPickCandidates().length).toBeGreaterThan(0);
    expect(debugApi.getContextPickCandidates("skeletal-context")).toEqual([]);
    expect(debugApi.getPickAtClient(200, 300)).toBeTruthy();
    expect(debugApi.getPickAtClient(500, 300)).toBeNull();
    expect(debugApi.getCameraPosition()).toHaveLength(3);
    expect(debugApi.getCameraTarget()).toHaveLength(3);
    expect(debugApi.getRendererInfo()).toMatchObject({ renderer: "Mock WebGL renderer", drawingBuffer: [400, 600] });
    expect(debugApi.getMaterialHighlights("pectoralis_major_clavicular_head").length).toBeGreaterThan(0);
    expect(debugApi.setMeshVisibility(sourceManifest.visualIdentity.supportedRegions[0]!.meshId, false)).toBe(1);

    const canvas = mocks.state as ReturnType<typeof makeRendererState>;
    const pointerTarget = canvas.gl.domElement;
    fireEvent.pointerDown(pointerTarget, { pointerId: 7, pointerType: "mouse", button: 0, clientX: 200, clientY: 300 });
    fireEvent.pointerMove(pointerTarget, { pointerId: 7, pointerType: "mouse", buttons: 0, clientX: 200, clientY: 300 });
    fireEvent.pointerUp(pointerTarget, { pointerId: 7, pointerType: "mouse", button: 0, clientX: 200, clientY: 300 });
    fireEvent.pointerCancel(pointerTarget, { pointerId: 7 });
    fireEvent.pointerLeave(pointerTarget, { pointerId: 7 });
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
});
