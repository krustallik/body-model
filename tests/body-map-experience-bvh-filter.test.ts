import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { isBodyMapMeshPotentialRaycastCandidate } from "@/components/body-map/body-map-experience";

const manifest = JSON.parse(readFileSync(new URL("../public/body-map/bodyparts3d-v3/manifest.json", import.meta.url), "utf8")) as {
  visualIdentity: {
    contextVisibility: { defaultHiddenContextMeshIds: string[] };
    contextNodes: Array<{ meshId: string; contextPresentation?: string }>;
    supportedRegions: Array<{ meshId: string }>;
  };
};

describe("Body Map BVH candidate filter", () => {
  const defaultHiddenIds = manifest.visualIdentity.contextVisibility.defaultHiddenContextMeshIds;

  it("keeps selectable meshes and visible context in the raycast candidate set", () => {
    const selectableIds = manifest.visualIdentity.supportedRegions.map(({ meshId }) => meshId);
    const visibleContext = manifest.visualIdentity.contextNodes.filter((node) =>
      !defaultHiddenIds.includes(node.meshId) && node.contextPresentation !== "body-silhouette-context",
    );

    expect(selectableIds).toHaveLength(152);
    expect(selectableIds.every((meshId) => isBodyMapMeshPotentialRaycastCandidate(meshId, undefined, defaultHiddenIds))).toBe(true);
    expect(visibleContext).toHaveLength(185);
    expect(visibleContext.some(({ contextPresentation }) => contextPresentation === "supplemental-muscle")).toBe(true);
    expect(visibleContext.every(({ meshId, contextPresentation }) =>
      isBodyMapMeshPotentialRaycastCandidate(meshId, contextPresentation, defaultHiddenIds),
    )).toBe(true);
  });

  it("excludes only verified always-hidden nodes and the silhouette", () => {
    const regionIds = new Set(manifest.visualIdentity.supportedRegions.map(({ meshId }) => meshId));
    const silhouette = manifest.visualIdentity.contextNodes.find((node) => node.contextPresentation === "body-silhouette-context");

    expect(defaultHiddenIds).toHaveLength(38);
    expect(silhouette?.meshId).toBe("bp3d-v4-context-skin-shell");
    expect(defaultHiddenIds.every((meshId) => !regionIds.has(meshId))).toBe(true);
    expect(defaultHiddenIds.every((meshId) => !isBodyMapMeshPotentialRaycastCandidate(meshId, undefined, defaultHiddenIds))).toBe(true);
    expect(isBodyMapMeshPotentialRaycastCandidate(silhouette!.meshId, silhouette!.contextPresentation, defaultHiddenIds)).toBe(false);
  });
});
