export type RedirectPurpose = "login" | "connect";

const CONNECT_MARK = "connect.";

export function redirectState(
  providerKey: string,
  random: string,
  purpose: RedirectPurpose = "login",
): string {
  return `${providerKey}~${purpose === "connect" ? CONNECT_MARK : ""}${random}`;
}

export function startedAsConnect(state: string): boolean {
  const tilde = state.indexOf("~");
  return tilde !== -1 && state.slice(tilde + 1).startsWith(CONNECT_MARK);
}
