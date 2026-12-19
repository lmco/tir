import type { H3Event } from "h3";
import { TenableScError, type TenableScErrorKind } from "./tenableSc";

const STATUS_BY_KIND: Record<TenableScErrorKind, number> = {
  "not-configured": 503,
  unreachable: 502,
  timeout: 504,
  tls: 502,
  refused: 502,
  "not-downloadable": 409,
  "too-large": 413,
  "bad-response": 502,
};

export async function requireTenableScImportAccess(event: H3Event, boundaryId: unknown) {
  if (!isRecordId(boundaryId)) {
    await userCheck(event);
    throw createError({ statusCode: 400, statusMessage: "boundaryId required." });
  }
  const checkResult = await userCheck(event, undefined, String(boundaryId), undefined);
  if (!checkResult.BoundaryRoleId) {
    throw createError({
      statusCode: 403,
      statusMessage: "You do not have access to this Boundary.",
    });
  }
  if (checkResult.BoundaryRoleId === 4) {
    throw createError({
      statusCode: 403,
      statusMessage: "Reviewers are unable to edit Boundaries",
    });
  }
  return checkResult;
}

export function tenableScHttpError(error: unknown) {
  if (!(error instanceof TenableScError)) {
    return error;
  }
  return createError({
    statusCode: STATUS_BY_KIND[error.kind],
    statusMessage: error.message,
    data: { kind: error.kind },
  });
}

export function isRecordId(value: unknown): boolean {
  return /^[1-9]\d*$/.test(String(value ?? ""));
}
