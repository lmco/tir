import { describe, expect, test } from "vitest";
import { signInAvailability, type GuardUser } from "../../../server/auth/identityGuard";
import {
  atOrAfter,
  decideReset,
  guardAfterReset,
  type DatedToken,
  type PreviewedBind,
  type ResetCandidate,
} from "../../../server/auth/resetDecision";
import { authConfig } from "../helpers/identityDb";

const OIDC = "uid-oidc";
const LDAP = "uid-ldap";
const ADMIN = 1;
const ANN = 10;
const OTHER_ADMIN = 20;
const SECRET = "$pbkdf2-sha256$i=600000,pepper=hmac-sha256$c2FsdA$aGFzaA";

const BOUND_AT = "2026-12-10T15:00:00.000Z";
const BEFORE_IN_UTC = "2026-12-10T14:59:59.999Z";
const SINCE_IN_UTC = "2026-12-10T15:00:00.000Z";
const SINCE_IN_DENVER_TEXT_SORTS_BEFORE = "2026-12-10T09:00:00.000-07:00";
const BEFORE_IN_BERLIN_TEXT_SORTS_AFTER = "2026-12-10T16:30:00.000+02:00";

const AVAILABLE = signInAvailability(
  authConfig([
    { kind: "oidc", uid: OIDC },
    { kind: "ldap", uid: LDAP },
  ]),
);

const candidate = (fields: Partial<ResetCandidate>): ResetCandidate => ({
  id: 0,
  UserId: ANN,
  kind: "oidc",
  providerUid: null,
  externalKey: null,
  secret: null,
  placeholder: false,
  pinnedProviderUids: [],
  boundAt: null,
  passwordChangedAt: null,
  creationDate: "2026-12-01T00:00:00.000Z",
  rejectedKeys: [],
  ...fields,
});

const wronglyBound = (fields: Partial<ResetCandidate> = {}) =>
  candidate({
    id: 1,
    placeholder: true,
    pinnedProviderUids: [OIDC],
    providerUid: OIDC,
    externalKey: "sub-wrong-person",
    boundAt: BOUND_AT,
    ...fields,
  });

const connectedAt = (id: number, creationDate: string, fields: Partial<ResetCandidate> = {}) =>
  candidate({
    id,
    kind: "ldap",
    providerUid: LDAP,
    externalKey: `uid=${id}`,
    boundAt: creationDate,
    creationDate,
    ...fields,
  });

const localAt = (id: number, creationDate: string, passwordChangedAt: string | null) =>
  candidate({ id, kind: "local", secret: SECRET, creationDate, passwordChangedAt });

const noAdmins = { admins: [] as GuardUser[], available: AVAILABLE };

const adminsOf = (owned: ResetCandidate[], others: GuardUser[] = []) => ({
  admins: [{ id: ANN, UserRoleId: ADMIN, Identities: owned }, ...others],
  available: AVAILABLE,
});

const decide = (
  owned: ResetCandidate[],
  options: {
    keep?: number[];
    tokens?: DatedToken[];
    guard?: typeof noAdmins;
    previewed?: PreviewedBind;
  } = {},
) =>
  decideReset(
    { userId: ANN, identityId: 1, keep: options.keep ?? [], previewed: options.previewed },
    owned,
    options.tokens ?? [],
    options.guard ?? noAdmins,
  );

const planOf = (decision: ReturnType<typeof decide>) => {
  if (decision.outcome !== "reset") throw new Error(`refused: ${decision.reason}`);
  return decision.plan;
};

describe("decideReset clears the bind", () => {
  test("names the cleared key with its provider and remembers it as a rejected pair", () => {
    const plan = planOf(decide([wronglyBound()]));
    expect(plan.clearedKey).toEqual({ providerUid: OIDC, externalKey: "sub-wrong-person" });
    expect(plan.rejectedKeys).toEqual([{ providerUid: OIDC, externalKey: "sub-wrong-person" }]);
    expect(plan.boundAt).toBe(BOUND_AT);
  });

  test("adds the cleared pair to keys an earlier reset rejected, once", () => {
    const earlier = { providerUid: OIDC, externalKey: "sub-first-wrong" };
    const again = { providerUid: OIDC, externalKey: "sub-wrong-person" };
    expect(planOf(decide([wronglyBound({ rejectedKeys: [earlier] })])).rejectedKeys).toEqual([
      earlier,
      again,
    ]);
    expect(planOf(decide([wronglyBound({ rejectedKeys: [again] })])).rejectedKeys).toEqual([again]);
  });
});

