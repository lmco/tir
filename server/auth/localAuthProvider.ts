import { H3Event } from "h3";
import { User } from "../../db/models";
import { UserRole } from "../../db/models/userRole";
import { AuthProvider } from "./authProvider";
import { auditHeldLoginConnected, connectHeldLogin, finishHeldLoginConnect } from "./connectFlow";
import type { PendingConnectResult } from "./identityConnect";
import { signInAvailability } from "./identityGuard";
import { signInLocal, type LocalLoginRefusal } from "./localLogin";
import { SessionService } from "./sessionService";
import { audit } from "~/server/audit/audit";
import { loadAuthConfig } from "~/server/utils/config/authConfig";

const sessionService = new SessionService();
const config = useRuntimeConfig();

export const LOCAL_LOGIN_REFUSAL = "Invalid User or Password.";

type Refusal = LocalLoginRefusal | "noRole";

const REFUSAL_REASONS: Record<Refusal, string> = {
  unknownEmail: "unknown account",
  localSignInOff: "local sign-in off",
  noPassword: "no password",
  wrongPassword: "wrong password",
  noRole: "account has no role",
};

class RefusedLogin extends Error {
  constructor(
    readonly reason: Refusal,
    readonly userId: number | null,
  ) {
    super(reason);
  }
}

export class LocalAuthProvider extends AuthProvider {
  init() {
    return Promise.resolve();
  }

  constructor(private config: any) {
    super();
  }

  async authenticate(event: H3Event, credentials: { email: string; password: string }) {
    const { email, password } = credentials;
    const authConfig = await loadAuthConfig();
    const settings = {
      secretKey: config.secret_key!,
      available: signInAvailability(authConfig),
    };

    let signedIn: { user: User; sessionId: string; held: PendingConnectResult };
    try {
      signedIn = await User.sequelize!.transaction(async (transaction) => {
        const result = await signInLocal({ email, password }, settings, transaction);
        if (result.outcome === "refused") throw new RefusedLogin(result.reason, result.userId);
        const role = await UserRole.findByPk(result.user.UserRoleId, { transaction });
        if (!role) throw new RefusedLogin("noRole", result.user.id);
        const held = await connectHeldLogin(event, result.user.id, authConfig, transaction);
        const sessionId =
          held.outcome === "connected"
            ? await sessionService.openSession(result.user, event, {}, transaction)
            : await sessionService.openSessionOn(transaction, result.user, event);
        if (held.outcome === "connected") {
          const session = { id: sessionId, authMethod: "local" };
          await auditHeldLoginConnected(event, result.user, session, held, transaction);
        }
        return { user: result.user, sessionId, held };
      });
    } catch (error) {
      if (!(error instanceof RefusedLogin)) throw error;
      return this.refuse(event, email, error);
    }

    const session = { id: signedIn.sessionId, authMethod: "local" };
    const connect = await finishHeldLoginConnect(event, signedIn.user, session, signedIn.held);
    sessionService.setSessionCookie(event, signedIn.sessionId);
    return { sessionId: signedIn.sessionId, userId: signedIn.user.id, connect };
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
