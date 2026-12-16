import { isIP } from "node:net";

const MAX_HEADER_LENGTH = 512;

export interface SourceAddress {
  sourceIp: string | null;
  forwardedFor?: string;
}

function ipWithoutPort(entry: string | undefined) {
  const bare = entry
    ?.replace(/^\[(.+)\](:\d+)?$/, "$1")
    .replace(/^(\d+\.\d+\.\d+\.\d+):\d+$/, "$1");
  return bare && isIP(bare) ? bare : undefined;
}

const withoutIpv4MappedPrefix = (address: string) =>
  address.replace(/^::ffff:(?=\d+\.\d+\.\d+\.\d+$)/i, "");

export function resolveSourceAddress(
  socketAddress: string | undefined,
  forwardedForHeader: string | string[] | undefined,
  trustedProxyDepth: number,
): SourceAddress {
  const raw = [forwardedForHeader ?? []].flat().join(", ");
  const entries = raw.split(",").map((entry) => entry.trim());

  const forwarded =
    trustedProxyDepth > 0 ? ipWithoutPort(entries[entries.length - trustedProxyDepth]) : undefined;
  const peer = socketAddress && withoutIpv4MappedPrefix(socketAddress);
  const sourceIp = forwarded ?? peer ?? null;

  if (!raw || raw === sourceIp) return { sourceIp };
  return { sourceIp, forwardedFor: raw.slice(0, MAX_HEADER_LENGTH) };
}
