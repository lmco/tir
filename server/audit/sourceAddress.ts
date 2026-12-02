const MAX_HEADER_LENGTH = 512;

export interface SourceAddress {
  sourceIp: string | null;
  forwardedFor?: string;
}

/**
 * At depth 0 the socket peer is the source and the header is ignored. At depth N the source is
 * the entry N from the right, the one written by the outermost proxy the deployment trusts.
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
  const forwarded = trustedProxyDepth > 0 ? entries[entries.length - trustedProxyDepth] : undefined;
  // A dual-stack listener reports an IPv4 peer as ::ffff:a.b.c.d.
  const peer = socketAddress?.replace(/^::ffff:(?=\d+\.\d+\.\d+\.\d+$)/i, "");
  const sourceIp = forwarded ?? peer ?? null;

  if (!raw || raw === sourceIp) return { sourceIp };
  return { sourceIp, forwardedFor: raw.slice(0, MAX_HEADER_LENGTH) };
}
