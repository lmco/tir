/* eslint-disable camelcase */
import { Boundary, Boundary_User, Tier, Tier_User } from "../../db/models";
import type {
  EffectiveBoundaryMember,
  EffectiveBoundaryRole,
  EffectiveCompanyMember,
  EffectiveCompanyRole,
  InheritedRole,
  MemberRoleId,
} from "~/types/effectiveRole";

const OWNER_ROLE_ID = 1;
const CO_OWNER_ROLE_ID = 2;
const BOUNDARY_LINK_ATTRIBUTES = ["id", "TierId", "inheritRoles"];

type BoundaryLink = Pick<Boundary, "id" | "TierId" | "inheritRoles">;
type CompanyChains = Map<number, number[]>;

interface CompanyLink {
  id: number;
  parentId: number | null;
  inheritRoles: boolean;
}
type CompanyTree = Map<number, CompanyLink>;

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

interface ResolvedRole {
  roleId: MemberRoleId;
  ownRoleId: MemberRoleId | null;
  inheritedFrom: InheritedRole | null;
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

async function loadCompanyTree(): Promise<CompanyTree> {
  const rows = (await Tier.findAll({
    attributes: ["id", "parentId", "inheritRoles"],
    raw: true,
  })) as unknown as CompanyLink[];
  return new Map(
    rows.map(({ id, parentId, inheritRoles }) => [
      id,
      { id, parentId, inheritRoles: Boolean(inheritRoles) },
    ]),
  );
}

/** Companies whose roles reach the company, nearest first, stopping before any company repeats. */
function companiesAbove(tree: CompanyTree, companyId: number): number[] {
  const chain: number[] = [];
  const passed = new Set([companyId]);
  let link = tree.get(companyId);
  while (link?.inheritRoles && link.parentId !== null && !passed.has(link.parentId)) {
    const parent = tree.get(link.parentId);
    if (!parent) break;
    chain.push(parent.id);
    passed.add(parent.id);
    link = parent;
  }
  return chain;
}

/** Companies whose roles reach each boundary, nearest first. */
function inheritedCompanyChains(boundaries: BoundaryLink[], tree: CompanyTree): CompanyChains {
  return new Map(
    boundaries.map(({ id, TierId, inheritRoles }) => [
      id,
      inheritRoles ? [TierId, ...companiesAbove(tree, TierId)] : [],
    ]),
  );
}

function companiesWhoseBoundariesInheritFrom(companyIds: number[], tree: CompanyTree): number[] {
  const inheritingChildren = new Map<number, number[]>();
  for (const { id, parentId, inheritRoles } of tree.values()) {
    if (!inheritRoles || parentId === null) continue;
    if (!inheritingChildren.has(parentId)) inheritingChildren.set(parentId, []);
    inheritingChildren.get(parentId)!.push(id);
  }
  const reached = new Set(companyIds);
  const toVisit = [...companyIds];
  while (toVisit.length > 0) {
    for (const child of inheritingChildren.get(toVisit.pop()!) ?? []) {
      if (reached.has(child)) continue;
      reached.add(child);
      toVisit.push(child);
    }
  }
  return [...reached];
}

async function boundaryChains(boundaries: BoundaryLink[]): Promise<CompanyChains> {
  if (!boundaries.some((boundary) => boundary.inheritRoles)) {
    return new Map(boundaries.map((boundary) => [boundary.id, []]));
  }
  return inheritedCompanyChains(boundaries, await loadCompanyTree());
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

function resolveRole(
  ownRoleId: MemberRoleId | null,
  inheritedFrom: InheritedRole | null,
): ResolvedRole | null {
  const inheritedRoleId = inheritedFrom ? roleArrivingFromCompany(inheritedFrom.TierRoleId) : null;
  const roleId = strongerRole(ownRoleId, inheritedRoleId);
  if (roleId === null) return null;
  return { roleId, ownRoleId, inheritedFrom };
}

const asBoundaryRole = ({ roleId, ownRoleId, inheritedFrom }: ResolvedRole) => ({
  BoundaryRoleId: roleId,
  ownRoleId,
  inheritedFrom,
});

const asCompanyRole = ({ roleId, ownRoleId, inheritedFrom }: ResolvedRole) => ({
  TierRoleId: roleId,
  ownRoleId,
  inheritedFrom,
});

function mapValues<T, U>(map: Map<number, T>, convert: (value: T) => U) {
  return new Map([...map].map(([key, value]) => [key, convert(value)]));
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
  const roles = new Map<number, ResolvedRole>();
  for (const id of new Set([...ownRoles.keys(), ...chains.keys()])) {
    const inheritedFrom = strongestInherited(chains.get(id) ?? [], companyRoles);
    const role = resolveRole(ownRoles.get(id) ?? null, inheritedFrom);
    if (role) roles.set(id, role);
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
  const chains = await boundaryChains(boundaries);
  const companyRoles = await companyRolesOfUser(userId, uniqueCompanies(chains));
  return mapValues(combineRoles(ownRoles, chains, companyRoles), asBoundaryRole);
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
  if (companyRoles.size === 0) {
    return mapValues(combineRoles(ownRoles, new Map(), companyRoles), asBoundaryRole);
  }

  const tree = await loadCompanyTree();
  const inheriting = await Boundary.findAll({
    where: {
      inheritRoles: true,
      TierId: companiesWhoseBoundariesInheritFrom([...companyRoles.keys()], tree),
    },
    attributes: BOUNDARY_LINK_ATTRIBUTES,
  });
  const chains = inheritedCompanyChains(inheriting, tree);
  return mapValues(combineRoles(ownRoles, chains, companyRoles), asBoundaryRole);
}

interface CompanyWithOwnRole {
  id: number;
  inheritRoles: boolean;
  Tier_Users: { TierRoleId: MemberRoleId }[];
}

async function companiesWithOwnRole(userId: number, companyIds: number[]) {
  return (await Tier.findAll({
    where: { id: companyIds },
    attributes: ["id", "inheritRoles"],
    include: [
      { model: Tier_User, where: { UserId: userId }, required: false, attributes: ["TierRoleId"] },
    ],
  })) as unknown as CompanyWithOwnRole[];
}

async function companyChains(companies: CompanyWithOwnRole[]): Promise<CompanyChains> {
  if (!companies.some((company) => company.inheritRoles)) {
    return new Map(companies.map((company) => [company.id, []]));
  }
  const tree = await loadCompanyTree();
  return new Map(companies.map((company) => [company.id, companiesAbove(tree, company.id)]));
}

export async function effectiveCompanyRoles(
  userId: number,
  companyIds: number[],
): Promise<Map<number, EffectiveCompanyRole>> {
  if (companyIds.length === 0) return new Map();
  const companies = await companiesWithOwnRole(userId, [...new Set(companyIds)]);
  const ownRoles = new Map<number, MemberRoleId>();
  for (const { id, Tier_Users: rows } of companies) {
    if (rows.length > 0) ownRoles.set(id, rows[0].TierRoleId);
  }
  const chains = await companyChains(companies);
  const companyRoles = await companyRolesOfUser(userId, uniqueCompanies(chains));
  return mapValues(combineRoles(ownRoles, chains, companyRoles), asCompanyRole);
}

export async function effectiveCompanyRole(
  userId: number,
  companyId: number | string | null | undefined,
): Promise<EffectiveCompanyRole | null> {
  if (companyId === null || companyId === undefined || companyId === "") return null;
  const id = Number(companyId);
  if (!Number.isSafeInteger(id)) return null;
  const roles = await effectiveCompanyRoles(userId, [id]);
  return roles.get(id) ?? null;
}

export async function inheritedCompanyNames(members: { inheritedFrom: InheritedRole | null }[]) {
  const ids = [...new Set(members.flatMap((member) => member.inheritedFrom?.TierId ?? []))];
  if (ids.length === 0) return new Map<number, string>();
  const companies = await Tier.findAll({ where: { id: ids }, attributes: ["id", "name"] });
  return new Map(companies.map((company) => [company.id, company.name]));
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
  ownRoles: Map<number, MemberRoleId>,
  companyRows: CompanyMembership[],
) {
  const reachingRows = companyRows.filter((row) => chain.includes(row.TierId));
  const companyRolesByUser = groupBy(reachingRows, (row) => row.UserId);
  const members: (ResolvedRole & { UserId: number })[] = [];
  for (const UserId of new Set([...ownRoles.keys(), ...companyRolesByUser.keys()])) {
    const roleOnCompany = new Map(
      (companyRolesByUser.get(UserId) ?? []).map((row) => [row.TierId, row.TierRoleId]),
    );
    const role = resolveRole(
      ownRoles.get(UserId) ?? null,
      strongestInherited(chain, roleOnCompany),
    );
    if (role) members.push({ UserId, ...role });
  }
  return members.sort((a, b) => a.roleId - b.roleId || a.UserId - b.UserId);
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
  const chains = await boundaryChains(boundaries);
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
    boundaries.map(({ id }) => {
      const ownRoles = new Map(
        (ownRowsByBoundary.get(id) ?? []).map((row) => [row.UserId, row.BoundaryRoleId]),
      );
      const members = membersOf(chains.get(id) ?? [], ownRoles, companyRows);
      return [id, members.map(({ UserId, ...role }) => ({ UserId, ...asBoundaryRole(role) }))];
    }),
  );
}

export async function effectiveBoundaryMembers(
  boundaryId: number | string,
): Promise<EffectiveBoundaryMember[]> {
  const id = Number(boundaryId);
  if (!Number.isSafeInteger(id)) return [];
  return (await effectiveMembersByBoundary([id])).get(id) ?? [];
}

export async function effectiveCompanyMembers(
  companyId: number | string,
): Promise<EffectiveCompanyMember[]> {
  const id = Number(companyId);
  if (!Number.isSafeInteger(id)) return [];
  const tree = await loadCompanyTree();
  if (!tree.has(id)) return [];
  const chain = companiesAbove(tree, id);
  const rows = (await Tier_User.findAll({
    where: { TierId: [id, ...chain] },
    attributes: ["UserId", "TierId", "TierRoleId"],
  })) as unknown as CompanyMembership[];
  const ownRoles = new Map(
    rows.filter((row) => row.TierId === id).map((row) => [row.UserId, row.TierRoleId]),
  );
  return membersOf(chain, ownRoles, rows).map(({ UserId, ...role }) => ({
    UserId,
    ...asCompanyRole(role),
  }));
}
