import { Tier, TierRole, User } from "../../../../db/models";
import { effectiveCompanyMembers, inheritedCompanyNames } from "~/server/auth/effectiveRole";
import type { EffectiveCompanyMember } from "~/types/effectiveRole";

async function memberRows(TierId: number, members: EffectiveCompanyMember[]) {
  const users = await User.findAll({
    where: { id: members.map((member) => member.UserId) },
    attributes: ["id", "firstName", "lastName", "email"],
  });
  const usersById = new Map(users.map((user) => [user.id, user.toJSON()]));
  const roles = new Map((await TierRole.findAll()).map((role) => [role.id, role.toJSON()]));
  const companies = await inheritedCompanyNames(members);
  return members.map(({ UserId, TierRoleId, ownRoleId, inheritedFrom }) => ({
    UserId,
    TierId,
    TierRoleId,
    User: usersById.get(UserId),
    TierRole: roles.get(TierRoleId),
    ownRoleId,
    inheritedFrom: inheritedFrom && {
      ...inheritedFrom,
      companyName: companies.get(inheritedFrom.TierId),
    },
    readOnly: ownRoleId === null,
  }));
}

export default defineEventHandler<{ query: { TierId: string } }>(async (event) => {
  const query = getQuery(event);
  if (query.TierId === undefined) {
    throw createError({
      statusCode: 400,
      statusMessage: "Missing TierId",
    });
  }
  const checkResult = await userCheck(event, undefined, undefined, query.TierId);
  if (checkResult.UserRoleId !== 1 && !checkResult.TierRoleId) {
    throw createError({
      statusCode: 401,
      statusMessage: "Insufficient Permissions.",
    });
  }

  const tier = await Tier.findByPk(query.TierId);
  if (!tier) return null;
  const members = await effectiveCompanyMembers(tier.id);
  return { ...tier.toJSON(), Tier_Users: await memberRows(tier.id, members) };
});
