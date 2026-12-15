import { describe, expect, test, vi } from "vitest";

import {
  hdfNessusControl,
  hdfNessusImpact,
  hdfNessusLockSeverity,
  hdfStatus,
  hdfStigControl,
  hdfStigImpact,
  hdfStigProfile,
  resolveStigItem,
  type HdfNessusItem,
  type HdfNessusPlugin,
} from "../../../server/utils/hdf";
import type {
  EvalSummaryAssessmentItem,
  EvalSummaryOverride,
  EvalSummaryStigData,
} from "../../../server/utils/evaluations";

vi.mock("../../../db/models", () => ({
  Boundary: {},
  CciItem: {},
  CciReference: {},
  System: {},
}));
vi.mock("../../../server/utils/evaluations", () => ({ getEvaluationSummary: vi.fn() }));
vi.mock("~/db/models/cve", () => ({ Cve: {} }));
vi.mock("~/db/models/nessusOverride", () => ({ NessusOverride: {} }));
vi.mock("~/db/models/nessusPlugin", () => ({ NessusPlugin: {} }));
vi.mock("~/db/models/nessusReport", () => ({ NessusReport: {} }));
vi.mock("~/db/models/nessusReportItem", () => ({ NessusReportItem: {} }));
vi.mock("~/db/models/protocols", () => ({ Protocol: {} }));

const START = "2026-12-02T00:00:00.000Z";

const item = (
  systemId: number,
  status: string,
  overrides: Partial<EvalSummaryAssessmentItem> = {},
): EvalSummaryAssessmentItem => ({
  id: systemId * 10,
  status,
  comments: "",
  finding_details: "",
  severityOverride: "",
  severityOverrideJustification: "",
  statusOverride: "",
  statusOverrideJustification: "",
  Assessment: { id: systemId, System: { id: systemId, name: `sys${systemId}` } },
  ...overrides,
});

const lock = (systemId: number, type: string, value: string): EvalSummaryOverride => ({
  type,
  value,
  systemId,
  systemName: `sys${systemId}`,
  stigDatumId: 1,
});

const stigData = (overrides: Partial<EvalSummaryStigData>): EvalSummaryStigData =>
  ({
    id: 1,
    vuln_num: "V-1000",
    group_title: "SRG-OS-000001",
    rule_id: "SV-1000r1_rule",
    rule_ver: "OS-00-000001",
    rule_title: "The rule title",
    severity: "medium",
    effectiveSeverity: "medium",
    vuln_discuss: "Discussion",
    check_check_content: "Check text",
    fixtext: "Fix text",
    AssessmentItems: [],
    Overrides: [],
    StigIdents: [{ text: "CCI-000366" }],
    ...overrides,
  }) as EvalSummaryStigData;

const plugin = (overrides: Partial<HdfNessusPlugin> = {}): HdfNessusPlugin => ({
  pluginId: 19506,
  pluginName: "Plugin name",
  severity: 3,
  riskFactor: "High",
  description: "Description",
  synopsis: "Synopsis",
  solution: "Solution",
  cves: [],
  ...overrides,
});

const nessusItem = (systemName: string, overrides: Partial<HdfNessusItem> = {}): HdfNessusItem => ({
  systemName,
  port: 443,
  protocol: "tcp",
  pluginSeverity: 3,
  pluginOutput: "output",
  severityOverride: null,
  severityOverrideJustification: null,
  statusOverride: null,
  statusOverrideJustification: null,
  statusLock: null,
  severityLock: null,
  ...overrides,
});

describe("status conversion", () => {
  test.each([
    ["Open", "failed"],
    ["NotAFinding", "passed"],
    ["Not_Reviewed", "skipped"],
    ["Not_Applicable", "skipped"],
    ["", "skipped"],
    [null, "skipped"],
  ])("%s becomes %s", (status, expected) => {
    expect(hdfStatus(status)).toBe(expected);
  });
});

describe("impact conversion", () => {
  test.each([
    ["high", 0.7],
    ["medium", 0.5],
    ["low", 0.3],
    ["unknown", 0.5],
  ])("STIG severity %s becomes %s", (severity, expected) => {
    expect(hdfStigImpact(severity, ["Open"])).toBe(expected);
  });

  test("a rule that is Not Applicable on every system has impact 0", () => {
    expect(hdfStigImpact("high", ["Not_Applicable", "Not_Applicable"])).toBe(0);
  });

  test("a rule that is Not Applicable on some systems keeps its impact", () => {
    expect(hdfStigImpact("high", ["Not_Applicable", "NotAFinding"])).toBe(0.7);
  });

  test("a rule without results keeps its impact", () => {
    expect(hdfStigImpact("low", [])).toBe(0.3);
  });

  test.each([
    [0, 0],
    [1, 0.3],
    [2, 0.5],
    [3, 0.7],
    [4, 0.9],
    [9, 0],
  ])("Nessus severity %s becomes %s", (severity, expected) => {
    expect(hdfNessusImpact(severity)).toBe(expected);
  });
});

