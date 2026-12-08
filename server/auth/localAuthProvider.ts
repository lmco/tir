import { H3Event } from "h3";
import { User } from "../../db/models";
import { UserRole } from "../../db/models/userRole";
import { AuthProvider } from "./authProvider";
import { SessionService } from "./sessionService";
import { signInRefusal } from "./signInMethod";
import { verifyPassword } from "~/server/utils/hash";
import { audit } from "~/server/audit/audit";

const sessionService = new SessionService();
const config = useRuntimeConfig();

export class LocalAuthProvider extends AuthProvider {
  async init() {
    // nothing to do for local
  }

  constructor(private config: any) {
    super();
  }

  async authenticate(event: H3Event, credentials: { email: string; password: string }) {
    const { email, password } = credentials;

    const user = await User.findOne({ where: { email }, include: [UserRole] });
    const refused = (reason: string) =>
      audit(event, {
        action: "auth.login",
        outcome: "denied",
        target: { type: "User", id: user?.id, label: String(email), affectedUserId: user?.id },
        detail: { authMethod: "local", reason },
      });

    if (!user) {
      await refused("unknown account");
      throw createError({ statusCode: 401, statusMessage: "Invalid User or Password." });
    }
    if (!user.UserRole) {
      await refused("account has no role");
      throw createError({ statusCode: 401, statusMessage: "User Account Error." });
    }
    // The same answer as a wrong password, so the form does not reveal which emails have accounts.
    if (signInRefusal(user, "local") || !user.password) {
      await refused("not a local account");
      throw createError({ statusCode: 401, statusMessage: "Invalid User or Password." });
    }
    const validPassword = verifyPassword(password, user.password, user.salt, config.secret_key!);
    if (!validPassword) {
      await refused("wrong password");
      throw createError({ statusCode: 401, statusMessage: "Invalid User or Password." });
    }

    const sessionId = await sessionService.createSession(user, event);

    return { sessionId, userId: user.id };
  }

  validateToken(_token: string): Promise<any> {
    return Promise.reject(new Error("Token validation not implemented for LocalAuthProvider"));
  }
}
