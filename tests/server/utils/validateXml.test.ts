import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { XmlDocument } from "libxml2-wasm";
import { afterAll, expect, test, vi } from "vitest";
import { MalformedXmlError, validateXml, XmlTooLargeError } from "~/server/utils/validateXml";

const tempDir = fs.mkdtempSync(join(tmpdir(), "validate-xml-test-"));

afterAll(() => {
  fs.rmSync(tempDir, { recursive: true, force: true });
});

const xccdf = (results: string[], doctype = "") => `<?xml version="1.0" encoding="UTF-8"?>
${doctype}<Benchmark xmlns="http://checklists.nist.gov/xccdf/1.2" id="xccdf_mil.disa.stig_benchmark_Test">
  <status>accepted</status>
  <title xml:lang="en">Test</title>
  <version>1</version>
  <Rule id="xccdf_mil.disa.stig_rule_SV-1r1_rule"><title>r1</title></Rule>
  <TestResult id="xccdf_mil.disa.stig_testresult_test" end-time="2026-12-01T00:00:00">
    <target>host1</target>
${results
  .map(
    (result) =>
      `    <rule-result idref="xccdf_mil.disa.stig_rule_SV-1r1_rule"><result>${result}</result></rule-result>`,
  )
  .join("\n")}
    <score>100</score>
  </TestResult>
</Benchmark>
`;

const cciList = `<?xml version="1.0" encoding="utf-8"?>
<cci_list xmlns="http://iase.disa.mil/cci">
  <metadata><version>2026-01-15</version><publishdate>2026-01-15</publishdate></metadata>
  <cci_items>
    <cci_item id="CCI-000001">
      <status>draft</status>
      <publishdate>2009-05-13</publishdate>
      <contributor>DISA FSO</contributor>
      <definition>Test definition.</definition>
      <type>policy</type>
      <references>
        <reference creator="NIST" title="NIST SP 800-53" version="3" location="https://csrc.nist.gov" index="AC-1 a" />
      </references>
    </cci_item>
  </cci_items>
</cci_list>
`;

test("accepts a valid XCCDF result as a Buffer or a string", () => {
  const xml = xccdf(["pass", "fail"]);

  expect(validateXml(Buffer.from(xml), "xccdf_1.2.xsd")).toEqual({ valid: true, errors: [] });
  expect(validateXml(xml, "xccdf_1.2.xsd")).toEqual({ valid: true, errors: [] });
});

test("resolves the imports of the XCCDF schema from lib/schema", () => {
  const result = validateXml(
    xccdf(["pass"]).replace('xml:lang="en"', 'xml:lang="not a language"'),
    "xccdf_1.2.xsd",
  );

  expect(result.valid).toBe(false);
  expect(result.errors[0]).toMatch(/^line 4: .*lang/);
});

test("reports schema errors with their line", () => {
  const result = validateXml(xccdf(["pass", "bogus"]), "xccdf_1.2.xsd");

  expect(result.valid).toBe(false);
  expect(result.errors).toHaveLength(1);
  expect(result.errors[0]).toMatch(/^line 10: .*'bogus' is not an element of the set/);
});

test("reports at most 100 errors and counts the rest", () => {
  const result = validateXml(xccdf(Array(150).fill("bogus")), "xccdf_1.2.xsd");

  expect(result.valid).toBe(false);
  expect(result.errors).toHaveLength(101);
  expect(result.errors[100]).toBe("50 more errors not shown.");
});

test("validates a CCI list against its own schema", () => {
  expect(validateXml(cciList, "cci.xsd")).toEqual({ valid: true, errors: [] });

  const result = validateXml(cciList.replace("<status>draft</status>", ""), "cci.xsd");
  expect(result.valid).toBe(false);
  expect(result.errors[0]).toMatch(/status/);
});

test.each([
  ["a truncated", xccdf(["pass"]).slice(0, 300)],
  ["an empty", ""],
])("throws MalformedXmlError for %s file", (_name, xml) => {
  expect(() => validateXml(xml, "xccdf_1.2.xsd")).toThrow(MalformedXmlError);
});

const declared = (encoding: string) =>
  xccdf(["pass"])
    .replace('encoding="UTF-8"', `encoding="${encoding}"`)
    .replace(">Test</title>", ">R\u00E9sum\u00E9</title>");
const utf32le = (text: string) => {
  const bytes = Buffer.alloc(text.length * 4);
  [...text].forEach((char, index) => bytes.writeUInt32LE(char.codePointAt(0) ?? 0, index * 4));
  return bytes;
};
const bom = (bytes: number[], body: Buffer) => Buffer.concat([Buffer.from(bytes), body]);

test.each([
  ["UTF-16LE with a BOM", bom([0xff, 0xfe], Buffer.from(declared("UTF-16"), "utf16le"))],
  ["UTF-16BE with a BOM", bom([0xfe, 0xff], Buffer.from(declared("UTF-16"), "utf16le").swap16())],
  ["UTF-16LE without a BOM", Buffer.from(declared("UTF-16"), "utf16le")],
  ["UTF-32LE with a BOM", bom([0xff, 0xfe, 0, 0], utf32le(declared("UTF-32")))],
])("rejects %s as malformed, like the UTF-8 importers", (_name, bytes) => {
  expect(() => validateXml(bytes, "xccdf_1.2.xsd")).toThrow(MalformedXmlError);
});

test.each([
  ["UTF-8 with a BOM", bom([0xef, 0xbb, 0xbf], Buffer.from(declared("UTF-8")))],
  ["declared ISO-8859-1", Buffer.from(declared("ISO-8859-1"), "latin1")],
  ["Latin-1 bytes declared as UTF-8", Buffer.from(declared("UTF-8"), "latin1")],
])("accepts %s, like the UTF-8 importers", (_name, bytes) => {
  expect(validateXml(bytes, "xccdf_1.2.xsd")).toEqual({ valid: true, errors: [] });
});

test("refuses a file over 350 MB before copying it into the wasm heap", () => {
  validateXml(xccdf(["pass"]), "xccdf_1.2.xsd");
  const fromBuffer = vi.spyOn(XmlDocument, "fromBuffer");

  expect(() => validateXml(Buffer.alloc(350 * 1024 * 1024 + 1), "xccdf_1.2.xsd")).toThrow(
    XmlTooLargeError,
  );
  expect(fromBuffer).not.toHaveBeenCalled();
  fromBuffer.mockRestore();
});

test("does not resolve an external entity", () => {
  const entityFile = join(tempDir, "result.txt");
  fs.writeFileSync(entityFile, "pass");
  const doctype = `<!DOCTYPE Benchmark [<!ENTITY result SYSTEM "file://${entityFile}">]>\n`;

  const result = validateXml(xccdf(["&result;"], doctype), "xccdf_1.2.xsd");

  expect(result.valid).toBe(false);
  expect(result.errors[0]).toMatch(/entity reference/);
});

test("parses each schema once and reuses it", () => {
  validateXml(xccdf(["pass"]), "xccdf_1.2.xsd");
  validateXml(cciList, "cci.xsd");
  const fromBuffer = vi.spyOn(XmlDocument, "fromBuffer");

  validateXml(xccdf(["fail"]), "xccdf_1.2.xsd");
  validateXml(cciList, "cci.xsd");

  expect(fromBuffer).toHaveBeenCalledTimes(2);
  expect(fromBuffer.mock.calls.every(([, options]) => !options?.url)).toBe(true);
  fromBuffer.mockRestore();
});

test("rejects a schema that is not in lib/schema", () => {
  expect(() => validateXml(cciList, "missing.xsd")).toThrow("Unknown XML schema missing.xsd.");
});
