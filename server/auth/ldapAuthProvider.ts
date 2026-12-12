import { Client, InvalidCredentialsError, type Entry } from "ldapts";
import { H3Event, H3Error } from "h3";
import { AuthProvider, type LoginPolicy } from "./authProvider";
import { GroupClaimExtractor } from "./groupClaimExtractor";
import {
  UAC_ACCOUNT_DISABLED,
  escapeFilter,
  fallbackEmail,
  ldapClientOptions,
  startTlsIfNeeded,
  firstAttr,
  allAttrs,
  directoryKey,
  directoryKeyAttribute,
} from "./ldapUtils";
import type { ExternalLoginProfile } from "./externalLogin";
import type { LDAPProviderConfig } from "~/types/auth";

type DirectoryProfile = Pick<ExternalLoginProfile, "email" | "firstName" | "lastName" | "name">;

const CONNECT_TIMEOUT_MS = 10_000;

export const NO_DIRECTORY_KEY_REFUSAL =
  "Your directory entry has no identifier TIR can use. Ask an administrator to check this sign-in provider.";

type LoginStage = "lookup" | "userBind" | "entryRead";

const STAGE_REFUSAL: Record<LoginStage, string> = {
  lookup: "directory lookup failed",
  userBind: "user bind failed",
  entryRead: "directory entry could not be read",
};

export class LDAPAuthProvider extends AuthProvider {
  private readonly config: LDAPProviderConfig & { password?: string };

  constructor(config: LDAPProviderConfig & { password?: string }) {
    super();
    this.config = config;
  }

  async init(): Promise<void> {}

  private reasonForError(stage: LoginStage, error: Error): string {
    if (stage === "userBind" && error instanceof InvalidCredentialsError) {
      return "invalid credentials";
    }
    logger.error({
      service: "auth",
      message: `LDAP '${this.config.label}' login could not be completed: ${error.message}`,
    });
    return STAGE_REFUSAL[stage];
  }

  private resolveGroupRole(groups: string[]): number | null {
    const mappingsRaw = (this.config.groupMappings || "").trim();
    if (!mappingsRaw) return null;
    const extractor = new GroupClaimExtractor({
      mode: "claim",
      claimPath: "",
      groupRoleMappings: GroupClaimExtractor.parseGroupMappings(mappingsRaw, "|"),
    });
    const roleIds = extractor.getAllMatchingRoles(groups);
    if (roleIds.includes(2)) return 2;
    if (roleIds.includes(1)) return 1;
    return null;
  }

  authenticate(event: H3Event, credentials: any): Promise<any> {
    if (this.config.template === "msad") {
      return this.authenticateMSAD(event, credentials);
    }
    return this.authenticateOpenLDAP(event, credentials);
  }

  private async authenticateOpenLDAP(event: H3Event, credentials: any): Promise<any> {
    const { username, password } = credentials;
    const { bindDn, password: ldapPassword, baseDn } = this.config;

    const refused = (reason: string, cause?: string) =>
      this.auditRefusedLogin(event, "ldap", reason, String(username), { cause });

    if (!this.config.url || !bindDn || !ldapPassword || !baseDn) {
      await refused("provider configuration incomplete");
      throw new H3Error("LDAP configuration is incomplete.");
    }

    const groupAttr = this.config.groupAttribute || "memberOf";
    const keyAttr = directoryKeyAttribute(this.config.template);
    let stage: LoginStage = "lookup";
    let client: Client | undefined;

    try {
      client = new Client(ldapClientOptions(this.config, CONNECT_TIMEOUT_MS));
      await startTlsIfNeeded(client, this.config);
      await client.bind(bindDn, ldapPassword);

      const { searchEntries } = await client.search(baseDn, {
        scope: "sub",
        filter: `(uid=${escapeFilter(username)})`,
        attributes: ["dn", "cn", "sn", "givenName", "mail", groupAttr, keyAttr],
      });

      if (searchEntries.length !== 1) {
        await refused("directory entry not found or not unique");
        return null;
      }

      const ldapUser = searchEntries[0] as Entry;
      stage = "userBind";
      await client.bind(ldapUser.dn, password);
      stage = "entryRead";

      const mails = allAttrs(ldapUser.mail).filter(Boolean);
      const profile = {
        email: mails.length ? mails : [fallbackEmail(username, this.config)],
        firstName: firstAttr(ldapUser.givenName, username),
        lastName: firstAttr(ldapUser.sn, "Unknown"),
        name: firstAttr(ldapUser.cn) || null,
      };

      const groups = allAttrs(ldapUser[groupAttr]).map((g) => g.toLowerCase());
      const userRoleId = this.resolveGroupRole(groups);

      logger.info({
        service: "auth",
        message: `LDAP '${
          this.config.label
        }' group resolution for ${username} -- groups=${JSON.stringify(
          groups,
        )}, role=${userRoleId}`,
      });

      if ((this.config.groupMappings || "").trim() && userRoleId === null) {
        await refused("not in a permitted group");
        throw new H3Error("Unauthorized: You do not belong to any permitted groups.");
      }

      const externalKey = directoryKey(ldapUser, keyAttr);
      if (!externalKey) return await this.refuseWithoutKey(refused, username, ldapUser.dn, keyAttr);
      return this.finalizeLogin(
        event,
        this.loginOf(externalKey, profile, groups, userRoleId),
        this.loginPolicy(),
      );
    } catch (error: any) {
      if (error instanceof H3Error) throw error;
      await refused(this.reasonForError(stage, error));
      return null;
    } finally {
      await client?.unbind();
    }
  }

