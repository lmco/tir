/* eslint-disable camelcase */
import {
  System,
  Boundary,
  User,
  Boundary_User,
  Tier,
  Tier_User,
} from "../../db/models";
import { SessionService } from "../auth/sessionService";
import { assertAdminRole } from "../auth/adminRole";
import { setAuditActor, setTokenAuditActor } from "../audit/audit";
import { readBearerToken, requestContext, resolveToken } from "./token";
import { createApiError } from "./apiValidation";

export type RequestCredential = "session" | "token";

export const BOUNDARY_ROLE = { owner: 1, coOwner: 2, editor: 3, reviewer: 4 } as const;
export type BoundaryRoleId = (typeof BOUNDARY_ROLE)[keyof typeof BOUNDARY_ROLE];
export const BOUNDARY_MEMBERS: readonly BoundaryRoleId[] = Object.values(BOUNDARY_ROLE);
export const BOUNDARY_MANAGERS: readonly BoundaryRoleId[] = [
  BOUNDARY_ROLE.owner,
  BOUNDARY_ROLE.coOwner,
];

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

export async function userCheck(
  event: any,
  systemId?: string,
  boundaryId?: string | number,
  tierId?: string,
) {
  let BoundaryRoleId = null;
  let TierRoleId = null;
  let boundary = null;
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

  if (boundaryId) {
    boundary = await Boundary.findByPk(boundaryId, {
      attributes: ["id", "name"],
      include: [
        {
          model: Boundary_User,
        },
      ],
    });
  } else if (systemId) {
    const system = await System.findByPk(systemId);
    if (system) {
      boundary = await Boundary.findByPk(system.BoundaryId, {
        attributes: ["id", "name"],
        include: [
          {
            model: Boundary_User,
          },
        ],
      });
    } else {
      throw createError({
        statusCode: 401,
        statusMessage: "Unknown System.",
      });
    }
  }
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

  if (boundary) {
    const boundaryMember = boundary?.dataValues.Boundary_Users.find(
      (o: { UserId: number }) => o.UserId === userId,
    );
    if (boundaryMember) {
      BoundaryRoleId = boundaryMember.BoundaryRoleId;
    }
  }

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

export async function requireBoundaryRole(
  event: any,
  boundaryId: number,
  allowedRoles: readonly BoundaryRoleId[],
  refusal: string,
) {
  const checkResult = await userCheck(event, undefined, boundaryId);
  if (!allowedRoles.includes(checkResult.BoundaryRoleId)) {
    throw createApiError({
      statusCode: 403,
      code: "FORBIDDEN",
      message: refusal,
      requestId: event.context?.requestId,
    });
  }
  return checkResult;
}
