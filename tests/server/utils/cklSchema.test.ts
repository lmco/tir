import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { logCklSchemaFindings } from "~/server/utils/cklSchema";

const warning = vi.fn();

const ckl = (status: string) =>
  Buffer.from(`<?xml version="1.0" encoding="UTF-8"?>
<CHECKLIST>
  <ASSET>
    <ROLE>None</ROLE><ASSET_TYPE>Computing</ASSET_TYPE><HOST_NAME>host</HOST_NAME>
    <HOST_IP/><HOST_MAC/><HOST_FQDN/><TECH_AREA/><TARGET_KEY>1</TARGET_KEY>
    <WEB_OR_DATABASE>false</WEB_OR_DATABASE><WEB_DB_SITE/><WEB_DB_INSTANCE/>
  </ASSET>
  <STIGS><iSTIG>
    <STIG_INFO><SI_DATA><SID_NAME>stigid</SID_NAME><SID_DATA>Example</SID_DATA></SI_DATA></STIG_INFO>
    <VULN>
      <STIG_DATA><VULN_ATTRIBUTE>Vuln_Num</VULN_ATTRIBUTE><ATTRIBUTE_DATA>V-1</ATTRIBUTE_DATA></STIG_DATA>
      <STATUS>${status}</STATUS><FINDING_DETAILS/><COMMENTS/>
      <SEVERITY_OVERRIDE/><SEVERITY_JUSTIFICATION/>
    </VULN>
  </iSTIG></STIGS>
</CHECKLIST>`);

beforeEach(() => {
  vi.stubGlobal("logger", { warning });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

test("logs nothing for a schema-valid CKL v2 checklist", () => {
  logCklSchemaFindings(ckl("Open"), "valid.ckl");

  expect(warning).not.toHaveBeenCalled();
});

test("logs the file name and schema errors for a schema-invalid checklist", () => {
  logCklSchemaFindings(ckl("Passed"), "invalid.ckl");

  expect(warning).toHaveBeenCalledTimes(1);
  expect(warning).toHaveBeenCalledWith(
    expect.objectContaining({
      service: "SchemaValidation",
      event: "ckl.schema.failed",
      fileName: "invalid.ckl",
      reason: "invalid",
      errors: [expect.stringMatching(/^line 12: .*STATUS.*Passed/)],
    }),
  );
  expect(JSON.stringify(warning.mock.calls)).not.toContain("<CHECKLIST>");
});

test("logs a malformed checklist as malformed instead of throwing", () => {
  const truncated = ckl("Open").subarray(0, 200);

  expect(() => logCklSchemaFindings(truncated, "truncated.ckl")).not.toThrow();
  expect(warning).toHaveBeenCalledWith(
    expect.objectContaining({ fileName: "truncated.ckl", reason: "malformed" }),
  );
});
