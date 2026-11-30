import { expect, test } from "vitest";
import { processNessus } from "~/utils/nessus";

const host = (name: string, tags: string) =>
  `<ReportHost name="${name}"><HostProperties>${tags}</HostProperties></ReportHost>`;
const credentialed = '<tag name="Credentialed_Scan">true</tag>';
const report = (hosts: string) =>
  `<NessusClientData_v2><Report>${hosts}</Report></NessusClientData_v2>`;

test("handles a single host with only one property", async () => {
  const result = await processNessus(report(host("one", credentialed)), []);
  expect(result.hostArray).toEqual([
    { name: "one", credentialed: "true", arrayPosition: null, systemId: null, systemMatch: false },
  ]);
});

test("handles one property in a multi-host report and still matches hosts with multiple properties", async () => {
  const result = await processNessus(
    report(
      host("one", credentialed) + host("two", credentialed + '<tag name="hostname">two</tag>'),
    ),
    [{ id: 123, hostName: "two" }],
  );
  expect(result.hostArray).toMatchObject([
    { name: "one", credentialed: "true", systemMatch: false },
    { name: "two", credentialed: "true", systemMatch: true, systemId: 123 },
  ]);
});
