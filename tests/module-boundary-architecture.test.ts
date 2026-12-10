import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

/**
 * Module-boundary checks for "Target architecture for new code" in AGENTS.md and
 * section 3 of docs/architecture/refactoring-master-plan.md.
 *
 * Each KNOWN_* list records existing debt and must match the measured result
 * exactly. A new violation fails the test. Fixing a listed item also fails
 * until its entry is removed, so the lists only shrink. Line and workflow
 * baselines may only be raised in a reviewed change.
 */

const REPO_ROOT = process.cwd();
const SOURCE_DIRECTORY = "src";
const LINE_LIMIT = 1000;
const RECORDED_WORKFLOW_COUNT = 11;

// src/model must not import Prisma, App Router code, or repositories.
const KNOWN_MODEL_BOUNDARY_DEBT: string[] = [
  "src/model/activity/active-energy-canonical.repository.ts -> @/modules/model-episodes/physiology-v7-persistence.repository",
  "src/model/activity/active-energy-canonical.repository.ts -> @prisma/client",
  "src/model/unified-experimental-physiology-v1/source-loader.ts -> @/lib/db/prisma",
  "src/model/unified-experimental-physiology-v1/source-loader.ts -> @prisma/client",
];

// Feature modules must not import another feature's repository.
const KNOWN_CROSS_FEATURE_REPOSITORY_IMPORTS: string[] = [
  "src/modules/activity/active-energy-invalidation.ts -> src/modules/model-episodes/physiology-v7-persistence.repository.ts",
  "src/modules/activity/active-energy-materialization.ts -> src/modules/model-episodes/physiology-v7-persistence.repository.ts",
  "src/modules/activity/active-energy-materialization.ts -> src/modules/model-episodes/physiology-v7-persistence.repository.ts",
  "src/modules/activity/active-energy-materialization.ts -> src/modules/training/training.repository.ts",
  "src/modules/auth/profile-provisioning.ts -> src/modules/training/training.repository.ts",
  "src/modules/days/day.repository.ts -> src/modules/health/sleep.repository.ts",
  "src/modules/days/day.repository.ts -> src/modules/model-episodes/physiology-v7-persistence.repository.ts",
  "src/modules/days/training-day-fact.repository.ts -> src/modules/training/training.repository.ts",
  "src/modules/experimental-forecast-v1/service.ts -> src/modules/model-episodes/model-episode.repository.ts",
  "src/modules/health/health-sync-refresh-worker.ts -> src/modules/model-episodes/physiology-v7-persistence.repository.ts",
  "src/modules/health/health.repository.ts -> src/modules/model-episodes/physiology-v7-persistence.repository.ts",
  "src/modules/health/health.service.ts -> src/modules/model-episodes/physiology-v7-persistence.repository.ts",
  "src/modules/model-diagnostics/model-diagnostics.repository.ts -> src/modules/model-episodes/model-episode.repository.ts",
  "src/modules/model-diagnostics/model-diagnostics.service.ts -> src/modules/model-episodes/model-episode.repository.ts",
  "src/modules/model-diagnostics/model-diagnostics.service.ts -> src/modules/model-episodes/model-episode.repository.ts",
  "src/modules/model-diagnostics/model-diagnostics.service.ts -> src/modules/model-recovery/model-recovery.repository.ts",
  "src/modules/model-episodes/experimental-local-hypertrophy-response-shadow.service.ts -> src/modules/training/training.repository.ts",
  "src/modules/model-episodes/model-episode.service.ts -> src/modules/body-composition/reference-measurement.repository.ts",
  "src/modules/model-episodes/physiology-v7-runtime.repository.ts -> src/modules/body-composition/reference-measurement.repository.ts",
  "src/modules/model-episodes/physiology-v7-runtime.repository.ts -> src/modules/training/training.repository.ts",
  "src/modules/model-episodes/relative-muscle-shadow-core.service.ts -> src/modules/training/training.repository.ts",
  "src/modules/model-forecast/model-forecast.service.ts -> src/modules/body-composition/reference-measurement.repository.ts",
  "src/modules/model-forecast/model-forecast.service.ts -> src/modules/model-episodes/model-episode.repository.ts",
  "src/modules/model-forecast/model-forecast.service.ts -> src/modules/model-episodes/physiology-v7-persistence.repository.ts",
  "src/modules/model-forecast/model-forecast.service.ts -> src/modules/model-recovery/model-recovery.repository.ts",
  "src/modules/model-recovery/model-recovery.repository.ts -> src/modules/model-episodes/model-episode.repository.ts",
  "src/modules/model-recovery/model-recovery.service.ts -> src/modules/model-episodes/model-episode.repository.ts",
  "src/modules/model-recovery/model-recovery.service.ts -> src/modules/model-episodes/physiology-v7-persistence.repository.ts",
  "src/modules/model-target-solver/model-target-solver.service.ts -> src/modules/model-episodes/model-episode.repository.ts",
  "src/modules/profile/experimental-stepper-active-energy-shadow.service.ts -> src/modules/model-episodes/physiology-v7-persistence.repository.ts",
  "src/modules/profile/experimental-stepper-active-energy-shadow.service.ts -> src/modules/model-episodes/physiology-v7-persistence.repository.ts",
  "src/modules/profile/experimental-stepper-glycogen-demand-shadow.service.ts -> src/modules/model-episodes/physiology-v7-persistence.repository.ts",
  "src/modules/training/body-map-training-analytics.repository.ts -> src/modules/health/sleep.repository.ts",
  "src/modules/training/body-map-training-analytics.repository.ts -> src/modules/model-episodes/model-episode.repository.ts",
  "src/modules/training/exercise-mapping-snapshot.ts -> src/modules/model-episodes/physiology-v7-persistence.repository.ts",
  "src/modules/training/experimental-strength-energy-shadow.service.ts -> src/modules/model-episodes/physiology-v7-persistence.repository.ts",
  "src/modules/training/experimental-strength-glycogen-demand-shadow.service.ts -> src/modules/model-episodes/physiology-v7-persistence.repository.ts",
  "src/modules/training/experimental-transient-exercise-water-shadow.service.ts -> src/modules/model-episodes/physiology-v7-persistence.repository.ts",
  "src/modules/training/session-mass-reference.ts -> src/modules/model-episodes/model-episode.repository.ts",
  "src/modules/training/stepper-reconciliation.service.ts -> src/modules/model-episodes/physiology-v7-persistence.repository.ts",
  "src/modules/training/stepper-workout.repository.ts -> src/modules/model-episodes/physiology-v7-persistence.repository.ts",
  "src/modules/training/training-refresh-queue.ts -> src/modules/model-episodes/physiology-v7-persistence.repository.ts",
  "src/modules/training/training-refresh-worker.ts -> src/modules/model-episodes/physiology-v7-persistence.repository.ts",
  "src/modules/training/training.repository.ts -> src/modules/model-episodes/physiology-v7-persistence.repository.ts",
  "src/modules/training/training.service.ts -> src/modules/model-episodes/physiology-v7-persistence.repository.ts",
  "src/modules/work-intervals/work-interval.repository.ts -> src/modules/model-episodes/physiology-v7-persistence.repository.ts",
];

