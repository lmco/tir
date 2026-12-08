import { randomBytes } from "crypto";
import { H3Event, setCookie, getCookie } from "h3";
import { DateTime } from "luxon";
import { Session, User, UserRole } from "../../db/models";

const SESSION_COOKIE_NAME = "tirsession";
const SESSION_EXPIRY_HOURS = 2;
const SESSION_EXTEND_THRESHOLD_HOURS = SESSION_EXPIRY_HOURS / 2;

export class SessionService {
  async createSession(UserId: number, event: H3Event, data: Record<string, any> = {}) {
    await this.deleteSessionsForUser(UserId);

    const id = randomBytes(32).toString("hex");
    const expiresAt = DateTime.now().plus({ hours: SESSION_EXPIRY_HOURS }).toISO();

    await Session.create({
      id,
      UserId,
      expiresAt,
      authMethod: data.authMethod || "local",
      ipAddress: data.ipAddress,
      userAgent: data.userAgent,
      loginTime: DateTime.now().toISO(),
    });

    // A session cookie with no maxAge: the Session row is the only clock, so an
    // extension written during server-side rendering needs no cookie to reach the browser.
    setCookie(event, SESSION_COOKIE_NAME, id, {
      httpOnly: true,
      path: "/",
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
    });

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

      throw createError({
        statusCode: 401,
        statusMessage: "Unauthorized",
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

  async deleteSessionsForUser(userId: number) {
    await Session.destroy({ where: { UserId: userId } });
  }
}
