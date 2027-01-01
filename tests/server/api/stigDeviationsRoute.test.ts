import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { openInheritanceDb, REVIEWER, stamps, type InheritanceDb } from "../helpers/inheritanceDb";
import type {
  BoundaryComparison,
  FindingStatus,
  RuleResult,
  StigRuleDeviations,
} from "../../../types/boundaryCompare";

const caller = vi.hoisted(() => ({ id: 0 }));
vi.mock("../../../server/auth/sessionService", () => ({
  SessionService: class {
    validateSession() {
      return Promise.resolve({ UserId: caller.id, authMethod: "local" });
    }
  },
}));
vi.mock("../../../server/audit/audit", () => ({
  setAuditActor: vi.fn(),
  setTokenAuditActor: vi.fn(),
}));
vi.mock("../../../server/utils/token", () => ({
  readBearerToken: () => null,
  requestContext: () => ({}),
  resolveToken: () => Promise.resolve(null),
}));

type Stig = Awaited<ReturnType<InheritanceDb["addStig"]>>;
type Rule = Awaited<ReturnType<InheritanceDb["addRule"]>>;
type Result = { status: FindingStatus; statusOverride?: string; severityOverride?: string };

let db: InheritanceDb;
let compareBoundaries: typeof import("../../../server/utils/boundaryCompare").compareBoundaries;
let compareStigRules: typeof import("../../../server/utils/boundaryCompare").compareStigRules;
let handler: (event: unknown) => Promise<StigRuleDeviations>;
let newerLibrary: typeof db.library;
let memberOfBoth: number;

beforeAll(async () => {
  db = await openInheritanceDb();
  const { userCheck } = await import("../../../server/utils/permissionCheck");
  vi.stubGlobal("getCookie", () => "session-id");
  vi.stubGlobal("defineEventHandler", (route: unknown) => route);
  vi.stubGlobal("userCheck", userCheck);
  ({ compareBoundaries, compareStigRules } = await import("../../../server/utils/boundaryCompare"));
  handler = (
    await import(
      "../../../server/api/boundaries/[boundaryId]/compare/[targetBoundaryId]/stigs/[stigId]/deviations.get"
    )
  ).default as never;
  await db.addRevision("rev5");
  newerLibrary = await db.StigLibrary.create({
    filename: "newer.zip",
    hash: "newer",
    ...stamps,
  } as never);
  memberOfBoth = await db.addUser();
}, 60_000);

afterAll(() => db?.close());

const shareRule = (stig: Stig, rule: Rule) => (stig as any).addStigDatum(rule);

async function boundaryWith(
  StigLibraryId: number,
  stigs: Stig[],
  systems: { stig: Stig; results: [Rule, Result][] }[][],
) {
  const boundary = await db.addBoundary(db.nextName("Compared"), { StigLibraryId });
  await db.joinBoundary(boundary.id, memberOfBoth, REVIEWER);
  for (const assessments of systems) {
    const system = await db.addSystem(boundary.id, db.nextName("system"));
    for (const stig of stigs) await db.applyStig(system, stig);
    for (const { stig, results } of assessments) {
      await db.addAssessment(
        system,
        stig,
        results.map(([rule, result]) => ({ rule, ...result })),
      );
    }
  }
  return boundary.id;
}

function request(
  boundaryId: unknown,
  targetBoundaryId: unknown,
  stigId: unknown,
  as = memberOfBoth,
) {
  caller.id = as;
  return handler({
    context: {
      requestId: "request-1",
      params: {
        boundaryId: String(boundaryId),
        targetBoundaryId: String(targetBoundaryId),
        stigId: String(stigId),
      },
    },
  });
}

const findingsOf = (results: (RuleResult | null)[]) => {
  const findings = { Open: 0, NotAFinding: 0, Not_Reviewed: 0, Not_Applicable: 0 };
  for (const result of results) if (result) findings[result.status]++;
  return findings;
};

