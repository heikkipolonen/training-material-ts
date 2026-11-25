import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { formatAzureDevopsCommands, formatTextReport, runCheck } from "../scripts/check-approved-libraries.ts";
import { tempFiles } from "./helpers.ts";

const TODAY = new Date("2026-12-01T12:00:00Z");

const POLICY = `
approved:
  - name: "@Esri/ArcGIS-Rest-Request"
    versions: ["4.11.1"]
  - name: yaml
    versions: ["2.9.1", "2.9.0"]
exceptions:
  - name: valid-exception
    versions: ["1.0.0"]
    ticket: SEC-1
    expires: 2026-12-31
  - name: expired-exception
    versions: ["1.0.0"]
    ticket: SEC-2
    expires: 2026-11-30
`;

function check(deps: Record<string, string>, devDeps: Record<string, string> = {}, policy = POLICY) {
  const dir = tempFiles({
    "package.json": JSON.stringify({ dependencies: deps, devDependencies: devDeps }),
    "policy.yml": policy,
  });
  return runCheck([join(dir, "package.json")], join(dir, "policy.yml"), TODAY);
}

test("approves exact approved versions", () => {
  const report = check({ "@esri/arcgis-rest-request": "4.11.1" }, { yaml: "2.9.1" });
  assert.equal(report.result, "HYVAKSYTTY");
  assert.equal(report.exitCode, 0);
});

test("rejects unknown library", () => {
  const report = check({ "left-pad": "1.3.0" });
  assert.equal(report.result, "HYLATTY");
  assert.deepEqual(report.unknownLibraries, ["left-pad"]);
});

test("rejects caret range as unpinned", () => {
  const report = check({}, { yaml: "^2.9.1" });
  assert.equal(report.result, "HYLATTY");
  assert.deepEqual(report.unpinnedLibraries, ["yaml"]);
});

test("rejects non-registry specs without throwing", () => {
  for (const spec of ["git+https://example.com/yaml.git", "file:../yaml", "npm:other@2.9.1", "latest"]) {
    const report = check({ yaml: spec });
    assert.equal(report.result, "HYLATTY", spec);
    assert.deepEqual(report.unpinnedLibraries, ["yaml"], spec);
  }
});

test("matches scoped names case-insensitively", () => {
  const report = check({ "@ESRI/arcgis-rest-request": "4.11.1" });
  assert.equal(report.result, "HYVAKSYTTY");
});

test("rejects unapproved version and lists approved ones", () => {
  const report = check({ yaml: "2.8.0" });
  assert.equal(report.result, "HYLATTY");
  assert.deepEqual(report.unapprovedVersions, [
    { name: "yaml", version: "2.8.0", approvedVersions: ["2.9.0", "2.9.1"] },
  ]);
});

test("uses valid exception", () => {
  const report = check({ "valid-exception": "1.0.0" });
  assert.equal(report.result, "HYVAKSYTTY");
  assert.deepEqual(report.exceptionsUsed, [{ name: "valid-exception", ticket: "SEC-1", expires: "2026-12-31" }]);
});

test("rejects expired exception", () => {
  const report = check({ "expired-exception": "1.0.0" });
  assert.equal(report.result, "HYLATTY");
  assert.deepEqual(report.expiredExceptions, [{ name: "expired-exception", ticket: "SEC-2", expires: "2026-11-30" }]);
});

test("rejects invalid registry YAML", () => {
  const report = check({ yaml: "2.9.1" }, {}, "approved: [");
  assert.equal(report.exitCode, 1);
  assert.match(report.error ?? "", /YAML/);
});

test("rejects registry without approved list", () => {
  const report = check({ yaml: "2.9.1" }, {}, "something: 1");
  assert.equal(report.exitCode, 1);
  assert.match(report.error ?? "", /approved/);
});

test("rejects missing package.json", () => {
  const dir = tempFiles({ "policy.yml": POLICY });
  const report = runCheck([join(dir, "package.json")], join(dir, "policy.yml"), TODAY);
  assert.equal(report.exitCode, 1);
  assert.match(report.error ?? "", /puuttuu/);
});

test("text report uses Finnish keys", () => {
  const text = formatTextReport(check({ "left-pad": "1.3.0" }));
  assert.match(text, /^TARKASTUS: /m);
  assert.match(text, /^TULOS: HYLATTY$/m);
  assert.match(text, /^TUNTEMATTOMAT_KIRJASTOT: left-pad$/m);
  assert.match(text, /^LUKITSEMATTOMAT_VERSIOT: ei ole$/m);
  assert.match(text, /^KORJAUSOHJE: /m);
});

test("azure devops commands for rejected report end with task failure", () => {
  const commands = formatAzureDevopsCommands(check({ "left-pad": "1.3.0" }));
  assert.match(commands[0] ?? "", /^##vso\[task\.logissue type=error\]Hyväksymätön kirjasto: left-pad \(package\.json\)$/);
  assert.match(commands.at(-1) ?? "", /^##vso\[task\.complete result=Failed;\]/);
});

test("azure devops commands are empty for approved report", () => {
  assert.deepEqual(formatAzureDevopsCommands(check({ yaml: "2.9.1" })), []);
});

test("rejects registry entry whose name is not text", () => {
  const report = check({ yaml: "2.9.1" }, {}, "approved:\n  - name: {a: 1}\n    versions: ['1.0.0']\n");
  assert.equal(report.exitCode, 1);
  assert.match(report.error ?? "", /name/);
});

function checkPackage(pkg: object) {
  const dir = tempFiles({ "package.json": JSON.stringify(pkg), "policy.yml": POLICY });
  return runCheck([join(dir, "package.json")], join(dir, "policy.yml"), TODAY);
}

test("peerDependencies are checked like other dependencies", () => {
  const report = checkPackage({ peerDependencies: { "left-pad": "1.3.0" } });
  assert.equal(report.result, "HYLATTY");
  assert.deepEqual(report.unknownLibraries, ["left-pad"]);
});

test("override to an unapproved package is rejected", () => {
  const report = checkPackage({ overrides: { "left-pad": "1.3.0" } });
  assert.equal(report.result, "HYLATTY");
  assert.deepEqual(report.unknownLibraries, ["left-pad"]);
});

test("override that swaps in another package with an npm alias is rejected", () => {
  const report = checkPackage({ overrides: { yaml: "npm:left-pad@1.3.0" } });
  assert.equal(report.result, "HYLATTY");
  assert.deepEqual(report.unpinnedLibraries, ["yaml"]);
});

test("nested override is rejected", () => {
  const report = checkPackage({ overrides: { yaml: { "left-pad": "1.3.0" } } });
  assert.equal(report.result, "HYLATTY");
  assert.deepEqual(report.unpinnedLibraries, ["yaml"]);
});

test("override to an approved exact version is approved", () => {
  const report = checkPackage({ overrides: { yaml: "2.9.1" } });
  assert.equal(report.result, "HYVAKSYTTY");
});
