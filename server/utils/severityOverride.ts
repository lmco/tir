interface SeverityOverrideFields {
  severityOverride?: string | null;
  severityOverrideJustification?: string | null;
}

function isBlank(value: unknown) {
  return typeof value !== "string" || value.trim() === "";
}

/** An omitted field in `requested` means the stored value is kept. */
export function severityOverrideNeedsJustification(
  stored: SeverityOverrideFields,
  requested: SeverityOverrideFields,
) {
  const override =
    requested.severityOverride === undefined ? stored.severityOverride : requested.severityOverride;

  if (!override) {
    return false;
  }

  const overrideChanged = override !== stored.severityOverride;

  if (overrideChanged) {
    return isBlank(requested.severityOverrideJustification);
  }

  const justification =
    requested.severityOverrideJustification === undefined
      ? stored.severityOverrideJustification
      : requested.severityOverrideJustification;
  const justificationRemoved =
    isBlank(justification) && !isBlank(stored.severityOverrideJustification);

  return justificationRemoved;
}
