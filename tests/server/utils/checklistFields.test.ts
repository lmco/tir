import { expect, test } from "vitest";
import { parseStringPromise } from "xml2js";
import { cleanXml, readSeverity } from "../../../lib/checklistFields";

test("XML 1.0 preserves Unicode and whitespace but removes forbidden characters", async () => {
  const xml = cleanXml("<r>\u0000\u0007\u000b\u001f\ud800\uffff🌊\n\t&amp;</r>");
  expect((await parseStringPromise(xml)).r).toBe("🌊\n\t&");
});

test("CKLB severity and justification are read together", () => {
  const severity = { severity: "high", reason: "reviewed" };
  expect(readSeverity({ severity })).toEqual(severity);
  expect(readSeverity({})).toEqual({ severity: null, reason: null });
});
