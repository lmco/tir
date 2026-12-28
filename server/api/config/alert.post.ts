/* eslint-disable camelcase */
import { TirNotification, TirNotifications_User } from "../../../db/models";
import { effectiveMembersByBoundary, reachableBoundaryRoles } from "~/server/auth/effectiveRole";

async function sharesBoundaryWithEach(senderId: number, recipientIds: number[]) {
  const senderBoundaries = [...(await reachableBoundaryRoles(senderId)).keys()];
  const members = [...(await effectiveMembersByBoundary(senderBoundaries)).values()].flat();
  const reachable = new Set([senderId, ...members.map((member) => member.UserId)]);
  return recipientIds.every((id) => reachable.has(id));
}

export default defineEventHandler(async (event) => {
  const { user } = await userCheck(event);

  const { BoundaryUsers, message, dueDate, daysLeft, NotificationCategoryId } =
    (await readBody(event)) ?? {};
  if (!Array.isArray(BoundaryUsers) || BoundaryUsers.length === 0) {
    throw createError({
      statusCode: 400,
      statusMessage: "BoundaryUsers must be a list with at least one recipient.",
    });
  }

  const recipientIds = BoundaryUsers.map((recipient) => Number(recipient?.UserId));
  if (!(await sharesBoundaryWithEach(user.id, recipientIds))) {
    throw createError({
      statusCode: 403,
      statusMessage: "Alert recipients must share a boundary with the sender.",
    });
  }

  try {
    const newNotification = await TirNotification.create({
      message,
      dueDate,
      daysLeft,
      NotificationCategoryId,
    });

    for (const recipientId of recipientIds) {
      await newNotification.addUser(recipientId);
      const userNotification = await TirNotifications_User.findOne({
        where: { UserId: recipientId, TirNotificationId: newNotification.id },
      });
      userNotification?.setDataValue("read", false);
      userNotification?.save();
    }

    return { success: true };
  } catch (err) {
    return { success: err };
  }
});
