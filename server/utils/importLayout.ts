type UploadedPath = { relativePath: string };

const segments = (relativePath: string): string[] =>
  relativePath.split(/[\\/]/).filter((part) => part && part !== "." && part !== "..");

const hasSegment = (relativePath: string, name: string): boolean =>
  segments(relativePath).some((part) => part.toLowerCase() === name);

export const isEvaluateStigLog = (relativePath: string): boolean =>
  segments(relativePath).at(-1)?.toLowerCase() === "evaluate-stig.log";

const isEvaluateStigChecklist = (relativePath: string): boolean =>
  hasSegment(relativePath, "checklist");

const isPreviousRun = (relativePath: string): boolean => hasSegment(relativePath, "previous");

export const currentResultFiles = <T extends UploadedPath>(
  files: T[],
  isEvaluateStigRun: boolean,
): T[] => {
  if (!isEvaluateStigRun) {
    return files;
  }
  return files.filter(
    (file) => isEvaluateStigChecklist(file.relativePath) && !isPreviousRun(file.relativePath),
  );
};

export const systemFolder = (relativePath: string): { name?: string; logicalPath: string } => {
  const parts = segments(relativePath);
  const checklistIndex = parts.findIndex((part) => part.toLowerCase() === "checklist");
  const folderIndex = checklistIndex > 0 ? checklistIndex - 1 : parts.length >= 3 ? 1 : 0;

  return {
    name: parts.length <= 1 || folderIndex === checklistIndex ? undefined : parts[folderIndex],
    logicalPath: parts.slice(0, folderIndex + 1).join("/"),
  };
};
