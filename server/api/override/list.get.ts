import { Override } from "../../../db/models";

export default defineEventHandler(async (event) => {
  const query = getQuery(event);
  const checkResult = await userCheck(event, query.params1?.toString(), undefined, undefined);
  if (!checkResult.BoundaryRoleId) {
    throw createError({
      statusCode: 403,
      statusMessage: "Insufficient Permissions.",
    });
  }
  const overrides = await Override.findAll({
    where: {
      SystemId: query.params1,
      StigDatumId: query.params2,
    },
  });

  return overrides;
});
