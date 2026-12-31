import { openSummaryDb } from "./summaryDb";

export const ADMIN = 1;
export const USER = 2;
export const OWNER = 1;
export const CO_OWNER = 2;
export const EDITOR = 3;
export const REVIEWER = 4;
export const stamps = {
  creationDate: "2026-12-01T00:00:00.000Z",
  lastUpdate: "2026-12-01T00:00:00.000Z",
};

export async function openInheritanceDb() {
  const db = await openSummaryDb();
  await db.UserRole.bulkCreate([
    { id: ADMIN, name: "Admin", ...stamps },
    { id: USER, name: "User", ...stamps },
  ] as never);
  const memberRoles = ["Owner", "Co-owner", "Editor", "Reviewer"].map((name, i) => ({
    id: i + 1,
    name,
    ...stamps,
  }));
  await db.BoundaryRole.bulkCreate(memberRoles as never);
  await db.TierRole.bulkCreate(memberRoles as never);

  let created = 0;
  const addUser = async (UserRoleId = USER) => {
    const n = ++created;
    const user = await db.User.create({
      firstName: `user${n}`,
      lastName: "Member",
      email: `user${n}@inherit.test`,
      UserRoleId,
      ...stamps,
    } as never);
    return user.id as number;
  };
  const joinBoundary = (BoundaryId: number, UserId: number, BoundaryRoleId: number) =>
    db.Boundary_User.create({ BoundaryId, UserId, BoundaryRoleId } as never);
  const joinCompany = (TierId: number, UserId: number, TierRoleId: number) =>
    db.Tier_User.create({ TierId, UserId, TierRoleId } as never);
  const addCompany = async (parentId: number | null = null, inheritRoles = false) =>
    (
      await db.Tier.create({
        name: `Company ${++created}`,
        parentId,
        inheritRoles,
        ...stamps,
      } as never)
    ).id as number;
  const addBoundaryTo = async (TierId: number, inheritRoles: boolean) =>
    (await db.addBoundary(`Boundary ${++created}`, { TierId, inheritRoles })).id as number;
  const companyWithBoundary = async (inheritRoles: boolean) => {
    const company = (await db.Tier.create({ name: `Company ${++created}`, ...stamps } as never))
      .id as number;
    const boundary = await db.addBoundary(`Boundary ${++created}`, {
      TierId: company,
      inheritRoles,
    });
    const owner = await addUser();
    await joinBoundary(boundary.id, owner, OWNER);
    return { company, boundary: boundary.id as number, owner };
  };
  const companyMember = async (TierId: number, TierRoleId: number) => {
    const UserId = await addUser();
    await joinCompany(TierId, UserId, TierRoleId);
    return UserId;
  };
  const leaveCompany = (TierId: number, UserId: number) =>
    db.Tier_User.destroy({ where: { TierId, UserId } });

  return {
    ...db,
    addUser,
    addCompany,
    addBoundaryTo,
    joinBoundary,
    joinCompany,
    leaveCompany,
    companyWithBoundary,
    companyMember,
    nextName: (prefix: string) => `${prefix} ${++created}`,
    countQueries: async (run: () => Promise<unknown>) => {
      const options = db.sequelize.options as { logging: unknown };
      const before = options.logging;
      let queries = 0;
      options.logging = () => queries++;
      try {
        await run();
      } finally {
        options.logging = before;
      }
      return queries;
    },
  };
}

export type InheritanceDb = Awaited<ReturnType<typeof openInheritanceDb>>;