  private async authenticateMSAD(event: H3Event, credentials: any): Promise<any> {
    const { username, password } = credentials;
    const { bindDn, password: ldapPassword, baseDn } = this.config;

    const refused = (reason: string, cause?: string) =>
      this.auditRefusedLogin(event, "ldap", reason, String(username), { cause });

    if (!this.config.url || !bindDn || !ldapPassword || !baseDn) {
      await refused("provider configuration incomplete");
      throw new H3Error("LDAP configuration is incomplete.");
    }

    const groupAttr = this.config.groupAttribute || "memberOf";
    const keyAttr = directoryKeyAttribute(this.config.template);
    let stage: LoginStage = "lookup";
    let client: Client | undefined;

    try {
      client = new Client(ldapClientOptions(this.config, CONNECT_TIMEOUT_MS));
      await startTlsIfNeeded(client, this.config);
      await client.bind(bindDn, ldapPassword);

      const escaped = escapeFilter(username);
      const filter = `(|(sAMAccountName=${escaped})(userPrincipalName=${escaped}))`;

      const { searchEntries } = await client.search(baseDn, {
        scope: "sub",
        filter,
        attributes: [
          "dn",
          "sAMAccountName",
          "userPrincipalName",
          "displayName",
          "givenName",
          "sn",
          "mail",
          "userAccountControl",
          groupAttr,
          keyAttr,
        ],
        explicitBufferAttributes: [keyAttr],
      });

      if (searchEntries.length !== 1) {
        await refused("directory entry not found or not unique");
        return null;
      }

      const adUser = searchEntries[0] as Entry;

      const uac = Number.parseInt(adUser.userAccountControl as string, 10);
      if (!Number.isNaN(uac) && uac & UAC_ACCOUNT_DISABLED) {
        await refused("directory account disabled");
        return null;
      }

      stage = "userBind";
      await client.bind(adUser.dn, password);
      stage = "entryRead";

      const groups = allAttrs(adUser[groupAttr]).map((g) => g.toLowerCase());
      const userRoleId = this.resolveGroupRole(groups);

      logger.info({
        service: "auth",
        message: `AD '${
          this.config.label
        }' group resolution for ${username} -- groups=${JSON.stringify(
          groups,
        )}, role=${userRoleId}`,
      });

      if ((this.config.groupMappings || "").trim() && userRoleId === null) {
        await refused("not in a permitted group");
        throw new H3Error("Unauthorized: You do not belong to any permitted groups.");
      }

      const externalKey = directoryKey(adUser, keyAttr);
      if (!externalKey) return await this.refuseWithoutKey(refused, username, adUser.dn, keyAttr);
      const profile = this.extractADProfile(adUser, username);
      return this.finalizeLogin(
        event,
        this.loginOf(externalKey, profile, groups, userRoleId),
        this.loginPolicy(),
      );
    } catch (error: any) {
      if (error instanceof H3Error) throw error;
      await refused(this.reasonForError(stage, error));
      return null;
    } finally {
      await client?.unbind();
    }
  }

  private async refuseWithoutKey(
    refused: (reason: string, cause: string) => Promise<void>,
    username: string,
    dn: string,
    keyAttr: string,
  ): Promise<never> {
    logger.error({
      service: "auth",
      message: `LDAP '${this.config.label}' refused ${username}: the directory entry ${dn} has no single ${keyAttr} value TIR can use. The directory must expose ${keyAttr} on every entry that signs in, readable by the bind account.`,
    });
    await refused("directory entry has no identifier", `no single ${keyAttr} value on ${dn}`);
    throw new H3Error(NO_DIRECTORY_KEY_REFUSAL);
  }

  private loginOf(
    externalKey: string,
    profile: DirectoryProfile,
    groups: string[],
    grantedRoleId: number | null,
  ): ExternalLoginProfile {
    return {
      kind: "ldap",
      providerUid: this.config.uid ?? "",
      externalKey,
      groups,
      grantedRoleId,
      ...profile,
    };
  }

  private loginPolicy(): LoginPolicy {
    return { requireVerifiedEmail: false, createAccounts: this.config.createAccounts };
  }

  private extractADProfile(adUser: Entry, username: string): DirectoryProfile {
    const displayName = firstAttr(adUser.displayName);
    const firstName = firstAttr(adUser.givenName) || displayName.split(" ")[0] || username;
    const lastName = firstAttr(adUser.sn) || displayName.split(" ").slice(1).join(" ") || "Unknown";

    const mails = allAttrs(adUser.mail).filter((mail) => mail.includes("@"));
    const principal = firstAttr(adUser.userPrincipalName);
    if (mails.length === 0 && principal.includes("@")) mails.push(principal);
    if (mails.length === 0) {
      mails.push(fallbackEmail(firstAttr(adUser.sAMAccountName) || username, this.config));
    }

    return { email: mails, firstName, lastName, name: displayName || null };
  }

  validateToken(_token: string): Promise<any> {
    return Promise.resolve(null);
  }
}
