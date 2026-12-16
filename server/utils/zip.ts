import * as fs from "fs";
import * as path from "path";
import { pipeline } from "node:stream/promises";
import { ZipFile } from "yazl";

export function zipDirectoryContents(sourceDir: string, outputFile: string): Promise<void> {
  const zip = new ZipFile();
  const output = zip.outputStream;
  const completion = pipeline(output, fs.createWriteStream(outputFile));
  zip.on("error", (error) => output.destroy(error));

  try {
    addFolderToZip(zip, sourceDir, "");
    zip.end();
  } catch (error) {
    output.destroy(error as Error);
  }

  return completion;
}

function addFolderToZip(zip: ZipFile, folderPath: string, zipPath: string) {
  for (const file of fs.readdirSync(folderPath)) {
    const fullPath = path.join(folderPath, file);
    const entryPath = path.posix.join(zipPath, file);
    if (fs.statSync(fullPath).isDirectory()) {
      addFolderToZip(zip, fullPath, entryPath);
    } else {
      zip.addFile(fullPath, entryPath);
    }
  }
}