describe("STIG overrides", () => {
  test("an item without overrides keeps its status and the STIG severity", () => {
    expect(resolveStigItem(item(1, "Open"), [], "medium")).toEqual({
      systemName: "sys1",
      status: "Open",
      severity: "medium",
      overrides: [],
    });
  });

  test("item overrides are applied and keep the original values", () => {
    const resolved = resolveStigItem(
      item(1, "Open", {
        statusOverride: "NotAFinding",
        statusOverrideJustification: "Mitigated",
        severityOverride: "low",
        severityOverrideJustification: "Isolated network",
      }),
      [],
      "high",
    );
    expect(resolved.status).toBe("NotAFinding");
    expect(resolved.severity).toBe("low");
    expect(resolved.overrides).toEqual([
      {
        system: "sys1",
        type: "status",
        value: "NotAFinding",
        original: "Open",
        justification: "Mitigated",
      },
      {
        system: "sys1",
        type: "severity",
        value: "low",
        original: "high",
        justification: "Isolated network",
      },
    ]);
  });

  test("a lock wins over the item override", () => {
    const resolved = resolveStigItem(
      item(1, "Open", {
        statusOverride: "NotAFinding",
        statusOverrideJustification: "Written for NotAFinding",
        severityOverride: "low",
        severityOverrideJustification: "Written for low",
      }),
      [lock(1, "status", "Not_Applicable"), lock(1, "severity", "CAT I")],
      "medium",
    );
    expect(resolved.status).toBe("Not_Applicable");
    expect(resolved.severity).toBe("high");
    expect(resolved.overrides).toEqual([
      {
        system: "sys1",
        type: "status",
        value: "Not_Applicable",
        original: "Open",
        locked: true,
      },
      { system: "sys1", type: "severity", value: "high", original: "medium", locked: true },
    ]);
  });

  test("a lock on another system is ignored", () => {
    const resolved = resolveStigItem(item(1, "Open"), [lock(2, "status", "NotAFinding")], "low");
    expect(resolved.status).toBe("Open");
    expect(resolved.overrides).toEqual([]);
  });
});

describe("STIG control", () => {
  test("has one result per system with the overridden status", () => {
    const control = hdfStigControl(
      stigData({
        effectiveSeverity: "high",
        AssessmentItems: [
          item(1, "Open", { finding_details: "Details", comments: "Comment" }),
          item(2, "Open"),
          item(3, "Not_Reviewed"),
        ],
        Overrides: [lock(2, "status", "NotAFinding"), lock(1, "severity", "CAT I")],
      }),
      START,
    );

    expect(control.id).toBe("V-1000");
    expect(control.impact).toBe(0.7);
    expect(control.descriptions).toEqual([
      { label: "check", data: "Check text" },
      { label: "fix", data: "Fix text" },
    ]);
    expect(control.results).toEqual([
      {
        status: "failed",
        code_desc: "sys1: Open",
        start_time: START,
        run_time: 0,
        message: "Details\n\nComment",
      },
      { status: "passed", code_desc: "sys2: NotAFinding", start_time: START, run_time: 0 },
      {
        status: "skipped",
        code_desc: "sys3: Not_Reviewed",
        start_time: START,
        run_time: 0,
        skip_message: "Not Reviewed",
      },
    ]);
    expect(control.tags).toMatchObject({
      gid: "V-1000",
      rid: "SV-1000r1_rule",
      stig_id: "OS-00-000001",
      severity: "high",
      original_severity: "medium",
      cci: ["CCI-000366"],
    });
    expect(control.tags.overrides).toHaveLength(2);
  });

  test("maps the rule's CCIs to NIST controls without duplicates", () => {
    const control = hdfStigControl(
      stigData({ StigIdents: [{ text: "CCI-000366" }, { text: "CCI-000213" }, { text: "CCI-9" }] }),
      START,
      new Map([
        ["CCI-000366", ["CM-6 b"]],
        ["CCI-000213", ["AC-3", "CM-6 b"]],
      ]),
    );
    expect(control.tags.nist).toEqual(["CM-6 b", "AC-3"]);
  });

  test("leaves out the NIST tag when no CCI maps to a control", () => {
    const control = hdfStigControl(stigData({}), START);
    expect(control.tags).not.toHaveProperty("nist");
  });

  test("leaves out the override tags when nothing is overridden", () => {
    const control = hdfStigControl(stigData({ AssessmentItems: [item(1, "NotAFinding")] }), START);
    expect(control.tags).not.toHaveProperty("overrides");
    expect(control.tags).not.toHaveProperty("original_severity");
  });

  test("is Not Applicable when an override makes every system Not Applicable", () => {
    const control = hdfStigControl(
      stigData({
        AssessmentItems: [item(1, "Open", { statusOverride: "Not_Applicable" })],
      }),
      START,
    );
    expect(control.impact).toBe(0);
    expect(control.results[0]).toMatchObject({
      status: "skipped",
      skip_message: "Not Applicable",
    });
  });
});

