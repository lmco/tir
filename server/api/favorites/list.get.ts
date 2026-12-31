import { Boundary, Tier, User } from "../../../db/models";
import { effectiveBoundaryRoles } from "~/server/auth/effectiveRole";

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
        include: [
          {
            model: User,
            where: { id: checkResult.user.id },
            attributes: [],
            through: { attributes: [] },
            required: true,
          },
        ],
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

  const favoriteBoundaries = user.FavoriteBoundaries ?? [];
  const roles = await effectiveBoundaryRoles(
    user.id,
    favoriteBoundaries.map((boundary) => boundary.id),
  );
  return {
    FavoriteTiers: user.FavoriteTiers ?? [],
    FavoriteBoundaries: favoriteBoundaries.filter((boundary) => roles.has(boundary.id)),
  };
});