async function expectTotalsToAgree(reference: number, target: number, stigId: number) {
  const { stigCoverage }: BoundaryComparison = await compareBoundaries(reference, target);
  const pair = stigCoverage.both.find((stigs) => stigs.reference.id === stigId)!;
  const { rules } = await compareStigRules(reference, target, stigId);
  const listed = await request(reference, target, stigId);
  expect(
    findingsOf([
      ...rules.compared.map((rule) => rule.reference),
      ...rules.onlyReference.map((rule) => rule.result),
    ]),
  ).toEqual(pair.reference.findings);
  expect(
    findingsOf([
      ...rules.compared.map((rule) => rule.target),
      ...rules.onlyTarget.map((rule) => rule.result),
    ]),
  ).toEqual(pair.target.findings);
  expect(listed.reference).toEqual(pair.reference);
  expect(listed.target).toEqual(pair.target);
  expect(listed.deviations).toHaveLength(pair.deviations);
}

const plain = (status: FindingStatus): RuleResult => ({
  status,
  statusOverride: null,
  severityOverride: null,
  assessedInStig: true,
});

describe("the rule deviations of a STIG on one release", () => {
  let os: Stig;
  let reference: number;
  let target: number;
  let identical: number;
  const rules: Record<string, Rule> = {};

  beforeAll(async () => {
    os = await db.addStig("Operating System", { stigid: "OS_STIG" });
    for (const name of [
      "open",
      "same",
      "worst",
      "status",
      "severity",
      "sameOverride",
      "severityValues",
      "statusValues",
      "unreviewed",
    ]) {
      rules[name] = await db.addRule(os, "medium", { rule_title: name });
    }
    const referenceSystems = [
      [
        {
          stig: os,
          results: [
            [rules.open, { status: "NotAFinding" }],
            [rules.same, { status: "Not_Applicable" }],
            [rules.worst, { status: "NotAFinding" }],
            [rules.status, { status: "Open", statusOverride: "NotAFinding" }],
            [rules.severity, { status: "Open" }],
            [rules.sameOverride, { status: "Open", severityOverride: "low" }],
            [rules.severityValues, { status: "Open", severityOverride: "low" }],
            [rules.statusValues, { status: "Not_Reviewed", statusOverride: "NotAFinding" }],
            [rules.unreviewed, { status: "Not_Reviewed" }],
          ] as [Rule, Result][],
        },
      ],
      [
        {
          stig: os,
          results: [
            [rules.worst, { status: "Not_Reviewed" }],
            [rules.statusValues, { status: "Open" }],
          ] as [Rule, Result][],
        },
      ],
    ];
    reference = await boundaryWith(db.library.id, [os], referenceSystems);
    identical = await boundaryWith(db.library.id, [os], referenceSystems);
    target = await boundaryWith(
      db.library.id,
      [os],
      [
        [
          {
            stig: os,
            results: [
              [rules.open, { status: "Open" }],
              [rules.same, { status: "Not_Applicable" }],
              [rules.worst, { status: "NotAFinding" }],
              [rules.status, { status: "NotAFinding" }],
              [rules.severity, { status: "Open", severityOverride: "high" }],
              [rules.sameOverride, { status: "Open", severityOverride: "low" }],
              [rules.severityValues, { status: "Open", severityOverride: "high" }],
              [rules.statusValues, { status: "Not_Reviewed", statusOverride: "Not_Applicable" }],
              [rules.unreviewed, { status: "Open" }],
            ],
          },
        ],
        [
          {
            stig: os,
            results: [
              [rules.worst, { status: "Open" }],
              [rules.statusValues, { status: "Open" }],
            ],
          },
        ],
      ],
    );
  });

  const deviation = async (name: string) =>
    (await request(reference, target, os.id)).deviations.find((rule) => rule.title === name);

  test("lists a rule Open on the target and NotAFinding on the reference", async () => {
    expect(await deviation("open")).toEqual({
      groupId: rules.open.vuln_num,
      ruleId: rules.open.rule_id,
      title: "open",
      severity: "medium",
      groupMatch: null,
      reference: plain("NotAFinding"),
      target: plain("Open"),
    });
  });

  test("says the reference has the status override when the statuses are equal", async () => {
    expect(await deviation("status")).toMatchObject({
      reference: { status: "NotAFinding", statusOverride: "NotAFinding", severityOverride: null },
      target: plain("NotAFinding"),
    });
  });

  test("says the target has the severity override when the statuses are equal", async () => {
    expect(await deviation("severity")).toMatchObject({
      reference: plain("Open"),
      target: { status: "Open", statusOverride: null, severityOverride: "high" },
    });
  });

  test("collapses several systems to the worst status on each side", async () => {
    expect(await deviation("worst")).toMatchObject({
      reference: plain("Not_Reviewed"),
      target: plain("Open"),
    });
  });

  test("lists a rule Not Reviewed on the reference and Open on the target", async () => {
    expect(await deviation("unreviewed")).toMatchObject({
      reference: plain("Not_Reviewed"),
      target: plain("Open"),
    });
  });

  test("gives the value of each side when both override the severity differently", async () => {
    expect(await deviation("severityValues")).toMatchObject({
      reference: { status: "Open", severityOverride: "low" },
      target: { status: "Open", severityOverride: "high" },
    });
    const swapped = await request(target, reference, os.id);
    expect(swapped.deviations.find((rule) => rule.title === "severityValues")).toMatchObject({
      reference: { severityOverride: "high" },
      target: { severityOverride: "low" },
    });
  });

  test("gives the value of each side when both override the status differently", async () => {
    expect(await deviation("statusValues")).toMatchObject({
      reference: { status: "Open", statusOverride: "NotAFinding" },
      target: { status: "Open", statusOverride: "Not_Applicable" },
    });
    const swapped = await request(target, reference, os.id);
    expect(swapped.deviations.find((rule) => rule.title === "statusValues")).toMatchObject({
      reference: { statusOverride: "Not_Applicable" },
      target: { statusOverride: "NotAFinding" },
    });
  });

  test("leaves out the rules that agree", async () => {
    const { deviations, onlyReference, onlyTarget } = await request(reference, target, os.id);
    expect(deviations.map((rule) => rule.title).sort()).toEqual([
      "open",
      "severity",
      "severityValues",
      "status",
      "statusValues",
      "unreviewed",
      "worst",
    ]);
    expect([onlyReference, onlyTarget]).toEqual([[], []]);
  });

  test("shows zero deviations for identical results", async () => {
    const { deviations, onlyReference, onlyTarget } = await request(reference, identical, os.id);
    expect([deviations, onlyReference, onlyTarget]).toEqual([[], [], []]);
    const { stigCoverage } = await compareBoundaries(reference, identical);
    expect(stigCoverage.both[0].deviations).toBe(0);
  });

  test("agrees with the STIG status counts of the compare page", async () => {
    await expectTotalsToAgree(reference, target, os.id);
    await expectTotalsToAgree(target, reference, os.id);
  });

  test("runs the same few queries whatever the number of systems and rules", async () => {
    const small = await db.countQueries(() => request(reference, target, os.id));
    const large = await db.addStig("Large STIG", { stigid: "LARGE_STIG" });
    const many: [Rule, Result][] = [];
    for (let i = 0; i < 15; i++) many.push([await db.addRule(large, "low"), { status: "Open" }]);
    const systems = Array.from({ length: 4 }, () => [{ stig: large, results: many }]);
    const first = await boundaryWith(db.library.id, [large], systems);
    const second = await boundaryWith(db.library.id, [large], systems);
    expect(await db.countQueries(() => request(first, second, large.id))).toBe(small);
    expect(
      await db.countQueries(() => compareStigRules(first, second, large.id)),
    ).toBeLessThanOrEqual(10);
  }, 60_000);
});