describe("decideReset refuses", () => {
  test("an Identity of another account or one that does not exist", () => {
    expect(decide([wronglyBound({ UserId: 99 })])).toEqual({
      outcome: "refused",
      reason: "notFound",
    });
    expect(decide([])).toEqual({ outcome: "refused", reason: "notFound" });
  });

  test("an Identity that did not begin as a placeholder, local or connected", () => {
    const local = candidate({ id: 1, kind: "local", secret: SECRET });
    const connected = connectedAt(1, BEFORE_IN_UTC);
    expect(decide([local])).toEqual({ outcome: "refused", reason: "notPlaceholder" });
    expect(decide([connected])).toEqual({ outcome: "refused", reason: "notPlaceholder" });
  });

  test("a placeholder that is not bound", () => {
    const unbound = wronglyBound({ providerUid: null, externalKey: null, boundAt: null });
    expect(decide([unbound])).toEqual({ outcome: "refused", reason: "notBound" });
  });

  test("a bound placeholder whose bind time cannot be read", () => {
    for (const boundAt of [null, "", "not a time"]) {
      expect(decide([wronglyBound({ boundAt })])).toEqual({
        outcome: "refused",
        reason: "bindTimeUnknown",
      });
    }
  });

  test("while an older placeholder of the account was bound after this one", () => {
    const second = candidate({
      id: 2,
      placeholder: true,
      pinnedProviderUids: [LDAP],
      providerUid: LDAP,
      externalKey: "uid=wrong",
      boundAt: SINCE_IN_UTC,
    });
    expect(decide([wronglyBound(), second])).toEqual({
      outcome: "refused",
      reason: "laterPlaceholderBound",
    });
    const boundEarlier = { ...second, boundAt: BEFORE_IN_UTC };
    expect(decide([wronglyBound(), boundEarlier]).outcome).toBe("reset");
  });

  test("a kept Identity that was not added since the bind", () => {
    const older = connectedAt(2, BEFORE_IN_UTC);
    const local = localAt(3, SINCE_IN_UTC, SINCE_IN_UTC);
    for (const keep of [[2], [3], [1], [404]]) {
      expect(decide([wronglyBound(), older, local], { keep })).toEqual({
        outcome: "refused",
        reason: "keepNotAddedSinceBind",
      });
    }
  });
});

describe("decideReset confirmed from a preview", () => {
  const shownBound = (id: number) => ({ id, providerUid: LDAP, externalKey: `uid=${id}` });
  const previewed = (fields: Partial<PreviewedBind> = {}): PreviewedBind => ({
    providerUid: OIDC,
    externalKey: "sub-wrong-person",
    boundAt: BOUND_AT,
    addedSinceBind: [shownBound(3), shownBound(4)],
    ...fields,
  });
  const owned = () => [
    wronglyBound(),
    connectedAt(2, BEFORE_IN_UTC),
    connectedAt(3, SINCE_IN_UTC),
    connectedAt(4, SINCE_IN_UTC),
  ];
  const waitingAt = (id: number, fields: Partial<ResetCandidate> = {}) =>
    candidate({
      id,
      kind: "ldap",
      placeholder: true,
      pinnedProviderUids: [LDAP],
      creationDate: SINCE_IN_UTC,
      ...fields,
    });
  const shownWaiting = (id: number) => ({ id, providerUid: null, externalKey: null });
  const changed = { outcome: "refused", reason: "changedSincePreview" };

  test("resets when the bind and the sign-ins added since match the preview", () => {
    const inAnotherOrder = previewed({ addedSinceBind: [shownBound(4), shownBound(3)] });
    const plan = planOf(decide(owned(), { previewed: inAnotherOrder }));
    expect(plan.removedIdentityIds).toEqual([3, 4]);
  });

  test("matches a bind time written with another offset at the same instant", () => {
    const sameInstant = previewed({ boundAt: "2026-12-10T08:00:00.000-07:00" });
    expect(decide(owned(), { previewed: sameInstant }).outcome).toBe("reset");
  });

  test("refuses when another login is bound now", () => {
    expect(decide(owned(), { previewed: previewed({ externalKey: "sub-right-person" }) })).toEqual(
      changed,
    );
    expect(decide(owned(), { previewed: previewed({ providerUid: LDAP }) })).toEqual(changed);
  });

  test("refuses when the bind time is not the one previewed", () => {
    const later = previewed({ boundAt: "2026-12-11T15:00:00.000Z" });
    expect(decide(owned(), { previewed: later })).toEqual(changed);
    const unbound = wronglyBound({ providerUid: null, externalKey: null, boundAt: null });
    expect(decide([unbound], { previewed: previewed({ addedSinceBind: [] }) })).toEqual(changed);
  });

  test("refuses when the sign-ins added since the bind are not the ones previewed", () => {
    for (const ids of [[3], [3, 4, 5], [2, 3], [3, 3], [3, 4, 4], []]) {
      const addedSinceBind = ids.map(shownBound);
      expect(decide(owned(), { previewed: previewed({ addedSinceBind }) })).toEqual(changed);
    }
  });

  test("keeps a sign-in added since that is still waiting for its first sign-in as previewed", () => {
    const shown = previewed({ addedSinceBind: [shownBound(3), shownBound(4), shownWaiting(5)] });
    const plan = planOf(decide([...owned(), waitingAt(5)], { keep: [5], previewed: shown }));
    expect(plan.keptIdentityIds).toEqual([5]);
  });

  test("refuses when a sign-in added since was waiting at the preview and is bound now", () => {
    const shown = previewed({ addedSinceBind: [shownBound(3), shownBound(4), shownWaiting(5)] });
    const boundSince = waitingAt(5, {
      providerUid: LDAP,
      externalKey: "uid=wrong-person",
      boundAt: "2026-12-11T15:00:00.000Z",
    });
    expect(decide([...owned(), boundSince], { keep: [5], previewed: shown })).toEqual(changed);
  });

  test("refuses when a sign-in added since is bound to another login than previewed", () => {
    const otherKey = { id: 4, providerUid: LDAP, externalKey: "uid=shown-in-the-preview" };
    const otherProvider = { id: 4, providerUid: OIDC, externalKey: "uid=4" };
    for (const shown of [otherKey, otherProvider, shownWaiting(4)]) {
      const addedSinceBind = [shownBound(3), shown];
      expect(decide(owned(), { keep: [4], previewed: previewed({ addedSinceBind }) })).toEqual(
        changed,
      );
    }
  });
});

