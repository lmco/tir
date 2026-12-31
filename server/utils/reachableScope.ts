/* eslint-disable camelcase */
import { Boundary, Boundary_User, Tier, Tier_User } from "../../db/models";

export type ReachableScope = {
  memberTierIds: Set<number>;
  memberBoundaryIds: Set<number>;
  reachableTierIds: Set<number>;
};

export async function loadReachableScope(userId: number): Promise<ReachableScope> {
  const [tierRows, boundaryRows, tiers] = await Promise.all([
    Tier_User.findAll({ where: { UserId: userId }, attributes: ["TierId"] }),
    Boundary_User.findAll({ where: { UserId: userId }, attributes: ["BoundaryId"] }),
    Tier.findAll({ attributes: ["id", "parentId"] }),
  ]);

  const parentById = new Map(tiers.map((tier) => [tier.id, tier.parentId ?? null]));
  const memberTierIds = new Set(tierRows.map((row) => row.TierId));
  const memberBoundaryIds = new Set(boundaryRows.map((row) => row.BoundaryId));
  const reachableTierIds = new Set(memberTierIds);

  const addAncestors = (tierId: number | null) => {
    let current = tierId;
    while (current) {
      reachableTierIds.add(current);
      current = parentById.get(current) ?? null;
    }
  };

  for (const tierId of memberTierIds) {
    addAncestors(parentById.get(tierId) ?? null);
  }

  if (memberBoundaryIds.size > 0) {
    const boundaries = await Boundary.findAll({
      where: { id: [...memberBoundaryIds] },
      attributes: ["id", "TierId"],
    });
    for (const boundary of boundaries) {
      addAncestors(boundary.TierId ?? null);
    }
  }

  return { memberTierIds, memberBoundaryIds, reachableTierIds };
}

export function canListTierChildren(
  userRoleId: number | null | undefined,
  parentId: number | string | null | undefined,
  tierRoleId: number | null | undefined,
  scope: ReachableScope,
) {
  if (userRoleId === 1) return true;
  if (parentId === null || parentId === undefined) return true;
  if (tierRoleId) return true;
  return scope.reachableTierIds.has(Number(parentId));
}

export function seesAllTierChildren(
  userRoleId: number | null | undefined,
  parentId: number | string | null | undefined,
  tierRoleId: number | null | undefined,
) {
  if (userRoleId === 1) return true;
  return Boolean(parentId !== null && parentId !== undefined && tierRoleId);
}
