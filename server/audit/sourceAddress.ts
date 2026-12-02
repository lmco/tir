import { isIP } from "node:net";

const MAX_HEADER_LENGTH = 512;

export interface SourceAddress {
  sourceIp: string | null;
  forwardedFor?: string;
}

/** A proxy may write an entry with a port, as a.b.c.d:port or [v6]:port. */
function forwardedAddress(entry: string | undefined) {
  const bare = entry
    ?.replace(/^\[(.+)\](:\d+)?$/, "$1")
    .replace(/^(\d+\.\d+\.\d+\.\d+):\d+$/, "$1");
  return bare && isIP(bare) ? bare : undefined;
}

/**
 * At depth 0 the socket peer is the source and the header is ignored. At depth N the source is
 * the entry N from the right, the one written by the outermost proxy the deployment trusts. An
 * entry that is not an IP address is not stored, and the socket peer is used in its place.
 */
export function resolveSourceAddress(
  socketAddress: string | undefined,
  forwardedForHeader: string | string[] | undefined,
  trustedProxyDepth: number,
): SourceAddress {
  const raw = [forwardedForHeader ?? []].flat().join(", ");
  const entries = raw
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);

  // A header shorter than the depth did not pass through every trusted proxy, so none of it is trusted.
  const forwarded =
    trustedProxyDepth > 0
      ? forwardedAddress(entries[entries.length - trustedProxyDepth])
      : undefined;
  // A dual-stack listener reports an IPv4 peer as ::ffff:a.b.c.d.
  const peer = socketAddress?.replace(/^::ffff:(?=\d+\.\d+\.\d+\.\d+$)/i, "");
  const sourceIp = forwarded ?? peer ?? null;

  if (!raw || raw === sourceIp) return { sourceIp };
  return { sourceIp, forwardedFor: raw.slice(0, MAX_HEADER_LENGTH) };
}