describe("decideReset undoes what was added since the bind", () => {
  test("removes every Identity added since the bind except the ones kept", () => {
    const older = connectedAt(2, BEFORE_IN_UTC);
    const sinceA = connectedAt(3, SINCE_IN_UTC);
    const sinceB = candidate({
      id: 4,
      placeholder: true,
      pinnedProviderUids: [LDAP],
      creationDate: SINCE_IN_UTC,
    });

    const plan = planOf(decide([wronglyBound(), older, sinceA, sinceB], { keep: [4] }));

    expect(plan.addedSinceBindIds).toEqual([3, 4]);
    expect(plan.removedIdentityIds).toEqual([3]);
    expect(plan.keptIdentityIds).toEqual([4]);
  });

  test("offers a placeholder added since the bind and bound later to keep, and removes it otherwise", () => {
    const addedSince = candidate({
      id: 2,
      placeholder: true,
      pinnedProviderUids: [LDAP],
      providerUid: LDAP,
      externalKey: "uid=added-since",
      creationDate: SINCE_IN_UTC,
      boundAt: "2026-12-11T15:00:00.000Z",
    });

    const removed = planOf(decide([wronglyBound(), addedSince]));
    expect(removed.addedSinceBindIds).toEqual([2]);
    expect(removed.removedIdentityIds).toEqual([2]);
    const kept = planOf(decide([wronglyBound(), addedSince], { keep: [2] }));
    expect(kept.keptIdentityIds).toEqual([2]);
    expect(kept.removedIdentityIds).toEqual([]);
  });

  test("keeps a password sign-in added since the bind but clears its password", () => {
    const plan = planOf(decide([wronglyBound(), localAt(2, SINCE_IN_UTC, SINCE_IN_UTC)]));
    expect(plan.removedIdentityIds).toEqual([]);
    expect(plan.clearedPasswordIdentityIds).toEqual([2]);
  });

  test("clears an older password changed since the bind and leaves one set before alone", () => {
    const changed = localAt(2, BEFORE_IN_UTC, SINCE_IN_UTC);
    expect(planOf(decide([wronglyBound(), changed])).clearedPasswordIdentityIds).toEqual([2]);

    const untouched = localAt(2, BEFORE_IN_UTC, BEFORE_IN_UTC);
    expect(planOf(decide([wronglyBound(), untouched])).clearedPasswordIdentityIds).toEqual([]);

    const migrated = localAt(2, BEFORE_IN_UTC, null);
    expect(planOf(decide([wronglyBound(), migrated])).clearedPasswordIdentityIds).toEqual([]);
  });

  test("revokes the tokens created since the bind and keeps older ones", () => {
    const tokens = [
      { id: 7, creationDate: BEFORE_IN_UTC },
      { id: 8, creationDate: SINCE_IN_UTC },
    ];
    expect(planOf(decide([wronglyBound()], { tokens })).revokedTokenIds).toEqual([8]);
  });

  test("judges since the bind by the instant when a stored time carries a local offset", () => {
    const owned = [
      wronglyBound(),
      connectedAt(2, SINCE_IN_DENVER_TEXT_SORTS_BEFORE),
      connectedAt(3, BEFORE_IN_BERLIN_TEXT_SORTS_AFTER),
      localAt(4, BEFORE_IN_UTC, SINCE_IN_DENVER_TEXT_SORTS_BEFORE),
      localAt(5, BEFORE_IN_UTC, BEFORE_IN_BERLIN_TEXT_SORTS_AFTER),
    ];
    const tokens = [
      { id: 7, creationDate: SINCE_IN_DENVER_TEXT_SORTS_BEFORE },
      { id: 8, creationDate: BEFORE_IN_BERLIN_TEXT_SORTS_AFTER },
    ];

    const plan = planOf(decide(owned, { tokens }));

    expect(SINCE_IN_DENVER_TEXT_SORTS_BEFORE < BOUND_AT).toBe(true);
    expect(BEFORE_IN_BERLIN_TEXT_SORTS_AFTER > BOUND_AT).toBe(true);
    expect(plan.removedIdentityIds).toEqual([2]);
    expect(plan.clearedPasswordIdentityIds).toEqual([4]);
    expect(plan.revokedTokenIds).toEqual([7]);
  });

  test("judges a bind time that carries a local offset by its instant", () => {
    const owned = [
      wronglyBound({ boundAt: "2026-12-10T08:00:00.000-07:00" }),
      connectedAt(2, "2026-12-10T15:00:00.000Z"),
      connectedAt(3, "2026-12-10T14:59:59.999Z"),
    ];
    expect(planOf(decide(owned)).removedIdentityIds).toEqual([2]);
  });

  test("treats a stored time it cannot read as older than the bind", () => {
    const owned = [wronglyBound(), connectedAt(2, ""), localAt(3, "garbled", "garbled")];
    const plan = planOf(decide(owned, { tokens: [{ id: 7, creationDate: "" }] }));
    expect(plan).toMatchObject({
      removedIdentityIds: [],
      clearedPasswordIdentityIds: [],
      revokedTokenIds: [],
    });
  });
});

