type Timestamp = string | null | undefined;

export function latestByInstant(timestamps: Iterable<Timestamp>): string | null {
  let latest: string | null = null;
  let latestTime = -Infinity;

  for (const timestamp of timestamps) {
    const time = Date.parse(timestamp ?? "");
    if (Number.isNaN(time) || time <= latestTime) continue;

    latest = timestamp as string;
    latestTime = time;
  }
  return latest;
}
