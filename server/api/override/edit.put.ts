import { DateTime } from "luxon";
import { Override } from "../../../db/models";

export default defineEventHandler(async (event) => {
  const body = await readBody(event);
  const checkResult = await userCheck(event, body.SystemId, undefined, undefined);
  if (checkResult.BoundaryRoleId && checkResult.BoundaryRoleId !== 4) {
    const override = await Override.findByPk(body.id);
    if (!override) {
      throw createError({
        statusCode: 404,
        statusMessage: "Override not found.",
      });
    }
    if (override.SystemId !== Number(body.SystemId)) {
      throw createError({
        statusCode: 403,
        statusMessage: "Insufficient Permissions.",
      });
    }
    override.setDataValue("status", body.name);
    override.setDataValue("lastUpdate", DateTime.now().toISO());
    await override.save();
    return override;
  } else {
    throw createError({
      statusCode: 401,
      statusMessage: "Insufficient Permissions.",
    });
  }
});
