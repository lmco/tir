import { tmpdir } from "node:os";
import * as fs from "fs";
import * as path from "path";
import formidable from "formidable";
import { importCciList, verifyCciList } from "~/server/utils/cci";
import { createProgressStreamer } from "~/server/utils/progressBar";
import { requireAdmin } from "~/server/utils/permissionCheck";

export default defineEventHandler(async (event: H3Event) => {
  await requireAdmin(event);
  const res = event.node.res;

  res.setHeader("Content-Type", "application/json");
  res.setHeader("Transfer-Encoding", "chunked");
  res.setHeader("Connection", "keep-alive");

  const streamer = createProgressStreamer(res);

  const uploadDir = await fs.promises.mkdtemp(path.join(tmpdir(), "tir-cci-"));
  try {
    const form = formidable({ uploadDir, maxFileSize: 50 * 1024 * 1024 });
    const [, files] = await form.parse(event.node.req);
    const file = files.file?.[0];

    if (!file || !file.filepath || path.extname(file.originalFilename ?? "") !== ".xml") {
      streamer.error("Unsupported file type.");
      return;
    }

    const fileBuffer = await fs.promises.readFile(file.filepath);

    streamer.status("Verifying XML...");
    const verify = verifyCciList(fileBuffer);

    if (verify.error) {
      streamer.error("Schema validation failed.");
      return;
    }

    const result = await importCciList(fileBuffer.toString("utf-8"), streamer);

    if (!result.success) {
      streamer.error(result.error ?? "Import failed.");
      return;
    }

    streamer.status("Completed import.");
    streamer.complete();
  } catch (error) {
    if (!res.headersSent) throw error;
    logger.error({ service: "CCI", message: String(error) });
    streamer.error("Import failed.");
  } finally {
    if (res.headersSent) streamer.finish();
    await fs.promises.rm(uploadDir, { recursive: true, force: true });
  }
});
