import { randomBytes } from "crypto";
import { H3Event, setCookie, getCookie } from "h3";
import { DateTime } from "luxon";
import { Op, type Transaction } from "sequelize";
import { Session, User, UserRole } from "../../db/models";
import { auditSessionStart, auditSessionStartOn } from "../audit/audit";
import { requestContext } from "../utils/token";

export const SESSION_COOKIE_NAME = "tirsession";
const SESSION_EXPIRY_HOURS = 2;
const SESSION_EXTEND_THRESHOLD_HOURS = SESSION_EXPIRY_HOURS / 2;

export class SessionService {
  async createSession(
    user: { id: number; email: string },
    event: H3Event,
    data: Record<string, any> = {},
  ) {
    const id = await this.openSession(user, event, data);
    this.setSessionCookie(event, id);
    return id;
  }

  openSession(
    user: { id: number; email: string },
    event: H3Event,
    data: Record<string, any> = {},
    changeTransaction?: Transaction,
  ) {
    const authMethod = data.authMethod || "local";
    return auditSessionStart(
      event,
      this.loginEntry(user, authMethod),
      (transaction) => this.insertSession(user.id, { ...data, authMethod }, transaction),
      changeTransaction,
    );
  }

  openSessionOn(
    transaction: Transaction,
    user: { id: number; email: string },
    event: H3Event,
    data: Record<string, any> = {},
  ) {
    const authMethod = data.authMethod || "local";
    return auditSessionStartOn(
      event,
      this.loginEntry(user, authMethod),
      (sessionTransaction) =>
        this.insertSession(user.id, { ...data, authMethod }, sessionTransaction),
      transaction,
    );
  }

  private loginEntry(user: { id: number; email: string }, authMethod: string) {
    return {
      action: "auth.login",
      outcome: "success",
      actor: user,
      authMethod,
      target: { type: "User", id: user.id, label: user.email, affectedUserId: user.id },
    } as const;
  }

  setSessionCookie(event: H3Event, id: string) {
    // A session cookie with no maxAge: the Session row is the only clock, so an
    // extension written during server-side rendering needs no cookie to reach the browser.
    setCookie(event, SESSION_COOKIE_NAME, id, {
      httpOnly: true,
      path: "/",
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
    });
  }

  private async insertSession(
    UserId: number,
    data: Record<string, any>,
    transaction?: Transaction,
  ) {
    await Session.destroy({ where: { UserId }, transaction });

    const id = randomBytes(32).toString("hex");
    await Session.create(
      {
        id,
        UserId,
        expiresAt: DateTime.now().plus({ hours: SESSION_EXPIRY_HOURS }).toISO(),
        authMethod: data.authMethod,
        ipAddress: data.ipAddress,
        userAgent: data.userAgent,
        loginTime: DateTime.now().toISO(),
      },
      { transaction },
    );
    return id;
  }

  async validateSession(event: H3Event) {
    const id = getCookie(event, SESSION_COOKIE_NAME);
    if (!id) return null;

    const session = await Session.findOne({
      where: { id },
      include: [{ model: User, include: [UserRole] }],
    });

    if (!session) {
      return null;
    }

    const now = DateTime.now();
    const expiresAt = DateTime.fromISO(session.expiresAt);

    if (expiresAt < now) {
      await this.destroySession(id);

      logger.warning({
        service: "auth",
        message: "Rejected expired session",
        ...requestContext(event),
      });

      throw createError({
        statusCode: 401,
        statusMessage: "Unauthorized Access - Invalid or Expired Session",
        data: { code: "SESSION_EXPIRED" },
      });
    }

    // Extend only when less than half the lifetime remains to limit DB writes.
    const remaining = expiresAt.diff(now, "hours").hours;
    if (remaining < SESSION_EXTEND_THRESHOLD_HOURS) {
      const newExpiry = now.plus({ hours: SESSION_EXPIRY_HOURS }).toISO();
      await session.update({ expiresAt: newExpiry, lastUpdate: now.toISO() });
    }
    return session;
  }
  
  async destroySession(id: string) {
    await Session.destroy({ where: { id } });
  }

  async deleteOtherSessionsForUser(event: H3Event, userId: number, transaction?: Transaction) {
    const current = getCookie(event, SESSION_COOKIE_NAME) ?? "";
    await Session.destroy({ where: { UserId: userId, id: { [Op.ne]: current } }, transaction });
  }

  async deleteSessionsForUser(userId: number, transaction?: Transaction) {
    await Session.destroy({ where: { UserId: userId }, transaction });
  }
}