test("a rule without a result row on one side is left out, as the boundary STIG view leaves it out of its counts", async () => {
  const stig = await db.addStig("Partial", { stigid: "PARTIAL_STIG" });
  const rated = await db.addRule(stig, "low");
  const rowless = await db.addRule(stig, "low");
  const reference = await boundaryWith(
    db.library.id,
    [stig],
    [
      [
        {
          stig,
          results: [
            [rated, { status: "Open" }],
            [rowless, { status: "Open" }],
          ],
        },
      ],
    ],
  );
  const target = await boundaryWith(
    db.library.id,
    [stig],
    [[{ stig, results: [[rated, { status: "Open" }]] }]],
  );

  const { deviations, ...listed } = await request(reference, target, stig.id);
  expect(deviations).toEqual([]);
  expect([listed.onlyReference, listed.onlyTarget]).toEqual([[], []]);
  expect([listed.reference.findings.Open, listed.target.findings.Open]).toEqual([2, 1]);
  await expectTotalsToAgree(reference, target, stig.id);
});

describe("the rule deviations of a STIG on two releases", () => {
  let older: Stig;
  let reference: number;
  let target: number;

  beforeAll(async () => {
    older = await db.addStig("Web Server", { stigid: "WEB_STIG", version: "2" });
    const newer = await db.addStig(
      "Web Server",
      { stigid: "WEB_STIG", version: "3" },
      newerLibrary,
    );
    const kept = await db.addRule(older, "high", { rule_title: "kept" });
    await shareRule(newer, kept);
    const revised = { vuln_num: "V-900001", rule_title: "revised" };
    const agreed = { vuln_num: "V-900002", rule_title: "agreed" };
    const before = [
      await db.addRule(older, "high", { ...revised, rule_id: "SV-900001r1_rule" }),
      await db.addRule(older, "high", { ...agreed, rule_id: "SV-900002r1_rule" }),
      await db.addRule(older, "low", { rule_title: "dropped" }),
    ];
    const after = [
      await db.addRule(newer, "high", { ...revised, rule_id: "SV-900001r2_rule" }),
      await db.addRule(newer, "high", { ...agreed, rule_id: "SV-900002r2_rule" }),
      await db.addRule(newer, "low", { rule_title: "added" }),
    ];
    reference = await boundaryWith(
      db.library.id,
      [older],
      [
        [
          {
            stig: older,
            results: [
              [kept, { status: "Open" }],
              [before[0], { status: "NotAFinding" }],
              [before[1], { status: "NotAFinding" }],
              [before[2], { status: "Open" }],
            ],
          },
        ],
      ],
    );
    target = await boundaryWith(
      newerLibrary.id,
      [newer],
      [
        [
          {
            stig: newer,
            results: [
              [kept, { status: "Open" }],
              [after[0], { status: "Open" }],
              [after[1], { status: "NotAFinding" }],
              [after[2], { status: "Not_Reviewed" }],
            ],
          },
        ],
      ],
    );
  });

  test("lists the rules of one release separately and not as deviations", async () => {
    const { deviations, onlyReference, onlyTarget } = await request(reference, target, older.id);
    expect(onlyReference).toMatchObject([{ title: "dropped", result: plain("Open") }]);
    expect(onlyTarget).toMatchObject([{ title: "added", result: plain("Not_Reviewed") }]);
    expect(deviations.map((rule) => rule.title)).toEqual(["revised"]);
  });

  test("marks a rule matched by group id and counts the matches", async () => {
    const { deviations, groupMatches } = await request(reference, target, older.id);
    expect(groupMatches).toBe(2);
    expect(deviations[0]).toMatchObject({
      groupId: "V-900001",
      ruleId: "SV-900001r1_rule",
      groupMatch: { ruleId: "SV-900001r2_rule" },
    });
  });

  test("agrees with the STIG status counts of the compare page", () =>
    expectTotalsToAgree(reference, target, older.id));
});

