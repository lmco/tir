import { Readable } from "node:stream";
import { sendStream } from "h3";
import { generateFindings } from "../../utils/excelExport/findingsSheet";
import { generateRmfFindings } from "../../utils/excelExport/rmfFindingsSheet";
import { Boundary, BoundaryInterface } from "~/db/models";

export default defineEventHandler(async (event) => {
  const body = await readBody(event);
  const checkResult = await userCheck(event, undefined, body.BoundaryId, undefined);
  if (!checkResult.BoundaryRoleId) {
    throw createError({
      statusCode: 401,
      statusMessage: "Insufficient Permissions.",
    });
  }
  if (!Array.isArray(body.filterStatus)) {
    throw createError({
      statusCode: 400,
      statusMessage: "filterStatus must be a list of statuses.",
    });
  }

  const boundary = (await Boundary.findByPk(body.BoundaryId)) as BoundaryInterface;
  const findingsWorkBook = body.filterStatus.includes("RMF")
    ? await generateRmfFindings(body.BoundaryId, body.stigMappedOnly !== false)
    : await generateFindings(body.BoundaryId, body.filterStatus);

  const buffer = await findingsWorkBook.xlsx.writeBuffer();
  const stream = new Readable();
  stream.push(buffer);
  stream.push(null);

  setResponseHeader(event, "Cache-Control", "no-store");
  setResponseHeader(event, "Content-Disposition", 'attachment; filename="Findings.txt"');
  setResponseHeader(event, "Content-Type", "application/octet-stream");
  logger.info({
    service: "Boundary",
    message: `${checkResult.user?.email} Downloaded Findings for: ${boundary.name}`,
  });
  return sendStream(event, stream);
});
