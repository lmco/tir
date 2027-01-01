/* eslint-disable camelcase */
import type { H3Event } from "h3";
import { Op, type Transaction } from "sequelize";
import { createApiError } from "./apiValidation";
import { benchmarkIdsMatching, findStigByStigId } from "./stigLibrary";
import { Boundary, Boundary_Stig, Stig, StigAlias, StigLibrary, System, User } from "~/db/models";

const STIG_ATTRIBUTES = ["id", "stigid", "title", "version", "stigRelease", "stigDate"] as const;

export const supplementalStigIncludes = [
  { model: Stig, attributes: [...STIG_ATTRIBUTES] },
  { model: User, as: "addedByUser", attributes: ["id", "email"] },
];

export function supplementalStigView(attachment: Boundary_Stig) {
  const stig = attachment.Stig as Stig;
  const addedBy = attachment.addedByUser;
  return {
    stigId: stig.id,
    stigid: stig.stigid,
    title: stig.title,
    version: stig.version,
    stigRelease: stig.stigRelease,
    stigDate: stig.stigDate,
    reason: attachment.reason,
    addedBy: addedBy ? { id: addedBy.id, email: addedBy.email } : null,
    creationDate: attachment.creationDate,
  };
}

export const stigAuditDetail = (stig: Stig) => ({
  stigId: stig.id,
  stigid: stig.stigid,
  version: stig.version,
  stigRelease: stig.stigRelease,
});

export const boundaryAuditTarget = (boundary: Boundary) => ({
  type: "Boundary",
  id: boundary.id,
  label: boundary.name,
});

export function supplementalStigRefusal(
  event: H3Event,
  statusCode: 404 | 409,
  message: string,
): ReturnType<typeof createApiError> {
  return createApiError({
    statusCode,
    code: statusCode === 404 ? "NOT_FOUND" : "CONFLICT",
    message,
    requestId: event.context.requestId,
  });
}

export async function lockBoundaryForStigChange(
  event: H3Event,
  boundaryId: number,
  transaction: Transaction,
) {
  const boundary = await Boundary.findByPk(boundaryId, {
    attributes: ["id", "name", "StigLibraryId"],
    transaction,
    lock: transaction.LOCK.UPDATE,
  });
  if (!boundary) throw supplementalStigRefusal(event, 404, "Boundary not found.");
  return boundary;
}

export async function lockSystemsOfBoundary(boundaryId: number, transaction: Transaction) {
  // FOR UPDATE because a Stig_Systems insert takes only FOR KEY SHARE on its system row.
  await System.findAll({
    where: { BoundaryId: boundaryId },
    attributes: ["id"],
    order: [["id", "ASC"]],
    transaction,
    lock: transaction.LOCK.UPDATE,
  });
}

const DEADLOCK_DETECTED = "40P01";
const LOCK_NOT_AVAILABLE = "55P03";

export const isLockConflict = (error: unknown) =>
  [DEADLOCK_DETECTED, LOCK_NOT_AVAILABLE].includes(
    (error as { parent?: { code?: string } })?.parent?.code ?? "",
  );

export const releaseLabel = (stig: Stig) =>
  `${stig.stigid} version ${stig.version} release ${stig.stigRelease}`;

async function benchmarkIdsOfSameProduct(stigid: string, transaction: Transaction) {
  const resolvingToIt = await StigAlias.findAll({ where: { identifier: stigid }, transaction });
  return [
    ...(await benchmarkIdsMatching(stigid, transaction)),
    ...resolvingToIt.map((stigAlias) => stigAlias.alias),
  ];
}

export async function baselineReleaseOfSameProduct(
  boundary: Boundary,
  stig: Stig,
  transaction: Transaction,
): Promise<Stig | null> {
  const matchedLikeALibraryChange = await findStigByStigId(
    stig.stigid,
    boundary.StigLibraryId,
    transaction,
  );
  if (matchedLikeALibraryChange) return matchedLikeALibraryChange;

  return Stig.findOne({
    where: { stigid: { [Op.in]: await benchmarkIdsOfSameProduct(stig.stigid, transaction) } },
    include: [{ model: StigLibrary, attributes: [], where: { id: boundary.StigLibraryId } }],
    transaction,
  });
}

export async function attachedReleaseOfSameProduct(
  boundaryId: number,
  stig: Stig,
  transaction: Transaction,
): Promise<Stig | null> {
  const attachment = await Boundary_Stig.findOne({
    where: { BoundaryId: boundaryId },
    include: [
      {
        model: Stig,
        attributes: ["id", "stigid", "version", "stigRelease"],
        where: { stigid: { [Op.in]: await benchmarkIdsOfSameProduct(stig.stigid, transaction) } },
      },
    ],
    transaction,
  });
  return attachment?.Stig ?? null;
}
