const segments = (relativePath: string): string[] =>
  relativePath.split(/[\\/]/).filter((part) => part && part !== "." && part !== "..");

export const isEvaluateStigLog = (relativePath: string): boolean =>
  segments(relativePath).at(-1)?.toLowerCase() === "evaluate-stig.log";

export const currentResultFilter = (pathsInSameUpload: string[]) => {
  const runFolders = new Set(
    pathsInSameUpload
      .filter(isEvaluateStigLog)
      .map((logPath) => segments(logPath).slice(0, -1).join("/")),
  );

  return (relativePath: string): boolean => {
    const parts = segments(relativePath);
    const foldersBelow = (depth: number) =>
      parts.slice(depth, -1).map((part) => part.toLowerCase());
    const runFolderDepths = parts
      .map((_, depth) => depth)
      .filter((depth) => runFolders.has(parts.slice(0, depth).join("/")));

    if (!runFolderDepths.length) return true;

    return (
      foldersBelow(runFolderDepths.at(-1)!).includes("checklist") &&
      !foldersBelow(runFolderDepths[0]).includes("previous")
    );
  };
};

export const systemFolder = (relativePath: string): { name?: string; logicalPath: string } => {
  const parts = segments(relativePath);
  const checklistIndex = parts.findLastIndex((part) => part.toLowerCase() === "checklist");
  const hasFolderAboveChecklist = checklistIndex > 0;
  const hasRunFolder = checklistIndex < 0 && parts.length >= 3;
  const folderIndex = hasFolderAboveChecklist ? checklistIndex - 1 : hasRunFolder ? 1 : 0;

  return {
    name: parts.length <= 1 || folderIndex === checklistIndex ? undefined : parts[folderIndex],
    logicalPath: parts.slice(0, folderIndex + 1).join("/"),
  };
};
