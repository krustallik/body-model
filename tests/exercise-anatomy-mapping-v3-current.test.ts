import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { EXERCISE_ANATOMY_MAPPING_REGISTRY_V3 } from "@/modules/training/exercise-anatomy-mapping-v3";

type PublicManifest = {
  anatomyCoverage: Array<{
    anatomyId: string;
    visualRegionIds: string[];
    representedMeshIds: string[];
    descendantAnatomyIds: string[];
  }>;
  visualIdentity: {
    supportedRegions: Array<{
      visualRegionId: string;
      meshId: string;
      anatomyId: string;
      selectable: boolean;
    }>;
  };
};

const publicManifest = JSON.parse(readFileSync(
  resolve(process.cwd(), "public/body-map/bodyparts3d-v3/manifest.json"),
  "utf8",
)) as PublicManifest;

describe("current exercise-to-Body Map visual mapping", () => {
  it("resolves mapped anatomy visual regions and represented meshes to selectable manifest rows", () => {
    const supportedRegions = publicManifest.visualIdentity.supportedRegions;
    const regionsByMeshId = new Map(supportedRegions.map((region) => [region.meshId, region]));
    expect(regionsByMeshId.size).toBe(supportedRegions.length);

    for (const [stableKey, mapping] of EXERCISE_ANATOMY_MAPPING_REGISTRY_V3) {
      for (const target of mapping.targets) {
        const coverage = publicManifest.anatomyCoverage.find(({ anatomyId }) => anatomyId === target.anatomyId);
        expect(coverage, `${stableKey} -> ${target.anatomyId} needs public visual coverage`).toBeDefined();
        if (!coverage) continue;

        const descendants = new Set(coverage.descendantAnatomyIds);
        for (const meshId of coverage.representedMeshIds) {
          const region = regionsByMeshId.get(meshId);
          expect(region, `${stableKey} -> ${target.anatomyId} -> mesh ${meshId} must resolve`).toBeDefined();
          expect(region?.selectable, `${stableKey} -> ${target.anatomyId} -> mesh ${meshId}`).toBe(true);
          expect(coverage.visualRegionIds, `${stableKey} -> ${target.anatomyId} -> mesh ${meshId}`).toContain(region?.visualRegionId);
          expect(descendants.has(region?.anatomyId ?? ""), `${stableKey} -> ${target.anatomyId} -> mesh ${meshId}`).toBe(true);
        }

        for (const visualRegionId of coverage.visualRegionIds) {
          const selectableRegions = supportedRegions.filter((region) => region.visualRegionId === visualRegionId && region.selectable);
          expect(selectableRegions.length,
            `${stableKey} -> ${target.anatomyId} -> visual region ${visualRegionId}`).toBeGreaterThan(0);
          for (const region of selectableRegions) {
            expect(descendants.has(region.anatomyId),
              `${stableKey} -> ${target.anatomyId} -> visual region ${visualRegionId} -> ${region.anatomyId}`).toBe(true);
          }
        }
      }
    }
  });
});
