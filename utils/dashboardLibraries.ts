export type DashboardLibrary = {
  id: number;
  filename: string;
  importedDate?: string | null;
  libraryDate?: string | null;
};

const libraryInstant = (library: DashboardLibrary): number => {
  const imported = Date.parse(library.importedDate ?? "");
  if (!Number.isNaN(imported)) return imported;
  const libraryDate = Date.parse(library.libraryDate ?? "");
  return Number.isNaN(libraryDate) ? 0 : libraryDate;
};

export function recentImportedLibraries<T extends DashboardLibrary>(
  libraries: T[] | null | undefined,
  limit = 3,
): T[] {
  if (!libraries?.length) return [];

  return libraries
    .filter((library) => library.importedDate !== null)
    .sort((left, right) => libraryInstant(right) - libraryInstant(left) || right.id - left.id)
    .slice(0, limit);
}