describe("STIG profile", () => {
  test("names the profile after the STIG and its release", () => {
    const profile = hdfStigProfile(
      { title: "Example STIG", version: 2, stigRelease: 5, stigDate: "2026-01-01", StigData: [] },
      START,
    );
    expect(profile).toMatchObject({
      name: "Example STIG",
      version: "V2R5",
      status: "loaded",
      controls: [],
    });
    expect(profile.sha256).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("Nessus control", () => {
  test("a finding without overrides fails at the plugin severity", () => {
    const control = hdfNessusControl(
      plugin({ cves: ["CVE-2026-0001"] }),
      [nessusItem("sys1")],
      START,
    );
    expect(control.id).toBe("19506");
    expect(control.impact).toBe(0.7);
    expect(control.results).toEqual([
      {
        status: "failed",
        code_desc: "sys1 tcp/443: Open",
        start_time: START,
        run_time: 0,
        message: "output",
      },
    ]);
    expect(control.tags).toEqual({
      severity: "High",
      plugin_severity: 3,
      risk_factor: "High",
      cve: ["CVE-2026-0001"],
    });
  });

  test("a severity override of None is applied and keeps the plugin severity", () => {
    const control = hdfNessusControl(
      plugin(),
      [nessusItem("sys1", { severityOverride: 0, severityOverrideJustification: "Not exposed" })],
      START,
    );
    expect(control.impact).toBe(0);
    expect(control.tags).toMatchObject({
      severity: "None",
      plugin_severity: 3,
      overrides: [
        {
          system: "sys1",
          type: "severity",
          value: "None",
          original: "High",
          justification: "Not exposed",
        },
      ],
    });
  });

  test("uses the highest severity across systems", () => {
    const control = hdfNessusControl(
      plugin({ severity: 2 }),
      [nessusItem("sys1", { severityOverride: 4 }), nessusItem("sys2", { severityOverride: 1 })],
      START,
    );
    expect(control.impact).toBe(0.9);
    expect(control.tags.severity).toBe("Critical");
  });

  test("status overrides set the result status and keep Open as the original", () => {
    const control = hdfNessusControl(
      plugin(),
      [
        nessusItem("sys1", {
          statusOverride: "NotAFinding",
          statusOverrideJustification: "Patched",
        }),
        nessusItem("sys2", { statusOverride: "Not_Applicable", severityOverride: 4 }),
      ],
      START,
    );
    expect(control.results.map((result) => result.status)).toEqual(["passed", "skipped"]);
    expect(control.impact).toBe(0.7);
    expect(control.tags.overrides).toContainEqual({
      system: "sys1",
      type: "status",
      value: "NotAFinding",
      original: "Open",
      justification: "Patched",
    });
  });

  test("a finding keeps the severity of the plugin version it was scanned with", () => {
    const control = hdfNessusControl(
      plugin({ severity: 2 }),
      [
        nessusItem("sys1", { pluginSeverity: 4 }),
        nessusItem("sys2", { pluginSeverity: 4, severityOverride: 1 }),
        nessusItem("sys3", { pluginSeverity: 2 }),
      ],
      START,
    );
    expect(control.impact).toBe(0.9);
    expect(control.tags.severity).toBe("Critical");
    expect(control.tags.overrides).toEqual([
      { system: "sys2", type: "severity", value: "Low", original: "Critical" },
    ]);
  });

  test("a lock wins over the override saved on the report item", () => {
    const control = hdfNessusControl(
      plugin(),
      [
        nessusItem("sys1", {
          statusOverride: "NotAFinding",
          statusOverrideJustification: "Written for NotAFinding",
          statusLock: "Open",
          severityOverride: 1,
          severityOverrideJustification: "Written for Low",
          severityLock: 4,
        }),
      ],
      START,
    );
    expect(control.results[0].status).toBe("failed");
    expect(control.impact).toBe(0.9);
    expect(control.tags.overrides).toEqual([
      { system: "sys1", type: "status", value: "Open", original: "Open", locked: true },
      { system: "sys1", type: "severity", value: "Critical", original: "High", locked: true },
    ]);
  });

  test("a status lock alone closes the finding", () => {
    const control = hdfNessusControl(
      plugin(),
      [nessusItem("sys1", { statusLock: "Not_Applicable" })],
      START,
    );
    expect(control.results[0].status).toBe("skipped");
    expect(control.impact).toBe(0);
  });

  test.each([
    ["0", 0],
    ["4", 4],
    ["High", 3],
    ["none", 0],
    ["", null],
    [null, null],
    ["9", null],
    ["CAT I", null],
  ])("severity lock value %s reads as %s", (value, expected) => {
    expect(hdfNessusLockSeverity(value)).toBe(expected);
  });

  test("a closed finding does not raise the severity of an open one", () => {
    const control = hdfNessusControl(
      plugin(),
      [
        nessusItem("sys1", { severityOverride: 0 }),
        nessusItem("sys2", { statusOverride: "NotAFinding" }),
      ],
      START,
    );
    expect(control.impact).toBe(0);
    expect(control.tags.severity).toBe("None");
  });

  test("is Not Applicable when every system is overridden to Not Applicable", () => {
    const control = hdfNessusControl(
      plugin(),
      [nessusItem("sys1", { statusOverride: "Not_Applicable" })],
      START,
    );
    expect(control.impact).toBe(0);
  });
});
