export function requestsCompanyChange(requested: unknown, current: number | null): boolean {
  if (requested === undefined) return false;
  if (requested === null || current === null) return requested !== current;
  return Number(requested) !== current;
}