// Route handlers must not import Prisma directly.
const KNOWN_ROUTES_IMPORTING_PRISMA: string[] = [
  "src/app/api/account/bootstrap-status/route.ts",
  "src/app/api/account/login/route.ts",
  "src/app/api/account/password-change/request/route.ts",
  "src/app/api/account/password-change/route.ts",
  "src/app/api/forecast/action/route.ts",
  "src/app/api/forecast/route.ts",
  "src/app/api/registration/password-reset/request/route.ts",
  "src/app/api/registration/password-reset/route.ts",
  "src/app/api/registration/resend/route.ts",
  "src/app/api/registration/start/route.ts",
  "src/app/api/v1/training/stepper-reconciliation/confirm/route.ts",
  "src/app/api/v1/workouts/[id]/stepper-diagnostic/route.ts",
];

// Route handlers must not import repositories beyond this recorded set.
const KNOWN_ROUTES_IMPORTING_REPOSITORIES: string[] = [
  "src/app/api/forecast/action/route.ts",
  "src/app/api/forecast/route.ts",
  "src/app/api/v1/dashboard/route.ts",
  "src/app/api/v1/days/[date]/route.ts",
  "src/app/api/v1/days/route.ts",
  "src/app/api/v1/health/sync/route.ts",
  "src/app/api/v1/heart-rate/route.ts",
  "src/app/api/v1/history/chart/route.ts",
  "src/app/api/v1/history/route.ts",
  "src/app/api/v1/profile/body-composition-reference-measurements/route.ts",
  "src/app/api/v1/profile/route.ts",
  "src/app/api/v1/profile/stepper-equipment/route.ts",
  "src/app/api/v1/sleep/route.ts",
  "src/app/api/v1/training/body-map/analytics/route.ts",
  "src/app/api/v1/training/stepper-create-operations/[operationId]/route.ts",
  "src/app/api/v1/training/stepper-workouts/[id]/route.ts",
  "src/app/api/v1/training/stepper-workouts/route.ts",
  "src/app/api/v1/work-intervals/[id]/route.ts",
  "src/app/api/v1/work-intervals/route.ts",
  "src/app/api/v1/workouts/[id]/stepper-diagnostic/route.ts",
];

