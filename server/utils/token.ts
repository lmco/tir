import { createHash, randomBytes } from "crypto";
import type { H3Event } from "h3";
import { DateTime } from "luxon";
import { Token } from "../../db/models";
import { auditSettings } from "../audit/settings";
import { resolveSourceAddress } from "../audit/sourceAddress";

export const TOKEN_PREFIX = "tir_";
export const MAX_TOKEN_LIFETIME_DAYS = 365;
export const MAX_TOKENS_PER_USER = 20;
const PREFIX_VISIBLE_CHARS = 8;
const LAST_USED_WRITE_INTERVAL_SECONDS = 60;
const BEARER = /^Bearer\s+(\S+)$/i;

export const hashToken = (token: string): string =>
  createHash("sha256").update(token).digest("hex");

export const generateToken = () => {
  const token = `${TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`;
  return {
    token,
    tokenHash: hashToken(token),
    prefix: token.slice(0, TOKEN_PREFIX.length + PREFIX_VISIBLE_CHARS),
  };
};

export const tokenAuditTarget = (token: Token) => ({
  type: "Token",
  id: token.id,
  label: `${token.name} (${token.prefix})`,
  affectedUserId: token.UserId,
});

export const requestContext = (event: H3Event) => {
  const { req } = event.node;
  const { sourceIp } = resolveSourceAddress(
    req.socket?.remoteAddress,
    req.headers["x-forwarded-for"],
    auditSettings().trustedProxyDepth,
  );
  return { ipAddress: sourceIp, userAgent: getRequestHeader(event, "user-agent") };
};

export const readBearerToken = (event: H3Event): string | undefined => {
  const token = getRequestHeader(event, "authorization")?.match(BEARER)?.[1];
  return token?.startsWith(TOKEN_PREFIX) ? token : undefined;
};

export const resolveToken = async (rawToken: string, event: H3Event): Promise<Token | null> => {
  const prefix = rawToken.slice(0, TOKEN_PREFIX.length + PREFIX_VISIBLE_CHARS);
  const context = requestContext(event);
  const token = await Token.findOne({ where: { tokenHash: hashToken(rawToken) } });
  if (!token) {
    logger.warning({ service: "Token", message: `Rejected unknown token ${prefix}`, ...context });
    return null;
  }
  if (DateTime.fromISO(token.expiresAt) < DateTime.now()) {
    logger.warning({
      service: "Token",
      message: `Rejected expired token ${token.name} (${token.prefix}) for user ${token.UserId}`,
      expiresAt: token.expiresAt,
      ...context,
    });
    return null;
  }

  const now = DateTime.now();
  const lastUsed = token.lastUsedAt ? DateTime.fromISO(token.lastUsedAt) : null;
  if (!lastUsed || now.diff(lastUsed).as("seconds") >= LAST_USED_WRITE_INTERVAL_SECONDS) {
    await token.update({ lastUsedAt: now.toISO() }).catch((error) =>
      logger.warning({
        service: "Token",
        message: `Could not record the last use of token ${token.name} (${token.prefix}): ${error}`,
        ...context,
      }),
    );
  }
  logger.debug({
    service: "Token",
    message: `Authenticated user ${token.UserId} with token ${token.name} (${token.prefix})`,
    ...context,
  });
  return token;
};

export const parseExpiration = (value: unknown): DateTime | null => {
  if (typeof value !== "string" || value.length === 0) return null;
  const now = DateTime.now();
  const latest = now.plus({ days: MAX_TOKEN_LIFETIME_DAYS });
  const chosenDay = DateTime.fromISO(value);
  if (!chosenDay.isValid || chosenDay.endOf("day") <= now) return null;
  if (chosenDay.startOf("day") > latest) return null;
  return DateTime.min(chosenDay.endOf("day"), latest);
};
