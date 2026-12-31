import { describe, expect, test } from "vitest";

import { recentImportedLibraries } from "../../utils/dashboardLibraries";

describe("recentImportedLibraries", () => {
  test("returns the newest imported libraries first", () => {
    const libraries = [
      { id: 1, filename: "old.zip", importedDate: "2026-01-01T00:00:00.000Z" },
      { id: 3, filename: "newest.zip", importedDate: "2026-12-01T00:00:00.000Z" },
      { id: 2, filename: "middle.zip", importedDate: "2026-06-01T00:00:00.000Z" },
    ];

    expect(recentImportedLibraries(libraries, 2).map((library) => library.filename)).toEqual([
      "newest.zip",
      "middle.zip",
    ]);
  });

  test("falls back to libraryDate when importedDate is missing", () => {
    const libraries = [
      { id: 1, filename: "dated.zip", libraryDate: "2026-09-01" },
      { id: 2, filename: "later.zip", importedDate: "2026-10-01T00:00:00.000Z" },
    ];

    expect(recentImportedLibraries(libraries).map((library) => library.filename)).toEqual([
      "later.zip",
      "dated.zip",
    ]);
  });

  test("leaves out libraries whose import has not finished", () => {
    const libraries = [
      {
        id: 1,
        filename: "done.zip",
        importedDate: "2026-10-01T00:00:00.000Z",
        libraryDate: "2026-09-01",
      },
      { id: 2, filename: "pending.zip", importedDate: null, libraryDate: "2026-12-01" },
    ];

    expect(recentImportedLibraries(libraries).map((library) => library.filename)).toEqual([
      "done.zip",
    ]);
  });

  test("returns an empty list when nothing has been imported", () => {
    expect(recentImportedLibraries(null)).toEqual([]);
    expect(recentImportedLibraries([])).toEqual([]);
  });
});
