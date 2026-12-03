import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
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

function moduleSpecifierTargetsPrismaClient(specifier: string, containingFile: string): boolean {
  if (specifier === "@prisma/client" || specifier.startsWith("@prisma/client/")) return true;
  if (specifier === "@/lib/db" || specifier.startsWith("@/lib/db/")) return true;
  if (!specifier.startsWith(".")) return false;

  const resolvedWithoutExtension = path.resolve(path.dirname(containingFile), specifier).replace(/\.(?:[cm]?js|tsx?)$/, "");
  const prismaModuleWithoutExtension = path.join(process.cwd(), "src/lib/db/prisma");
  return resolvedWithoutExtension === prismaModuleWithoutExtension;
}

function importsPrismaClient(source: string, containingFile: string): boolean {
  const sourceFile = ts.createSourceFile(containingFile, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  let found = false;

  const visit = (node: ts.Node) => {
    if (found) return;

    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node))
      && node.moduleSpecifier
      && ts.isStringLiteralLike(node.moduleSpecifier)
      && moduleSpecifierTargetsPrismaClient(node.moduleSpecifier.text, containingFile)) {
      found = true;
      return;
    }

    if (ts.isImportTypeNode(node)
      && ts.isLiteralTypeNode(node.argument)
      && ts.isStringLiteralLike(node.argument.literal)
      && moduleSpecifierTargetsPrismaClient(node.argument.literal.text, containingFile)) {
      found = true;
      return;
    }

    if (ts.isCallExpression(node)
      && (node.expression.kind === ts.SyntaxKind.ImportKeyword
        || (ts.isIdentifier(node.expression) && node.expression.text === "require"))
      && node.arguments.length === 1
      && ts.isStringLiteralLike(node.arguments[0])
      && moduleSpecifierTargetsPrismaClient(node.arguments[0].text, containingFile)) {
      found = true;
      return;
    }

    ts.forEachChild(node, visit);
  };

  visit(sourceFile);
  return found;
}

describe("Training API route architecture", () => {
  it("keeps direct Prisma imports limited to the documented reconciliation debt", () => {
    const directImports = listRouteFiles(TRAINING_API_ROOT)
      .filter((route) => {
        const absoluteRoute = path.join(TRAINING_API_ROOT, route);
        return importsPrismaClient(readFileSync(absoluteRoute, "utf8"), absoluteRoute);
      })
      .map((route) => route.split(path.sep).join("/"));

    expect(directImports.filter((route) => !KNOWN_LEGACY_PRISMA_ROUTES.has(route))).toEqual([]);
  });

  it.each([
    ["static import", (specifier: string) => `import { prisma } from "${specifier}";`],
    ["type import", (specifier: string) => `import type { PrismaClient } from "${specifier}";`],
    ["dynamic import", (specifier: string) => `void import("${specifier}");`],
    ["require", (specifier: string) => `const prisma = require("${specifier}");`],
  ])("detects a canonical Prisma client %s", (_form, makeSource) => {
    const route = path.join(TRAINING_API_ROOT, "fixture/route.ts");
    expect(importsPrismaClient(makeSource("@/lib/db/prisma"), route)).toBe(true);
  });

  it.each([
    ["static import", (specifier: string) => `import { prisma } from "${specifier}";`],
    ["type import", (specifier: string) => `import type { PrismaClient } from "${specifier}";`],
    ["dynamic import", (specifier: string) => `void import("${specifier}");`],
    ["require", (specifier: string) => `const prisma = require("${specifier}");`],
  ])("detects a relative Prisma client %s", (_form, makeSource) => {
    const route = path.join(TRAINING_API_ROOT, "fixture/route.ts");
    const prismaModule = path.join(process.cwd(), "src/lib/db/prisma");
    const relativeSpecifier = path.relative(path.dirname(route), prismaModule).split(path.sep).join("/");
    expect(importsPrismaClient(makeSource(relativeSpecifier), route)).toBe(true);
  });

  it("detects a Prisma type query and re-export", () => {
    const route = path.join(TRAINING_API_ROOT, "fixture/route.ts");
    expect(importsPrismaClient('type Client = import("@prisma/client").PrismaClient;', route)).toBe(true);
    expect(importsPrismaClient('export { prisma } from "@/lib/db/prisma";', route)).toBe(true);
  });
});