describe("decideReset and the lockout guard", () => {
  test("refuses when no Admin could sign in after the reset", () => {
    const owned = [
      wronglyBound({ pinnedProviderUids: ["uid-deleted"] }),
      localAt(2, BEFORE_IN_UTC, SINCE_IN_UTC),
    ];
    expect(decide(owned, { guard: adminsOf(owned) })).toEqual({
      outcome: "refused",
      reason: "lockoutGuard",
      keepable: [],
    });
  });

  test("judges the state after the reset: removed sign-ins and cleared passwords do not count", () => {
    const owned = [
      wronglyBound({ pinnedProviderUids: ["uid-deleted"] }),
      connectedAt(2, SINCE_IN_UTC),
    ];
    expect(decide(owned, { guard: adminsOf(owned) })).toEqual({
      outcome: "refused",
      reason: "lockoutGuard",
      keepable: [2],
    });
    expect(decide(owned, { keep: [2], guard: adminsOf(owned) }).outcome).toBe("reset");
  });

  test("refuses the only Admin resetting their own placeholder bound at an enabled provider", () => {
    const owned = [wronglyBound(), localAt(2, SINCE_IN_UTC, SINCE_IN_UTC)];
    expect(decide(owned, { guard: adminsOf(owned) })).toEqual({
      outcome: "refused",
      reason: "lockoutGuard",
      keepable: [],
    });
  });

  test("lets the only Admin keep a sign-in added since the bind to pass, at an enabled provider", () => {
    const owned = [wronglyBound(), connectedAt(2, SINCE_IN_UTC)];
    expect(decide(owned, { guard: adminsOf(owned) })).toEqual({
      outcome: "refused",
      reason: "lockoutGuard",
      keepable: [2],
    });
    expect(decide(owned, { keep: [2], guard: adminsOf(owned) }).outcome).toBe("reset");
  });

  test("allows the only Admin's own reset with a working password set before the bind", () => {
    const owned = [wronglyBound(), localAt(2, BEFORE_IN_UTC, BEFORE_IN_UTC)];
    expect(decide(owned, { guard: adminsOf(owned) }).outcome).toBe("reset");
  });

  test("still counts another unbound placeholder of the Admin at an enabled pinned provider", () => {
    const waiting = candidate({ id: 2, placeholder: true, pinnedProviderUids: [LDAP] });
    const owned = [wronglyBound(), waiting];
    expect(decide(owned, { guard: adminsOf(owned) }).outcome).toBe("reset");
  });

  test("allows an Admin's own reset at an enabled provider while a second Admin can sign in", () => {
    const owned = [wronglyBound()];
    const second = {
      id: OTHER_ADMIN,
      UserRoleId: ADMIN,
      Identities: [candidate({ id: 9, UserId: OTHER_ADMIN, kind: "local", secret: SECRET })],
    };
    expect(decide(owned, { guard: adminsOf(owned, [second]) }).outcome).toBe("reset");
  });

  test("allows the reset while another Admin can still sign in", () => {
    const owned = [
      wronglyBound({ pinnedProviderUids: ["uid-deleted"] }),
      localAt(2, BEFORE_IN_UTC, SINCE_IN_UTC),
    ];
    const other = {
      id: OTHER_ADMIN,
      UserRoleId: ADMIN,
      Identities: [candidate({ id: 9, UserId: OTHER_ADMIN, kind: "local", secret: SECRET })],
    };
    expect(decide(owned, { guard: adminsOf(owned, [other]) }).outcome).toBe("reset");
  });

  test("does not refuse when no Admin could sign in before the reset either", () => {
    const owned = [
      wronglyBound({ pinnedProviderUids: ["uid-deleted"], providerUid: "uid-deleted" }),
    ];
    expect(decide(owned, { guard: adminsOf(owned) }).outcome).toBe("reset");
  });

  test("leaves the role out of the plan", () => {
    const owned = [wronglyBound(), localAt(2, BEFORE_IN_UTC, BEFORE_IN_UTC)];
    const plan = planOf(decide(owned, { guard: adminsOf(owned) }));
    expect(Object.keys(plan).some((key) => /role/i.test(key))).toBe(false);
  });
});

