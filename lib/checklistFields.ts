export function asList<T>(value: T | T[] | undefined): T[] {
  return value == null ? [] : Array.isArray(value) ? value : [value];
}

// XML 1.0 Char production, including supplementary Unicode characters.
export function cleanXml(xml: string): string {
  // eslint-disable-next-line no-control-regex
  return xml.replace(/[^\x09\x0A\x0D\x20-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, "");
}

export function readSeverity(overrides?: { severity?: { severity?: string; reason?: string } }) {
  const severity = overrides?.severity?.severity || null;
  return { severity, reason: severity ? overrides?.severity?.reason ?? null : null };
}