// Runtime import cycles. Type-only imports are excluded.
const KNOWN_IMPORT_CYCLES: string[] = [
  "src/model/activity/experimental-stepper-active-energy-v1.ts <-> src/model/activity/stepper-hr-aware-active-energy-v1.ts <-> src/model/activity/workout-energy.ts",
  "src/modules/model-episodes/model-episode.repository.ts <-> src/modules/training/session-mass-reference.ts",
];

// Files at or above LINE_LIMIT lines may not grow beyond their recorded size.
const RECORDED_LINE_COUNTS: Record<string, number> = {
  "src/app/training/sessions/[id]/edit/session-edit-client.tsx": 1622,
  "src/app/training/sessions/[id]/session-client.tsx": 2243,
  "src/app/training/training-exercise-pane.tsx": 1230,
  "src/components/body-map/body-map-experience.tsx": 1444,
  "src/model/personalization-calibration.ts": 1039,
  "src/model/physiology-v7/measurement-role-v7.ts": 1165,
  "src/modules/model-episodes/model-episode.repository.ts": 1336,
  "src/modules/training/body-map-training-analytics-v1.ts": 1144,
  "src/modules/training/exercise-anatomy-mapping-v1.ts": 1031,
  "src/modules/training/load-accounting-v1.ts": 1516,
  "src/modules/training/training-refresh-worker.ts": 1114,
  "src/modules/training/training.repository.ts": 4222,
  "src/modules/training/training.service.ts": 1875,
};

interface ImportEdge {
  specifier: string;
  typeOnly: boolean;
  target: string | null;
}

interface SourceModule {
  path: string;
  lines: number;
  imports: ImportEdge[];
}

function toPosix(filePath: string): string {
  return filePath.split(path.sep).join("/");
}

function listSourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const absolute = path.join(directory, entry.name);
    if (entry.isDirectory()) return listSourceFiles(absolute);
    const isSource = /\.(?:ts|tsx)$/.test(entry.name) && !entry.name.endsWith(".d.ts");
    return entry.isFile() && isSource ? [absolute] : [];
  });
}

function isFile(candidate: string): boolean {
  try {
    return statSync(candidate).isFile();
  } catch {
    return false;
  }
}

const RESOLUTION_SUFFIXES = ["", ".ts", ".tsx", "/index.ts", "/index.tsx"];

function resolveSpecifier(specifier: string, fromAbsolute: string): string | null {
  let base: string;
  if (specifier.startsWith("@/")) {
    base = path.join(REPO_ROOT, SOURCE_DIRECTORY, specifier.slice(2));
  } else if (specifier.startsWith(".")) {
    base = path.resolve(path.dirname(fromAbsolute), specifier);
  } else {
    return null;
  }
  base = base.replace(/\.(?:[cm]?js|jsx)$/, "");
  for (const suffix of RESOLUTION_SUFFIXES) {
    const candidate = base + suffix;
    if (isFile(candidate)) return toPosix(path.relative(REPO_ROOT, candidate));
  }
  return null;
}

