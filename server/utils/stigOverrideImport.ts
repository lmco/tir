export type ImportedStigOverride = {
  id: number;
  type: string;
  value: string;
  lastUpdate?: string | null;
  SystemId: number | null;
  StigDatumId: number;
};

const updatedAt = (override: ImportedStigOverride) => {
  const time = Date.parse(override.lastUpdate ?? "");
  return Number.isNaN(time) ? -Infinity : time;
};

const isNewer = (candidate: ImportedStigOverride, current: ImportedStigOverride) => {
  const candidateTime = updatedAt(candidate);
  const currentTime = updatedAt(current);
  if (candidateTime !== currentTime) return candidateTime > currentTime;
  return candidate.id > current.id;
};

/**
 * Picks one override per (type, StigDatumId) for a system, by the rule the
 * StigOverrideCompositeKey migration uses: latest lastUpdate, then highest id.
 */
export function latestOverridesForSystem(
  overrides: ImportedStigOverride[],
  systemId: number,
): ImportedStigOverride[] {
  const winners = new Map<string, ImportedStigOverride>();
  for (const override of overrides) {
    if (override.SystemId !== systemId) continue;

    const key = `${override.type}\u0000${override.StigDatumId}`;
    const current = winners.get(key);
    if (!current || isNewer(override, current)) winners.set(key, override);
  }
  return [...winners.values()];
}
