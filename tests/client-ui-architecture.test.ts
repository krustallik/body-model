import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const CLIENT_SOURCE_ROOT = "src";

function listSourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) return listSourceFiles(file);
    return entry.isFile() && /\.(?:ts|tsx)$/.test(entry.name) ? [file] : [];
  });
}

function isClientModule(sourceFile: ts.SourceFile): boolean {
  let hasUseClientDirective = false;
  for (const statement of sourceFile.statements) {
    if (
      !ts.isExpressionStatement(statement) ||
      !ts.isStringLiteral(statement.expression)
    ) {
      break;
    }
    if (statement.expression.text === "use client") hasUseClientDirective = true;
  }
  return hasUseClientDirective;
}

function hasClientDirective(text: string): boolean {
  const scanner = ts.createScanner(
    ts.ScriptTarget.Latest,
    true,
    ts.LanguageVariant.Standard,
    text,
  );
  let token = scanner.scan();
  while (token === ts.SyntaxKind.StringLiteral) {
    if (scanner.getTokenValue() === "use client") return true;

    const end = scanner.getTextPos();
    token = scanner.scan();
    if (token === ts.SyntaxKind.SemicolonToken) {
      token = scanner.scan();
    } else if (
      token !== ts.SyntaxKind.StringLiteral ||
      !/[\r\n\u2028\u2029]/.test(text.slice(end, scanner.getTokenPos()))
    ) {
      return false;
    }
  }
  return false;
}

function isPersistenceModule(specifier: string): boolean {
  const normalized = specifier.replaceAll("\\", "/");
  return (
    normalized === "@prisma/client" ||
    normalized.startsWith("@prisma/client/") ||
    normalized === "@/lib/db" ||
    normalized.startsWith("@/lib/db/") ||
    /(?:^|\/)db\/prisma(?:$|\/)/.test(normalized) ||
    /(?:^|\/)[^/]*\.repository(?:\.[cm]?[jt]sx?)?(?:$|\/)/.test(normalized) ||
    /(?:^|\/)repository(?:$|\/)/.test(normalized)
  );
}

function findPersistenceImports(sourceFile: ts.SourceFile): string[] {
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      const moduleSpecifier = node.moduleSpecifier;
      if (
        moduleSpecifier &&
        ts.isStringLiteral(moduleSpecifier) &&
        isPersistenceModule(moduleSpecifier.text)
      ) {
        found.push(moduleSpecifier.text);
      }
    }

    if (
      ts.isImportTypeNode(node) &&
      ts.isLiteralTypeNode(node.argument) &&
      ts.isStringLiteralLike(node.argument.literal) &&
      isPersistenceModule(node.argument.literal.text)
    ) {
      found.push(node.argument.literal.text);
    }

    if (ts.isCallExpression(node)) {
      const isDynamicImport = node.expression.kind === ts.SyntaxKind.ImportKeyword;
      const isRequire =
        ts.isIdentifier(node.expression) && node.expression.text === "require";
      const argument = node.arguments[0];
      if (
        (isDynamicImport || isRequire) &&
        argument &&
        ts.isStringLiteralLike(argument) &&
        isPersistenceModule(argument.text)
      ) {
        found.push(argument.text);
      }
    }

    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return found;
}

function createSourceFile(fileName: string, text: string): ts.SourceFile {
  return ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true);
}

describe("client UI architecture", () => {
  it("keeps client modules from importing Prisma or repository modules", () => {
    const root = path.join(process.cwd(), CLIENT_SOURCE_ROOT);
    const violations = listSourceFiles(root).flatMap((file) => {
      const text = readFileSync(file, "utf8");
      if (!hasClientDirective(text)) return [];
      const source = createSourceFile(file, text);
      return isClientModule(source)
        ? findPersistenceImports(source).map((specifier) => ({
            file: path.relative(process.cwd(), file),
            specifier,
          }))
        : [];
    });

    expect(violations).toEqual([]);
  });

  it("recognizes Prisma and repository dependencies in client source", () => {
    const fixture = createSourceFile(
      "client-fixture.tsx",
      [
        '"use strict";',
        '"use client";',
        'import type { Row } from "../../modules/training/workout.repository.ts";',
        'type RepositoryRow = import("@/modules/profile/profile.repository").ProfileRow;',
        'import { prisma } from "@/lib/db/prisma";',
        'import { PrismaClient } from "@prisma/client";',
        'const load = () => import("@/modules/profile/profile.repository");',
        'const loadFromTemplate = () => import(`@/modules/profile/profile.repository`);',
        'const loadWithRequireTemplate = require(`@/modules/training/workout.repository`);',
      ].join("\n"),
    );

    expect(isClientModule(fixture)).toBe(true);
    expect(hasClientDirective(fixture.text)).toBe(true);
    expect(findPersistenceImports(fixture)).toEqual([
      "../../modules/training/workout.repository.ts",
      "@/modules/profile/profile.repository",
      "@/lib/db/prisma",
      "@prisma/client",
      "@/modules/profile/profile.repository",
      "@/modules/profile/profile.repository",
      "@/modules/training/workout.repository",
    ]);
  });

  it("prefilters only directive-prologue client modules", () => {
    expect(hasClientDirective('"use strict";\n/* comment */\n"use client";')).toBe(
      true,
    );
    expect(hasClientDirective('"use \\x63lient";')).toBe(true);
    expect(hasClientDirective('run();\n"use client";')).toBe(false);
    expect(hasClientDirective('( "use client" );')).toBe(false);
  });
});
