export function compareInstantsUnreadableLast(a: string, b: string, descending: boolean): number {
  const instantA = Date.parse(a);
  const instantB = Date.parse(b);
  const unreadableA = Number.isNaN(instantA);
  const unreadableB = Number.isNaN(instantB);
  if (unreadableA && unreadableB) return 0;
  if (unreadableA) return 1;
  if (unreadableB) return -1;
  return descending ? instantB - instantA : instantA - instantB;
}
