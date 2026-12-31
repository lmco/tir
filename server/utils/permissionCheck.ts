/* eslint-disable camelcase */
import { System, User, Tier, Tier_User } from "../../db/models";
import { SessionService } from "../auth/sessionService";
import { effectiveBoundaryRole } from "../auth/effectiveRole";
import { assertAdminRole } from "../auth/adminRole";
import { setAuditActor, setTokenAuditActor } from "../audit/audit";
import { readBearerToken, requestContext, resolveToken } from "./token";

export type RequestCredential = "session" | "token";

interface Requester {
  userId: number;
  credential: RequestCredential;
  registerAuditActor: (user: { id: number; email: string }) => void;
}

async function resolveRequester(event: any): Promise<Requester> {
  const rawSessionId = getCookie(event, "tirsession");
  if (rawSessionId) {
    const session = await new SessionService().validateSession(event);
    if (!session?.UserId) {
      logger.warning({
        service: "auth",
        message: "Rejected invalid or expired session",
        ...requestContext(event),
      });
      throw createError({
        statusCode: 401,
        statusMessage: "Unauthorized Access - Invalid or Expired Session",
      });
    }
    const { authMethod } = session;
    return {
      userId: session.UserId,
      credential: "session",
      registerAuditActor: (user) => setAuditActor(event, user, { id: rawSessionId, authMethod }),
    };
  }

  const rawToken = readBearerToken(event);
  if (rawToken) {
    const token = await resolveToken(rawToken, event);
    if (!token) {
      throw createError({
        statusCode: 401,
        statusMessage: "Unauthorized Access - Invalid or Expired Token",
      });
    }
    return {
      userId: token.UserId,
      credential: "token",
      registerAuditActor: (user) => setTokenAuditActor(event, user, token.id),
    };
  }

  throw createError({
    statusCode: 401,
    statusMessage: "Unauthorized Access - No Session Found",
  });
}

async function boundaryToCheck(systemId?: string, boundaryId?: string | number) {
  if (boundaryId) return boundaryId;
  if (!systemId) return undefined;
  const system = await System.findByPk(systemId, { attributes: ["BoundaryId"] });
  if (!system) {
    throw createError({
      statusCode: 401,
      statusMessage: "Unknown System.",
    });
  }
  return system.BoundaryId;
}

export async function userCheck(
  event: any,
  systemId?: string,
  boundaryId?: string | number,
  tierId?: string,
) {
  let TierRoleId = null;
  const { userId, credential, registerAuditActor } = await resolveRequester(event);

  const user = await User.findByPk(userId);
  if (!user) {
    console.log("error 2");
    throw createError({
      statusCode: 401,
      statusMessage: "Unknown User.",
    });
  }
  registerAuditActor(user);

  const checkedBoundaryId = await boundaryToCheck(systemId, boundaryId);
  if (tierId) {
    const tier = await Tier.findByPk(tierId, {
      include: [
        {
          model: Tier_User,
        },
      ],
    });
    if (tier) {
      const tierMember = tier?.dataValues.Tier_Users.find(
        (o: { UserId: number }) => o.UserId === userId,
      );
      if (tierMember) {
        TierRoleId = tierMember.TierRoleId;
      }
    }
  }

  const BoundaryRoleId = checkedBoundaryId
    ? (await effectiveBoundaryRole(userId, checkedBoundaryId))?.BoundaryRoleId ?? null
    : null;

  const checkResults = {
    user,
    UserRoleId: user?.UserRoleId,
    BoundaryRoleId,
    TierRoleId,
    credential,
  };
  return checkResults;
}

export async function requireAdmin(event: any) {
  const checkResult = await requireSessionUser(event);
  assertAdminRole(checkResult.UserRoleId);
  return checkResult;
}

export async function requireSelfOrAdmin(event: any, userId: number) {
  const checkResult = await requireSessionUser(event);
  if (checkResult.user.id !== userId) assertAdminRole(checkResult.UserRoleId);
  return checkResult;
}

export async function requireSessionUser(
  event: any,
  systemId?: string,
  boundaryId?: string | number,
  tierId?: string,
) {
  const checkResult = await userCheck(event, systemId, boundaryId, tierId);
  if (checkResult.credential !== "session") {
    logger.warning({
      service: "Token",
      message: `${checkResult.user.email} used an API token on a session-only endpoint ${event.path}`,
      ...requestContext(event),
    });
    throw createError({
      statusCode: 403,
      statusMessage: "This action requires an interactive login. API tokens are not accepted.",
    });
  }
  return checkResult;
}