describe("the rule deviations of a rule two STIGs share", () => {
  const sharedIn = (libraryId: number, stigs: Stig[], status: FindingStatus, rule: Rule) =>
    boundaryWith(libraryId, stigs, [[{ stig: stigs[0], results: [[rule, { status }]] }]]);

  test("are listed under the STIG that counts the rule", async () => {
    const lower = await db.addStig("Shared low", { stigid: "SHARED_LOW" });
    const higher = await db.addStig("Shared high", { stigid: "SHARED_HIGH" });
    const rule = await db.addRule(higher, "medium");
    await shareRule(lower, rule);
    const reference = await sharedIn(db.library.id, [lower, higher], "Open", rule);
    const target = await sharedIn(db.library.id, [lower, higher], "NotAFinding", rule);

    expect((await request(reference, target, lower.id)).deviations).toHaveLength(1);
    expect((await request(reference, target, higher.id)).deviations).toEqual([]);
    await expectTotalsToAgree(reference, target, lower.id);
    await expectTotalsToAgree(reference, target, higher.id);
  });

  test("show the result of both sides when the libraries count the rule under different STIGs", async () => {
    const referenceLow = await db.addStig("Split A", { stigid: "SPLIT_A" });
    const referenceHigh = await db.addStig("Split B", { stigid: "SPLIT_B" });
    const targetLow = await db.addStig("Split B", { stigid: "SPLIT_B" }, newerLibrary);
    const targetHigh = await db.addStig("Split A", { stigid: "SPLIT_A" }, newerLibrary);
    const rule = await db.addRule(referenceLow, "medium");
    for (const stig of [referenceHigh, targetLow, targetHigh]) await shareRule(stig, rule);
    const reference = await sharedIn(db.library.id, [referenceLow, referenceHigh], "Open", rule);
    const agreeing = await sharedIn(newerLibrary.id, [targetLow, targetHigh], "Open", rule);
    const differing = await sharedIn(newerLibrary.id, [targetLow, targetHigh], "NotAFinding", rule);

    expect((await request(reference, agreeing, referenceLow.id)).deviations).toEqual([]);
    expect((await request(reference, differing, referenceLow.id)).deviations).toMatchObject([
      {
        reference: plain("Open"),
        target: { ...plain("NotAFinding"), assessedInStig: false },
      },
    ]);

    const other = await request(reference, differing, referenceHigh.id);
    expect([other.deviations, other.onlyReference, other.onlyTarget]).toEqual([[], [], []]);
    const { stigCoverage } = await compareBoundaries(reference, differing);
    expect(stigCoverage.both).toMatchObject([
      { reference: { id: referenceLow.id }, deviations: 1 },
      { reference: { id: referenceHigh.id }, deviations: 0 },
    ]);
    expect(stigCoverage.both.reduce((sum, pair) => sum + pair.deviations, 0)).toBe(1);

    expect((await request(differing, reference, targetLow.id)).deviations).toMatchObject([
      { reference: plain("NotAFinding"), target: { ...plain("Open"), assessedInStig: false } },
    ]);
    expect((await request(differing, reference, targetHigh.id)).deviations).toEqual([]);
  });
});

