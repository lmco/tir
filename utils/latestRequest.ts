export type LatestResult<T> = { kind: "settled"; value: T } | { kind: "superseded" };

/** Runs requests so that only the one started last settles, whether it succeeds or fails. */
export function latestRequest() {
  let latest = 0;
  return async <T>(load: () => Promise<T>): Promise<LatestResult<T>> => {
    const request = ++latest;
    try {
      const value = await load();
      return request === latest ? { kind: "settled", value } : { kind: "superseded" };
    } catch (error) {
      if (request !== latest) return { kind: "superseded" };
      throw error;
    }
  };
}