function collectImports(sourceFile: ts.SourceFile): Array<{ specifier: string; typeOnly: boolean }> {
  const found: Array<{ specifier: string; typeOnly: boolean }> = [];
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      found.push({ specifier: node.moduleSpecifier.text, typeOnly: node.importClause?.isTypeOnly === true });
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      found.push({ specifier: node.moduleSpecifier.text, typeOnly: node.isTypeOnly });
    } else if (
      ts.isImportTypeNode(node) &&
      ts.isLiteralTypeNode(node.argument) &&
      ts.isStringLiteralLike(node.argument.literal)
    ) {
      found.push({ specifier: node.argument.literal.text, typeOnly: true });
    } else if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === "require")) &&
      node.arguments[0] &&
      ts.isStringLiteralLike(node.arguments[0])
    ) {
      found.push({ specifier: node.arguments[0].text, typeOnly: false });
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return found;
}

let cachedModules: Map<string, SourceModule> | undefined;

function sourceModules(): Map<string, SourceModule> {
  if (cachedModules) return cachedModules;
  const modules = new Map<string, SourceModule>();
  for (const absolute of listSourceFiles(path.join(REPO_ROOT, SOURCE_DIRECTORY))) {
    const text = readFileSync(absolute, "utf8");
    const sourceFile = ts.createSourceFile(absolute, text, ts.ScriptTarget.Latest, true);
    const relative = toPosix(path.relative(REPO_ROOT, absolute));
    const imports = collectImports(sourceFile).map((found) => ({
      specifier: found.specifier,
      typeOnly: found.typeOnly,
      target: resolveSpecifier(found.specifier, absolute),
    }));
    modules.set(relative, { path: relative, lines: text.split("\n").length - 1, imports });
  }
  cachedModules = modules;
  return modules;
}

function isPrismaImport(edge: ImportEdge): boolean {
  return (
    edge.specifier === "@prisma/client" ||
    edge.specifier.startsWith("@prisma/client/") ||
    edge.specifier === "@/lib/db" ||
    edge.specifier.startsWith("@/lib/db/") ||
    (edge.target?.startsWith("src/lib/db/") ?? false)
  );
}

function isAppImport(edge: ImportEdge): boolean {
  return edge.target?.startsWith("src/app/") ?? false;
}

function isRepositoryTarget(target: string | null): boolean {
  return target !== null && /\/[^/]+\.repository\.(?:ts|tsx)$/.test(target);
}

function featureOf(modulePath: string): string | null {
  const match = /^src\/modules\/([^/]+)\//.exec(modulePath);
  return match ? match[1] : null;
}

function isRouteFile(modulePath: string): boolean {
  return /^src\/app\/api\/.+\/route\.ts$/.test(modulePath);
}

function findCycles(graph: Map<string, string[]>): string[] {
  let counter = 0;
  const order = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: string[] = [];
  const onStack = new Set<string>();
  const cycles: string[] = [];

  const connect = (node: string): void => {
    order.set(node, counter);
    low.set(node, counter);
    counter += 1;
    stack.push(node);
    onStack.add(node);
    const successors = graph.get(node) ?? [];
    for (const next of successors) {
      if (!order.has(next)) {
        connect(next);
        low.set(node, Math.min(low.get(node) ?? 0, low.get(next) ?? 0));
      } else if (onStack.has(next)) {
        low.set(node, Math.min(low.get(node) ?? 0, order.get(next) ?? 0));
      }
    }
    if (low.get(node) !== order.get(node)) return;
    const component: string[] = [];
    let member: string | undefined;
    do {
      member = stack.pop();
      if (member === undefined) break;
      onStack.delete(member);
      component.push(member);
    } while (member !== node);
    if (component.length > 1 || successors.includes(node)) {
      cycles.push(component.sort().join(" <-> "));
    }
  };

  for (const node of graph.keys()) {
    if (!order.has(node)) connect(node);
  }
  return cycles.sort();
}

function findRuntimeCycles(modules: Map<string, SourceModule>): string[] {
  const graph = new Map<string, string[]>();
  for (const sourceFile of modules.values()) {
    const successors = sourceFile.imports
      .filter((edge) => !edge.typeOnly && edge.target !== null && modules.has(edge.target))
      .map((edge) => edge.target as string);
    graph.set(sourceFile.path, [...new Set(successors)]);
  }
  return findCycles(graph);
}