describe("GET /api/boundaries/:boundaryId/compare/:targetBoundaryId/stigs/:stigId/deviations", () => {
  let os: Stig;
  let reference: number;
  let target: number;
  beforeAll(async () => {
    os = await db.addStig("Route STIG", { stigid: "ROUTE_STIG" });
    reference = await boundaryWith(db.library.id, [os], [[]]);
    target = await boundaryWith(db.library.id, [os], [[]]);
  });

  test("answers 404 for a STIG only one boundary has", async () => {
    const alone = await db.addStig("Alone", { stigid: "ALONE_STIG" });
    const withAlone = await boundaryWith(db.library.id, [os, alone], [[]]);
    const message = `STIG ${alone.id} of boundary ${withAlone} has no match on boundary ${target}.`;
    await expect(request(withAlone, target, alone.id)).rejects.toMatchObject({
      statusCode: 404,
      data: { code: "NOT_FOUND", message },
    });
    await expect(request(target, withAlone, alone.id)).rejects.toMatchObject({ statusCode: 404 });
  });

  test.each(["reference", "target"])(
    "refuses a caller without a role on the %s",
    async (missing) => {
      const user = await db.addUser();
      await db.joinBoundary(missing === "reference" ? target : reference, user, REVIEWER);
      const refused = missing === "reference" ? reference : target;
      await expect(request(reference, target, os.id, user)).rejects.toMatchObject({
        statusCode: 403,
        data: { code: "FORBIDDEN", message: `A role on boundary ${refused} is required.` },
      });
    },
  );

  test("accepts a role inherited through the company chain", async () => {
    const parent = await db.addCompany();
    const child = await db.addCompany(parent, true);
    const inherited = await db.addBoundaryTo(child, true);
    await db.applyStig(await db.addSystem(inherited, "inherited system"), os);
    const user = await db.companyMember(parent, REVIEWER);
    await db.joinBoundary(target, user, REVIEWER);

    const { reference: compared } = await request(inherited, target, os.id, user);
    expect(compared.id).toBe(os.id);
  });

  test("refuses the same boundary on both sides", async () => {
    await expect(request(reference, reference, os.id)).rejects.toMatchObject({
      statusCode: 400,
      data: {
        code: "VALIDATION_ERROR",
        issues: [{ message: "The reference and the target must be different boundaries." }],
      },
    });
  });

  test.each(["abc", "0", "99999999999"])("rejects the STIG id %s", async (stigId) => {
    await expect(request(reference, target, stigId)).rejects.toMatchObject({
      statusCode: 400,
      data: { code: "VALIDATION_ERROR" },
    });
  });
});
