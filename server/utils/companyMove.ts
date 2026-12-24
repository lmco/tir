export function requestsCompanyChange(
  requested: number | null | undefined,
  current: number | null,
): boolean {
  return requested !== undefined && requested !== current;
}
