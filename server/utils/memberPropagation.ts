/* eslint-disable camelcase */
import { createHash } from "node:crypto";
import type { H3Event } from "h3";
import { UniqueConstraintError, type Transaction } from "sequelize";
import { Boundary, Boundary_User, Tier, Tier_User, User } from "../../db/models";
import {
  companiesBelow,
  effectiveBoundaryRoles,
  effectiveCompanyRoles,
  loadCompanyTree,
  mayManageMembers,
  roleArrivingFromCompany,
  strongerRole,
} from "../auth/effectiveRole";
import { audit } from "../audit/audit";
import { createApiError } from "./apiValidation";
import type { MemberRoleId } from "~/types/effectiveRole";
import type {
  MemberPropagation,
  PropagationGroup,
  PropagationOutcome,
  PropagationTarget,
} from "~/types/memberPropagation";

const ADMIN_ROLE_ID = 1;

export interface PropagationActor {
  userId: number;
  isAdmin: boolean;
}

interface Membership {
  id: number;
  roleId: MemberRoleId;
}

const TABLES = {
  Tier: { model: Tier_User, idKey: "TierId", roleKey: "TierRoleId" },
  Boundary: { model: Boundary_User, idKey: "BoundaryId", roleKey: "BoundaryRoleId" },
} as const;

const CODES = { 403: "FORBIDDEN", 404: "NOT_FOUND", 409: "CONFLICT" } as const;

function refused(requestId: string | undefined, statusCode: keyof typeof CODES, message: string) {
  return createApiError({ statusCode, code: CODES[statusCode], message, requestId });
}

export async function requirePropagationActor(event: H3Event): Promise<PropagationActor> {
  const { user, UserRoleId } = await requireSessionUser(event);
  return { userId: user.id as number, isAdmin: UserRoleId === ADMIN_ROLE_ID };
}

async function storedRoles(
  type: "Tier" | "Boundary",
  UserId: number,
  ids: number[],
  transaction?: Transaction,
) {
  if (ids.length === 0) return new Map<number, MemberRoleId>();
  const { model, idKey, roleKey } = TABLES[type];
  const rows = (await model.findAll({
    where: { UserId, [idKey]: ids },
    attributes: [
      [idKey, "id"],
      [roleKey, "roleId"],
    ],
    raw: true,
    transaction,
  })) as unknown as Membership[];
  return new Map(rows.map((row) => [row.id, row.roleId]));
}

async function managedTargets(
  actor: PropagationActor,
  companyIds: number[],
  boundaryIds: number[],
  transaction?: Transaction,
) {
  if (actor.isAdmin) return { company: () => true, boundary: () => true };
  const companyRoles = await effectiveCompanyRoles(actor.userId, companyIds, transaction);
  const boundaryRoles = await effectiveBoundaryRoles(actor.userId, boundaryIds, transaction);
  return {
    company: (id: number) => mayManageMembers(companyRoles.get(id)?.TierRoleId),
    boundary: (id: number) => mayManageMembers(boundaryRoles.get(id)?.BoundaryRoleId),
  };
}

function outcomeOf(ownRoleId: MemberRoleId | null, roleToWrite: MemberRoleId) {
  if (ownRoleId !== null && strongerRole(ownRoleId, roleToWrite) === ownRoleId) {
    return { outcome: "alreadyHeld" as const, roleBefore: ownRoleId, roleWritten: null };
  }
  return { outcome: "set" as const, roleBefore: ownRoleId, roleWritten: roleToWrite };
}

function countOutcomes(groups: PropagationGroup[]) {
  const counts: Record<PropagationOutcome, number> = { set: 0, alreadyHeld: 0 };
  for (const target of propagationTargets(groups)) counts[target.outcome]++;
  return counts;
}

function planIdOf(TierRoleId: MemberRoleId, roleToWrite: MemberRoleId, groups: PropagationGroup[]) {
  const writes = propagationTargets(groups)
    .filter((target) => target.outcome === "set")
    .map(({ type, id, roleBefore }) => [type, id, roleBefore] as const)
    .sort(([typeA, idA], [typeB, idB]) => typeA.localeCompare(typeB) || idA - idB);
  return createHash("sha256")
    .update(JSON.stringify([TierRoleId, roleToWrite, writes]))
    .digest("hex");
}

function propagationTargets(groups: PropagationGroup[]): PropagationTarget[] {
  return groups.flatMap((group) => [
    ...(group.company ? [group.company] : []),
    ...group.boundaries,
  ]);
}

