import { H3Event, H3Error, getQuery } from "h3";
import {
  AuthProvider,
  emailVerifiedClaim,
  NO_VERIFIED_EMAIL_TEST_WARNING,
  testLoginWarning,
} from "./authProvider";
import type { ExternalLoginProfile } from "./externalLogin";
import { LoginRefusedError, ProviderUnreachableError } from "./loginRefusal";
import type { TestLoginResult } from "./authProvider";
import { redirectState, type RedirectPurpose } from "./redirectState";
import type { OAuthProviderConfig, OAuthProviderType } from "~/types/auth";

interface GroupMapping {
  identifier: string;
  userRoleId: number;
}

type UserProfile = Pick<
  ExternalLoginProfile,
  "externalKey" | "email" | "emailVerified" | "firstName" | "lastName" | "name"
> & { email: string };

export const KNOWN_PROVIDERS: Record<
  Exclude<OAuthProviderType, "custom">,
  {
    authorize: (base: string) => string;
    token: (base: string) => string;
    apiBase: (base: string) => string;
    health: (base: string) => string;
    scope: string;
  }
> = {
  github: {
    authorize: () => "https://github.com/login/oauth/authorize",
    token: () => "https://github.com/login/oauth/access_token",
    apiBase: () => "https://api.github.com",
    health: () => "https://api.github.com",
    scope: "read:user user:email read:org",
  },
  gitlab: {
    authorize: (base) => `${base || "https://gitlab.com"}/oauth/authorize`,
    token: (base) => `${base || "https://gitlab.com"}/oauth/token`,
    apiBase: (base) => `${base || "https://gitlab.com"}/api/v4`,
    health: (base) => `${base || "https://gitlab.com"}/api/v4/version`,
    scope: "read_user read_api",
  },
  bitbucket: {
    authorize: () => "https://bitbucket.org/site/oauth2/authorize",
    token: () => "https://bitbucket.org/site/oauth2/access_token",
    apiBase: () => "https://api.bitbucket.org/2.0",
    health: () => "https://api.bitbucket.org/2.0/",
    scope: "account email",
  },
};

const VERIFIED_ADDRESS_ONLY: OAuthProviderType[] = ["github", "bitbucket"];

export const DEFAULT_CUSTOM_SCOPE = "openid profile email";

export class OAuthAuthProvider extends AuthProvider {
  private readonly config: OAuthProviderConfig & { secret?: string };
  private groupMappings: GroupMapping[] = [];

  constructor(config: OAuthProviderConfig & { secret?: string }) {
    super();
    this.config = config;
  }

  init(): Promise<void> {
    this.groupMappings = parseGroupMappings(this.config.groupMappings);
    logger.debug({
      service: "auth",
      message: `OAuth '${this.config.label}' (${this.config.id}, ${this.config.providerType}) initialized with ${this.groupMappings.length} group mappings`,
    });
    return Promise.resolve();
  }

  authenticate(event: H3Event, credentials?: { purpose?: RedirectPurpose }): Promise<any> {
    const { providerType, baseUrl, clientId, callback } = this.config;

    let authorizeUrl: string;
    let scope: string;

    if (providerType === "custom") {
      if (!this.config.authorizationUrl) throw new H3Error("Custom OAuth: authorizationUrl is required.");
      authorizeUrl = this.config.authorizationUrl;
      scope = this.config.scope.trim() || DEFAULT_CUSTOM_SCOPE;
    } else {
      const p = KNOWN_PROVIDERS[providerType];
      authorizeUrl = p.authorize(baseUrl);
      scope = p.scope;
    }

    const randomState = generateRandomState();
    const state = redirectState(`oauth:${this.config.id}`, randomState, credentials?.purpose);

    const params = new URLSearchParams({
      response_type: "code",
      client_id: clientId,
      redirect_uri: callback,
      scope,
      state,
    });
    event.context.auth = { state };
    return Promise.resolve({ redirect: `${authorizeUrl}?${params}` });
  }

  private async resolveFromCode(event: H3Event) {
    const { state } = event.context.auth || {};
    if (!state) throw new Error("Missing state in OAuth callback.");

    const query = getQuery(event);
    const code = typeof query.code === "string" ? query.code : null;
    const returnedState = typeof query.state === "string" ? query.state : null;

    if (!code) throw new Error("No authorization code in OAuth callback.");
    if (returnedState !== state) throw new Error("State mismatch in OAuth callback.");

    const { providerType } = this.config;
    let profile: UserProfile;
    let userGroups: string[];

    if (providerType === "github") {
      const token = await this.exchangeToken(code, "post");
      profile = await this.fetchGitHubProfile(token);
      userGroups = await this.fetchGitHubGroups(token, profile.email);
    } else if (providerType === "gitlab") {
      const token = await this.exchangeToken(code, "post");
      profile = await this.fetchGitLabProfile(token);
      userGroups = await this.fetchGitLabGroups(token, profile.email);
    } else if (providerType === "bitbucket") {
      const token = await this.exchangeToken(code, "basic");
      profile = await this.fetchBitbucketProfile(token);
      userGroups = await this.fetchBitbucketGroups(token, profile.email);
    } else {
      const token = await this.exchangeToken(code, "post");
      const userInfo = await this.fetchUserInfo(this.config.userInfoUrl, token);
      profile = extractCustomProfile(userInfo);
      userGroups = extractClaimGroups(userInfo, this.config.groupClaimPath);
    }

    return { profile, userGroups };
  }

