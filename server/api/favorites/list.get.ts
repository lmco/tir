import { Boundary, Tier, User } from "../../../db/models";
import { effectiveBoundaryRoles, effectiveCompanyRoles } from "~/server/auth/effectiveRole";

export default defineEventHandler(async (event) => {
  const checkResult = await userCheck(event);

  const user = await User.findByPk(checkResult.user.id, {
    attributes: ["id"],
    include: [
      {
        model: Tier,
        as: "FavoriteTiers",
        through: {
          attributes: [],
        },
      },
      {
        model: Boundary,
        as: "FavoriteBoundaries",
        through: {
          attributes: [],
        },
      },
    ],
  });

  if (!user) {
    throw createError({
      statusCode: 404,
      statusMessage: "User not found.",
    });
  }

  const favoriteTiers = user.FavoriteTiers ?? [];
  const favoriteBoundaries = user.FavoriteBoundaries ?? [];
  const companyRoles = await effectiveCompanyRoles(
    user.id,
    favoriteTiers.map((tier) => tier.id),
  );
  const boundaryRoles = await effectiveBoundaryRoles(
    user.id,
    favoriteBoundaries.map((boundary) => boundary.id),
  );
  return {
    FavoriteTiers: favoriteTiers.filter((tier) => companyRoles.has(tier.id)),
    FavoriteBoundaries: favoriteBoundaries.filter((boundary) => boundaryRoles.has(boundary.id)),
  };
});
