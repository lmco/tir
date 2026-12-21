import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, test } from "vitest";

import { exportRouteRules } from "../../../server/utils/exportRouteRules";

const API_DIR = path.resolve(__dirname, "../../../server/api");

// server/api/boundaries/[boundaryId]/exports/nessus.get.ts -> /api/boundaries/1/exports/nessus
function routeOf(file: string): string {
  const relative = path.relative(API_DIR, file).split(path.sep).join("/");
  return (
    "/api/" +
    relative
      .replace(/\.(get|post|put|patch|delete)\.ts$/, "")
      .replace(/\.ts$/, "")
      .replace(/\[[^\]]+\]/g, "1")
      .replace(/\/index$/, "")
  );
}

// Supports the pattern forms the rules use: a literal path, a `:name` segment
// and a trailing `/**`.
function matches(pattern: string, route: string): boolean {
  const source = pattern
    .split("/")
    .map((segment) => {
      if (segment === "**") return ".*";
      if (segment.startsWith(":")) return "[^/]+";
      return segment.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    })
    .join("/");
  return new RegExp(`^${source}$`).test(route);
}

function handlerFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return handlerFiles(full);
    return entry.name.endsWith(".ts") ? [full] : [];
  });
}

const downloadRoutes = handlerFiles(API_DIR)
  .filter((file) => readFileSync(file, "utf8").includes("Content-Disposition"))
  .map(routeOf)
  .sort();

describe("exportRouteRules", () => {
  test("every rule sets Cache-Control: no-store", () => {
    for (const rule of Object.values(exportRouteRules)) {
      expect(rule.headers["Cache-Control"]).toBe("no-store");
    }
  });

  test("finds the download handlers", () => {
    expect(downloadRoutes).toContain("/api/export/sw");
    expect(downloadRoutes).toContain("/api/boundaries/ppsm");
    expect(downloadRoutes).toContain("/api/boundaries/1/exports/nessus");
  });

  test.each(downloadRoutes)("%s is covered by a no-store rule", (route) => {
    const covered = Object.keys(exportRouteRules).some((pattern) => matches(pattern, route));
    expect(covered).toBe(true);
  });

  test("leaves other API routes alone", () => {
    for (const route of ["/api/boundaries", "/api/boundaries/summary", "/api/boundaries/1/users"]) {
      const covered = Object.keys(exportRouteRules).some((pattern) => matches(pattern, route));
      expect(covered).toBe(false);
    }
  });
});
