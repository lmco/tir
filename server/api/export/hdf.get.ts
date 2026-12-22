import { convertToHDF } from "../../utils/hdf";

export default defineEventHandler(async (event) => {
  const raw = getQuery(event).BoundaryId;
  // Digits only, so values such as 2e1 or 0x10 are not read as a different boundary.
  const boundaryId = typeof raw === "string" && /^\d+$/.test(raw) ? Number(raw) : null;

  const checkResult = await userCheck(event, undefined, boundaryId ?? undefined, undefined);

  if (boundaryId === null) {
    throw createError({ statusCode: 400, statusMessage: "A valid BoundaryId is required." });
  }
  if (!checkResult.BoundaryRoleId) {
    throw createError({ statusCode: 401, statusMessage: "Insufficient Permissions." });
  }

  const hdf = await convertToHDF(boundaryId);
  if (!hdf) {
    throw createError({ statusCode: 404, statusMessage: "Boundary not found." });
  }

  const filename = `${hdf.platform.target_id}-HDF.json`;
  setHeader(event, "Content-Type", "application/json");
  setHeader(event, "Cache-Control", "no-store");
  setHeader(
    event,
    "Content-Disposition",
    `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`,
  );
  return hdf;
});