describe("guardAfterReset", () => {
  test("leaves out the placeholder being reset, drops removed sign-ins and clears passwords of that account only", () => {
    const owned = [
      wronglyBound(),
      connectedAt(2, SINCE_IN_UTC),
      localAt(3, SINCE_IN_UTC, SINCE_IN_UTC),
    ];
    const other = {
      id: OTHER_ADMIN,
      UserRoleId: ADMIN,
      Identities: [candidate({ id: 9, UserId: OTHER_ADMIN, kind: "local", secret: SECRET })],
    };
    const guard = adminsOf(owned, [other]);
    const plan = planOf(decide(owned, { guard }));

    const after = guardAfterReset(guard, plan);

    expect(after.admins[0].Identities.map((i) => [i.id, i.providerUid, i.secret])).toEqual([
      [3, null, null],
    ]);
    expect(after.admins[1]).toBe(other);
    expect(after.available).toBe(AVAILABLE);
  });
});

describe("atOrAfter", () => {
  test("compares instants and is false for a missing or unreadable time", () => {
    const bound = Date.parse(BOUND_AT);
    expect(atOrAfter(bound, SINCE_IN_UTC)).toBe(true);
    expect(atOrAfter(bound, BEFORE_IN_UTC)).toBe(false);
    expect(atOrAfter(bound, SINCE_IN_DENVER_TEXT_SORTS_BEFORE)).toBe(true);
    expect(atOrAfter(bound, BEFORE_IN_BERLIN_TEXT_SORTS_AFTER)).toBe(false);
    expect(atOrAfter(bound, null)).toBe(false);
    expect(atOrAfter(bound, "")).toBe(false);
  });
});

describe("a non-Admin account", () => {
  test("is reset even when it is left with no working sign-in", () => {
    const owned = [wronglyBound({ pinnedProviderUids: ["uid-deleted"] })];
    const admin = {
      id: OTHER_ADMIN,
      UserRoleId: ADMIN,
      Identities: [candidate({ id: 9, UserId: OTHER_ADMIN, kind: "local", secret: SECRET })],
    };
    const guard = { admins: [admin], available: AVAILABLE };
    expect(decide(owned, { guard }).outcome).toBe("reset");
  });

  test("is reset at an enabled provider while the only Admin's way in is a waiting placeholder", () => {
    const owned = [wronglyBound()];
    const admin = {
      id: OTHER_ADMIN,
      UserRoleId: ADMIN,
      Identities: [
        candidate({ id: 9, UserId: OTHER_ADMIN, placeholder: true, pinnedProviderUids: [OIDC] }),
      ],
    };
    const guard = { admins: [admin], available: AVAILABLE };
    expect(decide(owned, { guard }).outcome).toBe("reset");
  });
});
