/* eslint-disable camelcase */
import { Boundary, Boundary_User, Tier_User } from "../../db/models";
import type {
  EffectiveBoundaryMember,
  EffectiveBoundaryRole,
  InheritedRole,
  MemberRoleId,
} from "~/types/effectiveRole";

const OWNER_ROLE_ID = 1;
const CO_OWNER_ROLE_ID = 2;
const BOUNDARY_LINK_ATTRIBUTES = ["id", "TierId", "inheritRoles"];

type BoundaryLink = Pick<Boundary, "id" | "TierId" | "inheritRoles">;
type CompanyChains = Map<number, number[]>;

interface CompanyMembership {
  UserId: number;
  TierId: number;
  TierRoleId: MemberRoleId;
}

interface BoundaryMembership {
  UserId: number;
  BoundaryId: number;
  BoundaryRoleId: MemberRoleId;
}

/** Role ids are ordered by strength: Owner 1, Co-owner 2, Editor 3, Reviewer 4. */
function strongerRole(a: MemberRoleId | null, b: MemberRoleId | null) {
  if (a === null) return b;
  if (b === null) return a;
  return Math.min(a, b);
}

function roleArrivingFromCompany(roleId: MemberRoleId) {
  return roleId === OWNER_ROLE_ID ? CO_OWNER_ROLE_ID : roleId;
}

/** Companies whose roles reach each boundary, nearest first. */
export function inheritedCompanyChains(boundaries: BoundaryLink[]): Promise<CompanyChains> {
  return Promise.resolve(
    new Map(boundaries.map(({ id, TierId, inheritRoles }) => [id, inheritRoles ? [TierId] : []])),
  );
}

export function companiesWhoseBoundariesInheritFrom(companyIds: number[]): Promise<number[]> {
  return Promise.resolve(companyIds);
}

function strongestInherited(chain: number[], roleOnCompany: Map<number, MemberRoleId>) {
  let strongest: InheritedRole | null = null;
  for (const TierId of chain) {
    const TierRoleId = roleOnCompany.get(TierId);
    if (TierRoleId === undefined) continue;
    if (strongest && strongest.TierRoleId <= TierRoleId) continue;
    strongest = { TierId, TierRoleId };
  }
  return strongest;
}

function effectiveRole(
  ownRoleId: MemberRoleId | null,
  inheritedFrom: InheritedRole | null,
): EffectiveBoundaryRole | null {
  const inheritedRoleId = inheritedFrom ? roleArrivingFromCompany(inheritedFrom.TierRoleId) : null;
  const BoundaryRoleId = strongerRole(ownRoleId, inheritedRoleId);
  if (BoundaryRoleId === null) return null;
  return { BoundaryRoleId, ownRoleId, inheritedFrom };
}

function uniqueCompanies(chains: CompanyChains) {
  return [...new Set([...chains.values()].flat())];
}

async function companyRolesOfUser(userId: number, companyIds: number[]) {
  if (companyIds.length === 0) return new Map<number, MemberRoleId>();
  const rows = (await Tier_User.findAll({
    where: { UserId: userId, TierId: companyIds },
    attributes: ["TierId", "TierRoleId"],
  })) as unknown as CompanyMembership[];
  return new Map(rows.map((row) => [row.TierId, row.TierRoleId]));
}

async function ownRolesOfUser(userId: number, boundaryIds?: number[]) {
  const where = boundaryIds ? { UserId: userId, BoundaryId: boundaryIds } : { UserId: userId };
  const rows = (await Boundary_User.findAll({
    where,
    attributes: ["BoundaryId", "BoundaryRoleId"],
  })) as unknown as BoundaryMembership[];
  return new Map(rows.map((row) => [row.BoundaryId, row.BoundaryRoleId]));
}

function combineRoles(
  ownRoles: Map<number, MemberRoleId>,
  chains: CompanyChains,
  companyRoles: Map<number, MemberRoleId>,
) {
  const roles = new Map<number, EffectiveBoundaryRole>();
  for (const boundaryId of new Set([...ownRoles.keys(), ...chains.keys()])) {
    const inheritedFrom = strongestInherited(chains.get(boundaryId) ?? [], companyRoles);
    const role = effectiveRole(ownRoles.get(boundaryId) ?? null, inheritedFrom);
    if (role) roles.set(boundaryId, role);
  }
  return roles;
}

