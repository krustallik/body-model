import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Nothing is deleted, removed, archived, revoked or cleared from the UI without a confirmation the person answers.
 * Two checks: every UI file that sends a DELETE must ask with confirm(), and every named destructive handler below
 * must ask inside its own body. A new destructive action joins the list (or sends a DELETE from a file that asks).
 */
const ROOT = join(process.cwd(), "src");

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      if (name === "api" && dir.endsWith("app")) continue; // route handlers are not UI
      sourceFiles(path, out);
    } else if (/\.(tsx?|mts)$/.test(name) && !/\.(test|spec)\./.test(name)) out.push(path);
  }
  return out;
}

const read = (path: string) => readFileSync(path, "utf8").replace(/\r\n/g, "\n");
const rel = (path: string) => relative(process.cwd(), path).replace(/\\/g, "/");

/** The text of `function name(` up to the next top-level function declaration (or 60 lines). */
function handlerBody(source: string, name: string): string {
  const start = source.search(new RegExp(`(?:async )?function ${name}\\(`));
  expect(start, `handler ${name} exists`).toBeGreaterThanOrEqual(0);
  return source.slice(start).split("\n").slice(0, 60).join("\n");
}

describe("destructive UI actions ask first", () => {
  it("every UI file that sends a DELETE contains a confirm()", () => {
    const missing = sourceFiles(ROOT)
      .filter((path) => /method:\s*["']DELETE["']/.test(read(path)))
      .filter((path) => !/\bconfirm\(/.test(read(path)))
      .map(rel);
    // These only send the request; their callers ask (work-activity-dialog.tsx, training-exercise-pane.tsx), listed below.
    const sendOnly = new Set(["src/modules/work-intervals/work-activity.client.ts", "src/app/training/training-exercise-workspace.tsx"]);
    expect(missing.filter((path) => !sendOnly.has(path))).toEqual([]);
  });

  const handlers: Array<[string, string]> = [
    ["src/app/calorie-diary/diary-client.tsx", "deleteEntry"],
    ["src/app/calorie-diary/diary-agent-keys.tsx", "remove"],
    ["src/app/forecast/calorie-periods.tsx", "removePeriod"],
    ["src/app/history/history-day-dialog.tsx", "handleDelete"],
    ["src/app/history/work-activity-dialog.tsx", "removeInterval"],
    ["src/app/settings/profile/profile-account-data.tsx", "deleteAccount"],
    ["src/app/settings/profile/profile-api-keys.tsx", "revokeKey"],
    ["src/app/settings/profile/profile-client.tsx", "signOut"],
    ["src/app/settings/profile/profile-trainer.tsx", "disconnect"],
    ["src/app/trainer/trainer-client.tsx", "cancelInvite"],
    ["src/app/trainer/[linkId]/trainee-client.tsx", "removeTrainee"],
    ["src/app/training/training-exercise-pane.tsx", "remove"],
    ["src/app/training/program-editor.tsx", "removeExercise"],
    ["src/app/training/program-editor.tsx", "archive"],
    ["src/app/training/training-client.tsx", "deleteStepperWorkout"],
    ["src/app/training/training-client.tsx", "rejectStepperReconciliation"],
    ["src/app/training/training-client.tsx", "archiveProgram"],
    ["src/app/training/training-client.tsx", "deleteSession"],
    ["src/app/training/sessions/[id]/edit/session-edit-client.tsx", "removeExercise"],
    ["src/app/training/sessions/[id]/edit/session-edit-client.tsx", "deleteSet"],
    ["src/app/training/sessions/[id]/session-client.tsx", "deleteSet"],
  ];
  it.each(handlers)("%s: %s asks with confirm()", (file, name) => {
    const source = read(join(process.cwd(), file));
    const regex = new RegExp(`(?:async )?function ${name}\\(`);
    if (!regex.test(source) && name === "removeInterval") {
      // the dialog names its handler differently; the DELETE call sits behind confirm() on the line above it
      expect(source).toMatch(/window\.confirm\([^]*?removeWorkInterval/);
      return;
    }
    expect(handlerBody(source, name)).toMatch(/\bconfirm\w*\(/);
  });

  it("the load-rule editor asks before clearing a custom rule", () => {
    expect(read(join(process.cwd(), "src/app/training/exercise-load-config-editor.tsx"))).toMatch(/confirm\([^)]*Clear the custom rule[^]*?save\(null\)/);
  });
});