  async handleCallback(event: H3Event) {
    const resolved = await this.resolveFromCode(event).catch(async (error) => {
      await this.auditRefusedLogin(event, "oauth", "callback rejected", "", {
        cause: error.message,
      });
      throw error;
    });
    const { profile, userGroups } = resolved;
    let userRoleId: number | null;
    try {
      userRoleId = resolveRole(userGroups, this.groupMappings, this.config.groupMappings);
    } catch (error) {
      await this.auditRefusedLogin(event, "oauth", "not in a permitted group", profile.email);
      throw error;
    }
    const login = {
      kind: "oauth" as const,
      providerUid: this.config.uid ?? "",
      groups: userGroups,
      grantedRoleId: userRoleId,
      ...profile,
    };
    const { requireVerifiedEmail, createAccounts } = this.config;
    return this.finalizeLogin(event, login, { requireVerifiedEmail, createAccounts });
  }

  async handleTestCallback(event: H3Event): Promise<TestLoginResult> {
    const { profile, userGroups } = await this.resolveFromCode(event);
    const userRoleId = resolveRoleQuiet(userGroups, this.groupMappings);
    const denied = this.config.groupMappings.length > 0 && userRoleId === null;
    return {
      providerId: this.config.id,
      email: profile.email,
      firstName: profile.firstName,
      lastName: profile.lastName,
      groups: userGroups,
      userRoleId,
      denied,
      warning: oauthTestLoginWarning(
        this.config.providerType,
        profile,
        this.config.requireVerifiedEmail,
      ),
    };
  }

