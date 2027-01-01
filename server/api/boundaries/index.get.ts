import { Boundary, Tier } from "../../../db/models";
import { reachableBoundaryRoles } from "~/server/auth/effectiveRole";
import type { BoundaryWithRole } from "~/types/boundaryCompare";

export default defineEventHandler(async (event): Promise<BoundaryWithRole[]> => {
  const { user } = await userCheck(event);
  const roles = await reachableBoundaryRoles(user.id);
  if (roles.size === 0) return [];

  const boundaries = await Boundary.findAll({
    where: { id: [...roles.keys()] },
    attributes: ["id", "name", "TierId"],
    include: [{ model: Tier, attributes: ["id", "name"] }],
    order: [["name", "ASC"]],
  });
  return boundaries.map((boundary) => ({
    id: boundary.id,
    name: boundary.name,
    companyName: boundary.Tier?.name ?? null,
    myRoleId: roles.get(boundary.id)!.BoundaryRoleId,
  }));
});