export async function planPropagation(
  actor: PropagationActor,
  TierId: number,
  UserId: number,
  { requestId, transaction }: { requestId?: string; transaction?: Transaction } = {},
): Promise<MemberPropagation> {
  const notManager = () =>
    refused(requestId, 403, `Managing the members of company ${TierId} is required.`);
  const tree = await loadCompanyTree(transaction);
  if (!tree.has(TierId)) {
    throw actor.isAdmin ? refused(requestId, 404, `Company ${TierId} not found.`) : notManager();
  }

  const below = companiesBelow(tree, [TierId]);
  const companyIds = [TierId, ...below.map((company) => company.id)];
  const companies = await Tier.findAll({
    where: { id: companyIds },
    attributes: ["id", "name"],
    transaction,
  });
  const boundaries = await Boundary.findAll({
    where: { TierId: companyIds },
    attributes: ["id", "name", "TierId"],
    order: [
      ["name", "ASC"],
      ["id", "ASC"],
    ],
    transaction,
  });
  const boundaryIds = boundaries.map((boundary) => boundary.id);
  const manages = await managedTargets(actor, companyIds, boundaryIds, transaction);
  if (!manages.company(TierId)) throw notManager();

  const companyRoles = await storedRoles("Tier", UserId, companyIds, transaction);
  const TierRoleId = companyRoles.get(TierId);
  if (TierRoleId === undefined) {
    throw refused(requestId, 404, `User ${UserId} is not a member of company ${TierId}.`);
  }
  const boundaryRoles = await storedRoles("Boundary", UserId, boundaryIds, transaction);
  const roleToWrite = roleArrivingFromCompany(TierRoleId);

  const names = new Map(companies.map((company) => [company.id, company.name]));
  const target = (type: "Tier" | "Boundary", id: number, name: string) => {
    const mayWrite = type === "Tier" ? manages.company(id) : manages.boundary(id);
    if (!mayWrite) return null;
    const own = (type === "Tier" ? companyRoles : boundaryRoles).get(id) ?? null;
    return { type, id, name, ...outcomeOf(own, roleToWrite) } as PropagationTarget;
  };
  const anchors = new Map([[TierId, { TierId, depth: 0 }]]);
  const groups: PropagationGroup[] = [];
  for (const { id, parentId, depth } of [{ id: TierId, parentId: TierId, depth: 0 }, ...below]) {
    const anchor = anchors.get(parentId)!;
    const group: PropagationGroup = {
      TierId: id,
      name: names.get(id) ?? "",
      parentId: depth === 0 ? null : anchor.TierId,
      depth: depth === 0 ? 0 : anchor.depth + 1,
      company: depth === 0 ? null : target("Tier", id, names.get(id) ?? ""),
      boundaries: boundaries
        .filter((boundary) => boundary.TierId === id)
        .flatMap((boundary) => target("Boundary", boundary.id, boundary.name) ?? []),
    };
    const shown = group.company !== null || group.boundaries.length > 0;
    anchors.set(id, shown || depth === 0 ? { TierId: id, depth: group.depth } : anchor);
    if (shown) groups.push(group);
  }

  const companyName = names.get(TierId) ?? "";
  const counts = countOutcomes(groups);
  const planId = planIdOf(TierRoleId, roleToWrite, groups);
  return { TierId, companyName, UserId, TierRoleId, roleToWrite, planId, counts, groups };
}

function conflict(requestId: string | undefined) {
  return refused(
    requestId,
    409,
    "The memberships changed while the run was writing them. Nothing was written. Preview again.",
  );
}

async function writeTargets(
  type: "Tier" | "Boundary",
  propagation: MemberPropagation,
  transaction: Transaction,
  requestId: string | undefined,
) {
  const { model, idKey, roleKey } = TABLES[type];
  const { UserId, roleToWrite } = propagation;
  const toSet = propagationTargets(propagation.groups).filter(
    (target) => target.type === type && target.outcome === "set",
  );
  const added = toSet.filter((target) => target.roleBefore === null);
  if (added.length > 0) {
    await model.bulkCreate(
      added.map((target) => ({ UserId, [idKey]: target.id, [roleKey]: roleToWrite })),
      { transaction },
    );
  }
  const raisedFrom = new Set(toSet.flatMap((target) => target.roleBefore ?? []));
  for (const roleBefore of raisedFrom) {
    const ids = toSet.filter((target) => target.roleBefore === roleBefore).map(({ id }) => id);
    const [raised] = await model.update(
      { [roleKey]: roleToWrite },
      { where: { UserId, [idKey]: ids, [roleKey]: roleBefore }, transaction },
    );
    if (raised !== ids.length) throw conflict(requestId);
  }
}

function changedTargets(propagation: MemberPropagation) {
  return propagationTargets(propagation.groups)
    .filter((target) => target.outcome === "set")
    .map(({ type, id, name, roleBefore }) => ({ type, id, name, roleBefore }));
}

export async function runPropagation(
  event: H3Event,
  actor: PropagationActor,
  TierId: number,
  UserId: number,
  previewedPlanId: string,
): Promise<MemberPropagation> {
  const requestId = event.context.requestId as string | undefined;
  try {
    return await sequelize.transaction(async (transaction) => {
      await User.findByPk(UserId, {
        attributes: ["id"],
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
      const propagation = await planPropagation(actor, TierId, UserId, {
        requestId,
        transaction,
      });
      if (propagation.planId !== previewedPlanId) {
        throw refused(
          requestId,
          409,
          "What the run would write changed after the preview. Nothing was written. Preview again.",
        );
      }
      await writeTargets("Tier", propagation, transaction, requestId);
      await writeTargets("Boundary", propagation, transaction, requestId);
      await audit(
        event,
        {
          action: "company.member.propagate",
          outcome: "success",
          target: {
            type: "Tier",
            id: TierId,
            label: propagation.companyName,
            affectedUserId: UserId,
          },
          detail: {
            TierRoleId: propagation.TierRoleId,
            roleWritten: propagation.roleToWrite,
            counts: propagation.counts,
            changed: changedTargets(propagation),
          },
        },
        transaction,
      );
      return propagation;
    });
  } catch (error) {
    if (error instanceof UniqueConstraintError) throw conflict(requestId);
    throw error;
  }
}