  private async exchangeToken(code: string, method: "post" | "basic"): Promise<string> {
    const { clientId, secret, callback } = this.config;
    const providerType = this.config.providerType;

    let tokenUrl: string;
    if (providerType === "custom") {
      if (!this.config.tokenUrl) throw new H3Error("Custom OAuth: tokenUrl is required.");
      tokenUrl = this.config.tokenUrl;
    } else {
      tokenUrl = KNOWN_PROVIDERS[providerType].token(
        this.config.baseUrl,
      );
    }

    // RFC 6749 section 4.1.3: the token request is always form encoded. Only the client
    // authentication differs: credentials in the body (client_secret_post) or Basic auth.
    const body = new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: callback });
    const headers: Record<string, string> = {
      "Content-Type": "application/x-www-form-urlencoded",
      Accept: "application/json",
    };
    if (method === "basic") {
      headers.Authorization = `Basic ${Buffer.from(`${clientId}:${secret ?? ""}`).toString("base64")}`;
    } else {
      body.set("client_id", clientId);
      body.set("client_secret", secret ?? "");
    }

    const res = await reach(tokenUrl, { method: "POST", headers, body: body.toString() });

    if (!res.ok) throw new Error(`OAuth token exchange failed: ${res.status}`);
    const data = await res.json();
    if (data.error) throw new Error(`OAuth token error: ${data.error_description || data.error}`);
    if (!data.access_token) throw new Error("No access_token in OAuth response.");
    return data.access_token;
  }

  private async fetchGitHubProfile(token: string): Promise<UserProfile> {
    const api = KNOWN_PROVIDERS.github.apiBase("");
    const headers = githubHeaders(token);
    const res = await reach(`${api}/user`, { headers });
    if (!res.ok) throw new Error("Failed to fetch GitHub user info.");
    const u = await res.json();

    // The public profile email is a display choice and need not be the primary address.
    const emailRes = await reach(`${api}/user/emails`, { headers });
    const emails: any[] = emailRes.ok ? await emailRes.json() : [];
    const email: string = emails.find((e) => e.primary && e.verified)?.email ?? "";
    return {
      externalKey: accountId(u.id, "GitHub"),
      email,
      emailVerified: email ? true : null,
      name: u.name || null,
      ...splitName(u.name || u.login),
    };
  }

  private async fetchGitHubGroups(token: string, email: string): Promise<string[]> {
    if (this.groupMappings.length === 0) return [];
    const api = KNOWN_PROVIDERS.github.apiBase("");
    const teams = await fetchPages(`${api}/user/teams`, githubHeaders(token), (page) => page);
    if (!teams) {
      logger.warning({ service: "auth", message: `Could not fetch GitHub teams for ${email}` });
      throw new LoginRefusedError("githubTeamsUnknown");
    }
    const groups = teams.map((t) => `${t.organization?.login?.toLowerCase()}/${t.slug?.toLowerCase()}`);
    logger.debug({
      service: "auth",
      message: `GitHub teams for ${email}: [${groups.join(", ") || "none"}]`,
    });
    return groups;
  }

  private async fetchGitLabProfile(token: string): Promise<UserProfile> {
    const api = KNOWN_PROVIDERS.gitlab.apiBase(this.config.baseUrl);
    const res = await reach(`${api}/user`, { headers: bearerHeaders(token) });
    if (!res.ok) throw new Error("Failed to fetch GitLab user info.");
    const u = await res.json();
    return {
      externalKey: accountId(u.id, "GitLab"),
      email: u.email ?? "",
      emailVerified: Boolean(u.confirmed_at),
      name: u.name || null,
      ...splitName(u.name || u.username),
    };
  }

  private async fetchGitLabGroups(token: string, email: string): Promise<string[]> {
    if (this.groupMappings.length === 0) return [];
    const api = KNOWN_PROVIDERS.gitlab.apiBase(this.config.baseUrl);
    const groups = await fetchPages(`${api}/groups?min_access_level=10`, bearerHeaders(token), (page) => page);
    if (!groups) {
      logger.warning({ service: "auth", message: `Could not fetch GitLab groups for ${email}` });
      throw new LoginRefusedError("gitlabGroupsUnknown");
    }
    return groups.map((g) => g.full_path?.toLowerCase());
  }

  private async fetchBitbucketProfile(token: string): Promise<UserProfile> {
    const api = KNOWN_PROVIDERS.bitbucket.apiBase("");
    const headers = bearerHeaders(token);
    const res = await reach(`${api}/user`, { headers });
    if (!res.ok) throw new Error("Failed to fetch Bitbucket user info.");
    const u = await res.json();

    const emailRes = await reach(`${api}/user/emails`, { headers });
    if (!emailRes.ok) throw new Error("Failed to fetch Bitbucket user emails.");
    const emailData = await emailRes.json();
    const email: string =
      emailData.values?.find((e: any) => e.is_primary && e.is_confirmed)?.email ?? "";
    return {
      externalKey: accountId(u.uuid, "Bitbucket"),
      email,
      emailVerified: email ? true : null,
      name: u.display_name || null,
      ...splitName(u.display_name || u.username),
    };
  }

  private async fetchBitbucketGroups(token: string, email: string): Promise<string[]> {
    if (this.groupMappings.length === 0) return [];
    const api = KNOWN_PROVIDERS.bitbucket.apiBase("");
    const values = await fetchBitbucketPages(`${api}/user/permissions/workspaces`, bearerHeaders(token));
    if (!values) {
      logger.warning({ service: "auth", message: `Could not fetch Bitbucket workspaces for ${email}` });
      throw new LoginRefusedError("bitbucketWorkspacesUnknown");
    }
    return values.map((v: any) => v.workspace?.slug?.toLowerCase());
  }

  private async fetchUserInfo(userInfoUrl: string, token: string): Promise<any> {
    if (!userInfoUrl) throw new H3Error("Custom OAuth: userInfoUrl is required.");
    const res = await reach(userInfoUrl, { headers: bearerHeaders(token) });
    if (!res.ok) throw new Error(`Failed to fetch user info from ${userInfoUrl}: ${res.status}`);
    return res.json();
  }

}

async function reach(url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(url, init);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new ProviderUnreachableError(message, { cause: error });
  }
}

const PAGE_SIZE = 100;
const MAX_PAGES = 10;

/** Every item across page-numbered results, or null when a page fails or the list is longer than the cap. */
export async function fetchPages(
  url: string,
  headers: Record<string, string>,
  items: (page: any) => any[],
): Promise<any[] | null> {
  const all: any[] = [];
  const sep = url.includes("?") ? "&" : "?";
  for (let page = 1; page <= MAX_PAGES; page++) {
    const res = await reach(`${url}${sep}per_page=${PAGE_SIZE}&page=${page}`, { headers });
    if (!res.ok) return null;
    const batch = items(await res.json());
    all.push(...batch);
    if (batch.length < PAGE_SIZE) return all;
  }
  // A partial list could be missing the group that grants a role, so it is treated as no answer.
  return null;
}

