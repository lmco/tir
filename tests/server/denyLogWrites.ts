import fs from "node:fs";
import path from "node:path";
import { vi } from "vitest";

// Windows chmod cannot deny directory writes. Fail only the test log's async open.
export function denyLogWrites(folder: string) {
  if (process.platform !== "win32") {
    fs.chmodSync(folder, 0o555);
    return () => fs.chmodSync(folder, 0o755);
  }
  const open = fs.open;
  const spy = vi.spyOn(fs, "open").mockImplementation(((file: fs.PathLike, ...args: any[]) => {
    if (typeof file === "string" && path.dirname(file) === folder && path.basename(file).startsWith("tir-")) {
      const error = Object.assign(new Error("EACCES: permission denied, open '" + file + "'"), { code: "EACCES" });
      process.nextTick(args.at(-1), error);
      return;
    }
    Reflect.apply(open, fs, [file, ...args]);
  }) as typeof fs.open);
  return () => spy.mockRestore();
}