export async function effectiveBoundaryRoles(
  userId: number,
  boundaryIds: number[],
): Promise<Map<number, EffectiveBoundaryRole>> {
  if (boundaryIds.length === 0) return new Map();
  const boundaries = await Boundary.findAll({
    where: { id: boundaryIds },
    attributes: BOUNDARY_LINK_ATTRIBUTES,
  });
  const ownRoles = await ownRolesOfUser(
    userId,
    boundaries.map((boundary) => boundary.id),
  );
  const chains = await inheritedCompanyChains(boundaries);
  const companyRoles = await companyRolesOfUser(userId, uniqueCompanies(chains));
  return combineRoles(ownRoles, chains, companyRoles);
}

export async function effectiveBoundaryRole(
  userId: number,
  boundaryId: number | string,
): Promise<EffectiveBoundaryRole | null> {
  const id = Number(boundaryId);
  if (!Number.isSafeInteger(id)) return null;
  const roles = await effectiveBoundaryRoles(userId, [id]);
  return roles.get(id) ?? null;
}

export async function reachableBoundaryRoles(
  userId: number,
): Promise<Map<number, EffectiveBoundaryRole>> {
  const ownRoles = await ownRolesOfUser(userId);
  const companyRows = (await Tier_User.findAll({
    where: { UserId: userId },
    attributes: ["TierId", "TierRoleId"],
  })) as unknown as CompanyMembership[];
  const companyRoles = new Map(companyRows.map((row) => [row.TierId, row.TierRoleId]));
  if (companyRoles.size === 0) return combineRoles(ownRoles, new Map(), companyRoles);

  const inheriting = await Boundary.findAll({
    where: {
      inheritRoles: true,
      TierId: await companiesWhoseBoundariesInheritFrom([...companyRoles.keys()]),
    },
    attributes: BOUNDARY_LINK_ATTRIBUTES,
  });
  const chains = await inheritedCompanyChains(inheriting);
  return combineRoles(ownRoles, chains, companyRoles);
}

function groupBy<T>(rows: T[], key: (row: T) => number) {
  const groups = new Map<number, T[]>();
  for (const row of rows) {
    if (!groups.has(key(row))) groups.set(key(row), []);
    groups.get(key(row))!.push(row);
  }
  return groups;
}

function membersOf(
  chain: number[],
  ownRows: BoundaryMembership[],
  companyRows: CompanyMembership[],
): EffectiveBoundaryMember[] {
  const ownRoles = new Map(ownRows.map((row) => [row.UserId, row.BoundaryRoleId]));
  const reachingRows = companyRows.filter((row) => chain.includes(row.TierId));
  const companyRolesByUser = groupBy(reachingRows, (row) => row.UserId);
  const members: EffectiveBoundaryMember[] = [];
  for (const UserId of new Set([...ownRoles.keys(), ...companyRolesByUser.keys()])) {
    const roleOnCompany = new Map(
      (companyRolesByUser.get(UserId) ?? []).map((row) => [row.TierId, row.TierRoleId]),
    );
    const role = effectiveRole(
      ownRoles.get(UserId) ?? null,
      strongestInherited(chain, roleOnCompany),
    );
    if (role) members.push({ UserId, ...role });
  }
  return members.sort((a, b) => a.BoundaryRoleId - b.BoundaryRoleId || a.UserId - b.UserId);
}

export async function effectiveMembersByBoundary(
  boundaryIds: number[],
): Promise<Map<number, EffectiveBoundaryMember[]>> {
  if (boundaryIds.length === 0) return new Map();
  const boundaries = await Boundary.findAll({
    where: { id: boundaryIds },
    attributes: BOUNDARY_LINK_ATTRIBUTES,
  });
  if (boundaries.length === 0) return new Map();

  const ownRows = (await Boundary_User.findAll({
    where: { BoundaryId: boundaries.map((boundary) => boundary.id) },
    attributes: ["BoundaryId", "UserId", "BoundaryRoleId"],
  })) as unknown as BoundaryMembership[];
  const chains = await inheritedCompanyChains(boundaries);
  const companyIds = uniqueCompanies(chains);
  const companyRows =
    companyIds.length === 0
      ? []
      : ((await Tier_User.findAll({
          where: { TierId: companyIds },
          attributes: ["UserId", "TierId", "TierRoleId"],
        })) as unknown as CompanyMembership[]);

  const ownRowsByBoundary = groupBy(ownRows, (row) => row.BoundaryId);
  return new Map(
    boundaries.map(({ id }) => [
      id,
      membersOf(chains.get(id) ?? [], ownRowsByBoundary.get(id) ?? [], companyRows),
    ]),
  );
}

export async function effectiveBoundaryMembers(
  boundaryId: number | string,
): Promise<EffectiveBoundaryMember[]> {
  const id = Number(boundaryId);
  if (!Number.isSafeInteger(id)) return [];
  return (await effectiveMembersByBoundary([id])).get(id) ?? [];
}