/** Every value across Bitbucket's cursor-style pages, or null when a page fails or pages remain at the cap. */
async function fetchBitbucketPages(url: string, headers: Record<string, string>): Promise<any[] | null> {
  const all: any[] = [];
  let next: string | undefined = `${url}?pagelen=${PAGE_SIZE}`;
  for (let page = 1; next && page <= MAX_PAGES; page++) {
    const res = await reach(next, { headers });
    if (!res.ok) return null;
    const data = await res.json();
    all.push(...(data.values || []));
    next = data.next;
  }
  return next ? null : all;
}

function parseGroupMappings(raw: string): GroupMapping[] {
  return raw
    .split(",")
    .filter(Boolean)
    .map((entry) => {
      const lastColon = entry.lastIndexOf(":");
      return {
        identifier: entry.slice(0, lastColon).trim().toLowerCase(),
        userRoleId: Number.parseInt(entry.slice(lastColon + 1).trim(), 10),
      };
    });
}

function resolveRole(
  userGroups: string[],
  mappings: GroupMapping[],
  rawMappings: string,
): number | null {
  if (mappings.length === 0) return null;

  const mappingSummary = mappings.map((m) => `${m.identifier}->${m.userRoleId}`).join(", ");
  logger.debug({
    service: "auth",
    message: `OAuth role resolution -- user groups: [${userGroups.join(", ") || "none"}], mappings: [${mappingSummary}]`,
  });

  let userRoleId: number | null = null;
  for (const group of userGroups) {
    for (const mapping of mappings) {
      if (group === mapping.identifier) {
        // Least-privilege: User (2) takes precedence over Admin (1) when multiple match
        if (userRoleId === null || (userRoleId !== 2 && mapping.userRoleId === 2)) {
          userRoleId = mapping.userRoleId;
        }
      }
    }
  }

  if (rawMappings && !userRoleId) {
    throw new LoginRefusedError("notInPermittedGroup");
  }
  return userRoleId;
}

function resolveRoleQuiet(userGroups: string[], mappings: GroupMapping[]): number | null {
  if (mappings.length === 0) return null;
  let userRoleId: number | null = null;
  for (const group of userGroups) {
    for (const mapping of mappings) {
      if (group === mapping.identifier) {
        if (userRoleId === null || (userRoleId !== 2 && mapping.userRoleId === 2)) {
          userRoleId = mapping.userRoleId;
        }
      }
    }
  }
  return userRoleId;
}

function oauthTestLoginWarning(
  providerType: OAuthProviderType,
  profile: UserProfile,
  requireVerifiedEmail: boolean,
): string | undefined {
  if (!profile.email && VERIFIED_ADDRESS_ONLY.includes(providerType)) {
    return NO_VERIFIED_EMAIL_TEST_WARNING;
  }
  return testLoginWarning(profile, requireVerifiedEmail);
}

function accountId(id: unknown, provider: string): string {
  if (typeof id === "number" || (typeof id === "string" && id)) return String(id);
  throw new Error(`${provider} user info has no account id.`);
}

function extractCustomProfile(userInfo: any): UserProfile {
  const email = typeof userInfo.email === "string" ? userInfo.email : "";
  const firstName =
    userInfo.given_name || userInfo.first_name || (userInfo.name || "").split(" ")[0] || "Unknown";
  const lastName =
    userInfo.family_name ||
    userInfo.last_name ||
    (userInfo.name || "").split(" ").slice(1).join(" ") ||
    "Unknown";
  return {
    externalKey: accountId(userInfo.sub ?? userInfo.id, "Custom OAuth"),
    email,
    emailVerified: emailVerifiedClaim(userInfo),
    name: userInfo.name || null,
    firstName,
    lastName,
  };
}

function extractClaimGroups(userInfo: any, claimPath: string): string[] {
  if (!claimPath) return [];
  const value = claimPath.split(".").reduce((cur: any, key) => cur?.[key], userInfo);
  if (!Array.isArray(value)) return [];
  return value.filter((v) => typeof v === "string").map((v) => v.replace(/^\//, "").toLowerCase());
}

function splitName(fullName: string): { firstName: string; lastName: string } {
  const parts = (fullName || "").split(" ");
  return { firstName: parts[0] || "Unknown", lastName: parts.slice(1).join(" ") || "Unknown" };
}

function bearerHeaders(token: string) {
  return { Authorization: `Bearer ${token}`, Accept: "application/json", "User-Agent": "TIR-Auth" };
}

function githubHeaders(token: string) {
  return { ...bearerHeaders(token), "X-GitHub-Api-Version": "2022-11-28" };
}

function generateRandomState(): string {
  const array = new Uint8Array(16);
  crypto.getRandomValues(array);
  return Array.from(array, (b) => b.toString(16).padStart(2, "0")).join("");
}
