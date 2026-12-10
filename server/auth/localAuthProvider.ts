import { H3Event } from "h3";
import { Identity, User } from "../../db/models";
import { UserRole } from "../../db/models/userRole";
import { AuthProvider } from "./authProvider";
import { signInAvailability } from "./identityGuard";
import { signInLocal, type LocalLoginRefusal } from "./localLogin";
import { SessionService } from "./sessionService";
import { audit } from "~/server/audit/audit";
import { auditSettings } from "~/server/audit/settings";
import { loadAuthConfig } from "~/server/utils/config/authConfig";

const sessionService = new SessionService();
const config = useRuntimeConfig();

export const LOCAL_LOGIN_REFUSAL = "Invalid User or Password.";

type Refusal = LocalLoginRefusal | "noRole" | "passwordChangedDuringLogin";

const REFUSAL_REASONS: Record<Refusal, string> = {
  unknownEmail: "unknown account",
  localSignInOff: "local sign-in off",
  noPassword: "no password",
  wrongPassword: "wrong password",
  noRole: "account has no role",
  passwordChangedDuringLogin: "password changed during login",
};

class RefusedLogin extends Error {
  constructor(
    readonly reason: Refusal,
    readonly userId: number | null,
  ) {
    super(reason);
  }
}

const currentSecretOf = async (userId: number) =>
  (await Identity.findOne({ where: { UserId: userId, kind: "local" }, attributes: ["secret"] }))
    ?.secret ?? null;

export class LocalAuthProvider extends AuthProvider {
  init() {
    return Promise.resolve();
  }

  constructor(private config: any) {
    super();
  }

  async authenticate(event: H3Event, credentials: { email: string; password: string }) {
    const { email, password } = credentials;
    const settings = {
      secretKey: config.secret_key!,
      available: signInAvailability(await loadAuthConfig()),
    };
    const sessionInCheckTransaction = auditSettings().failurePolicy === "strict";

    let signedIn: { user: User; secret: string | null; sessionId: string | null };
    try {
      signedIn = await User.sequelize!.transaction(async (transaction) => {
        const result = await signInLocal({ email, password }, settings, transaction);
        if (result.outcome === "refused") throw new RefusedLogin(result.reason, result.userId);
        const role = await UserRole.findByPk(result.user.UserRoleId, { transaction });
        if (!role) throw new RefusedLogin("noRole", result.user.id);
        const sessionId = sessionInCheckTransaction
          ? await sessionService.openSession(result.user, event, {}, transaction)
          : null;
        return { user: result.user, secret: result.identity.secret, sessionId };
      });
    } catch (error) {
      if (!(error instanceof RefusedLogin)) throw error;
      return this.refuse(event, email, error);
    }

    const { user } = signedIn;
    if (signedIn.sessionId) {
      sessionService.setSessionCookie(event, signedIn.sessionId);
      return { sessionId: signedIn.sessionId, userId: user.id };
    }

    const sessionId = await sessionService.createSession(user, event);
    if ((await currentSecretOf(user.id)) !== signedIn.secret) {
      await sessionService.destroySession(sessionId);
      return this.refuse(event, email, new RefusedLogin("passwordChangedDuringLogin", user.id));
    }
    return { sessionId, userId: user.id };
  }

  private async refuse(event: H3Event, email: string, refusal: RefusedLogin): Promise<never> {
    const userId = refusal.userId ?? undefined;
    await audit(event, {
      action: "auth.login",
      outcome: "denied",
      target: { type: "User", id: userId, label: String(email), affectedUserId: userId },
      detail: { authMethod: "local", reason: REFUSAL_REASONS[refusal.reason] },
    });
    throw createError({ statusCode: 401, statusMessage: LOCAL_LOGIN_REFUSAL });
  }

  validateToken(_token: string): Promise<any> {
    return Promise.reject(new Error("Token validation not implemented for LocalAuthProvider"));
  }
}
