import { Boundary, BoundaryRole, Tier, User } from "../../../../db/models";
import { effectiveBoundaryMembers } from "~/server/auth/effectiveRole";
import type { EffectiveBoundaryMember } from "~/types/effectiveRole";

async function companyNames(members: EffectiveBoundaryMember[]) {
  const ids = [...new Set(members.flatMap((member) => member.inheritedFrom?.TierId ?? []))];
  if (ids.length === 0) return new Map<number, string>();
  const companies = await Tier.findAll({ where: { id: ids }, attributes: ["id", "name"] });
  return new Map(companies.map((company) => [company.id, company.name]));
}

async function memberRows(BoundaryId: number, members: EffectiveBoundaryMember[]) {
  const users = await User.findAll({
    where: { id: members.map((member) => member.UserId) },
    attributes: ["id", "firstName", "lastName", "email"],
  });
  const usersById = new Map(users.map((user) => [user.id, user.toJSON()]));
  const roles = new Map((await BoundaryRole.findAll()).map((role) => [role.id, role.toJSON()]));
  const companies = await companyNames(members);
  return members.map(({ UserId, BoundaryRoleId, ownRoleId, inheritedFrom }) => ({
    UserId,
    BoundaryId,
    BoundaryRoleId,
    User: usersById.get(UserId),
    BoundaryRole: roles.get(BoundaryRoleId),
    ownRoleId,
    inheritedFrom: inheritedFrom && {
      ...inheritedFrom,
      companyName: companies.get(inheritedFrom.TierId),
    },
    readOnly: ownRoleId === null,
  }));
}

export default defineEventHandler<{ query: { BoundaryId: string } }>(async (event) => {
  const query = getQuery(event);
  if (query.BoundaryId === undefined) {
    throw createError({
      statusCode: 400,
      statusMessage: "Missing BoundaryId",
    });
  }
  const checkResult = await userCheck(event, undefined, query.BoundaryId, undefined);
  if (checkResult.UserRoleId !== 1 && !checkResult.BoundaryRoleId) {
    throw createError({
      statusCode: 401,
      statusMessage: "Insufficient Permissions.",
    });
  }

  const boundary = await Boundary.findByPk(query.BoundaryId);
  if (!boundary) return null;
  const members = await effectiveBoundaryMembers(boundary.id);
  return { ...boundary.toJSON(), Boundary_Users: await memberRows(boundary.id, members) };
});
