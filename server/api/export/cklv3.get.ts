import { ZipFile } from "yazl";
import { System, Boundary } from "../../../db/models";
import { convertToCKL3 } from "../../utils/checklist_v3";

const safeName = (name: string, fallback: string) =>
  String(name || fallback)
    .replace(/[\\/:\x00-\x1f\x7f]/g, "_")
    .replace(/\.\./g, "_");

const uniqueZipEntry = (used: Set<string>, folder: string, file: string) => {
  let entry = `${folder}/${file}.cklb`;
  let suffix = 2;
  while (used.has(entry)) {
    entry = `${folder}/${file}-${suffix}.cklb`;
    suffix++;
  }
  used.add(entry);
  return entry;
};

export default defineEventHandler(async (event) => {
  const query = await getQuery(event);
  const groupValue = query.groupValue === "system" ? "system" : "host";
  const checkResult = await userCheck(event, undefined, query.BoundaryId?.toString(), undefined);
  // Use query params to endpoint:
  //       singlestig   (true/false)
  //       boundary     (number)
  //       IgnoreOverrides (true/false)

  const ignoreOverrides = query.IgnoreOverrides === "true";

  if (checkResult.BoundaryRoleId) {
    const boundary = await Boundary.findByPk(query.BoundaryId as number);

    if (!boundary) {
      throw createError({
        statusCode: 404,
        statusMessage: "Boundary not found.",
      });
    }
    const system = await System.findAll({ where: { BoundaryId: query.BoundaryId as number } });
    // Get Checklist Array
    const checklists = await convertToCKL3(
      system,
      query.SingleStigPerCkl as string,
      ignoreOverrides,
    );

    // Zip and return checklist array for boundary X
    const zip = new ZipFile();
    const usedEntries = new Set<string>();
    for (const ckl of checklists) {
      const pretty = JSON.stringify(ckl);
      // using ckl.target_data.host_name / as folder containing each file to be zipped
      const folderName =
        groupValue === "host"
          ? ckl.target_data.host_name || ckl.target_data.tir_name
          : ckl.target_data.tir_name;

      const safeFolderName = safeName(folderName, "system");
      const safeFileName = safeName(ckl.title, "checklist");

      zip.addBuffer(
        Buffer.from(pretty, "utf8"),
        uniqueZipEntry(usedEntries, safeFolderName, safeFileName),
      );
    }
    event.node.res.setHeader("Content-Type", "application/zip");
    const filename = `${boundary.name}-ChecklistsV3.zip`;

    setResponseHeader(event, "Cache-Control", "no-store");
    event.node.res.setHeader(
      "Content-Disposition",
      `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`,
    );

    const result = new Promise<void>((resolve, reject) => {
      let settled = false;

      const done = (error?: Error) => {
        if (settled) return;
        settled = true;

        if (error) reject(error);
        else resolve();
      };

      event.node.res.once("finish", () => done());

      event.node.res.once("close", () => {
        if (!event.node.res.writableFinished) {
          done(new Error("Checklist download closed"));
        }
      });

      event.node.res.once("error", done);

      zip.outputStream.once("error", (error) => {
        event.node.res.destroy(error);
        done(error);
      });
    });

    zip.outputStream.pipe(event.node.res);
    zip.end();

    return await result;
  } else {
    throw createError({
      statusCode: 403,
      statusMessage: "Insufficient Permissions.",
    });
  }
});
