import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const TRAINING_API_ROOT = path.join(process.cwd(), "src/app/api/v1/training");
const KNOWN_LEGACY_PRISMA_ROUTES = new Set([
  "stepper-reconciliation/confirm/route.ts",
  "stepper-reconciliation/reject/route.ts",
]);

function listRouteFiles(directory: string, parent = ""): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const relativePath = path.join(parent, entry.name);
    const absolutePath = path.join(directory, entry.name);
    if (entry.isDirectory()) return listRouteFiles(absolutePath, relativePath);
    return entry.isFile() && entry.name === "route.ts" ? [relativePath] : [];
  });
}

function importsPrismaClient(source: string): boolean {
  return /\bfrom\s*["'](?:@\/lib\/db(?:\/prisma)?|@prisma\/client)(?:\/[^"']*)?["']/.test(source);
}

describe("Training API route architecture", () => {
  it("keeps direct Prisma imports limited to the documented reconciliation debt", () => {
    const directImports = listRouteFiles(TRAINING_API_ROOT)
      .filter((route) => importsPrismaClient(readFileSync(path.join(TRAINING_API_ROOT, route), "utf8")))
      .map((route) => route.split(path.sep).join("/"));

    expect(directImports.filter((route) => !KNOWN_LEGACY_PRISMA_ROUTES.has(route))).toEqual([]);
  });
});