describe("module boundary architecture", { timeout: 60_000 }, () => {
  it("keeps src/model free of Prisma, App Router, and repository imports", () => {
    const violations = [...sourceModules().values()]
      .filter((module) => module.path.startsWith("src/model/"))
      .flatMap((module) =>
        module.imports
          .filter((edge) => isPrismaImport(edge) || isAppImport(edge) || isRepositoryTarget(edge.target))
          .map((edge) => `${module.path} -> ${edge.specifier}`),
      )
      .sort();

    expect(violations).toEqual([...KNOWN_MODEL_BOUNDARY_DEBT].sort());
  });

  it("keeps feature modules from importing another feature's repository", () => {
    const violations = [...sourceModules().values()]
      .filter((module) => featureOf(module.path) !== null)
      .flatMap((module) =>
        module.imports
          .filter((edge) => {
            const targetFeature = featureOf(edge.target ?? "");
            return (
              isRepositoryTarget(edge.target) &&
              targetFeature !== null &&
              targetFeature !== featureOf(module.path)
            );
          })
          .map((edge) => `${module.path} -> ${edge.target}`),
      )
      .sort();

    expect(violations).toEqual([...KNOWN_CROSS_FEATURE_REPOSITORY_IMPORTS].sort());
  });

  it("keeps components free of App Router, Prisma, and repository imports", () => {
    const violations = [...sourceModules().values()]
      .filter((module) => module.path.startsWith("src/components/"))
      .flatMap((module) =>
        module.imports
          .filter((edge) => isPrismaImport(edge) || isAppImport(edge) || isRepositoryTarget(edge.target))
          .map((edge) => `${module.path} -> ${edge.specifier}`),
      )
      .sort();

    expect(violations).toEqual([]);
  });

  it("keeps route handlers free of direct Prisma imports beyond the recorded set", () => {
    const routes = [...sourceModules().values()]
      .filter((module) => isRouteFile(module.path))
      .filter((module) => module.imports.some(isPrismaImport))
      .map((module) => module.path)
      .sort();

    expect(routes).toEqual([...KNOWN_ROUTES_IMPORTING_PRISMA].sort());
  });

  it("does not add route handlers that import repositories beyond the recorded set", () => {
    const routes = [...sourceModules().values()]
      .filter((module) => isRouteFile(module.path))
      .filter((module) => module.imports.some((edge) => isRepositoryTarget(edge.target)))
      .map((module) => module.path)
      .sort();

    expect(routes).toEqual([...KNOWN_ROUTES_IMPORTING_REPOSITORIES].sort());
  });

  it("keeps the runtime import graph free of cycles beyond the recorded ones", () => {
    expect(findRuntimeCycles(sourceModules())).toEqual([...KNOWN_IMPORT_CYCLES].sort());
  });

  it("does not grow files at or above the line limit beyond their recorded size", () => {
    const violations = [...sourceModules().values()]
      .filter((module) => module.lines >= LINE_LIMIT)
      .filter((module) => {
        const recorded = RECORDED_LINE_COUNTS[module.path];
        return recorded === undefined || module.lines > recorded;
      })
      .map((module) => `${module.path}: ${module.lines}`)
      .sort();

    expect(violations).toEqual([]);
  });
});

describe("release footprint", () => {
  it("does not add GitHub workflows beyond the recorded count", () => {
    const workflows = readdirSync(path.join(REPO_ROOT, ".github/workflows")).filter((name) =>
      /\.ya?ml$/.test(name),
    );

    expect(workflows.length).toBeLessThanOrEqual(RECORDED_WORKFLOW_COUNT);
  });
});

describe("module boundary checker", () => {
  it("finds multi-file cycles and self-loops", () => {
    const graph = new Map<string, string[]>([
      ["a", ["b"]],
      ["b", ["a"]],
      ["c", ["a"]],
      ["d", ["d"]],
    ]);
    expect(findCycles(graph)).toEqual(["a <-> b", "d"]);
  });
});
