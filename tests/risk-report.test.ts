import { test } from "node:test";
import assert from "node:assert/strict";
import { buildRiskReport, formatMarkdown, type RiskInputs } from "../scripts/risk-report.ts";

const RUN = new Date("2026-12-01T06:00:00Z");
const ok = { error: null, result: "HYVAKSYTTY" as const, exitCode: 0, remediation: "", check: "x", timestampUtc: "" };

function inputs(overrides: Partial<RiskInputs> = {}): RiskInputs {
  return {
    runDate: RUN,
    approved: { ...ok, packageFiles: [], policyFile: "", dependencies: {}, unknownLibraries: [], unpinnedLibraries: [], unapprovedVersions: [], exceptionsUsed: [], expiredExceptions: [] },
    lock: { ...ok, lockFile: "", checkedPackages: 0, addedPackages: [], removedPackages: [], changedPackages: [], foreignRegistry: [], integrityMismatch: [] },
    vulns: {
      ...ok, policyFile: "",
      vulnerabilities: [{ name: "glob", id: "GHSA-1", title: "t", severity: "moderate", url: "u", range: "<2", nodes: [] }],
      acceptedVulnerabilities: [], expiredExceptions: [],
    },
    secrets: { ...ok, scannedFiles: 3, findings: [] },
    registry: [
      { name: "old", versions: ["1.0.0"], approvedOn: "2025-11-01" },
      { name: "new", versions: ["2.0.0"], approvedOn: "2026-11-25" },
      { name: "unknown-date", versions: ["3.0.0"], approvedOn: null },
    ],
    libraryExceptions: [{ name: "lib", ticket: "SEC-1", expires: "2026-11-30" }],
    vulnerabilityExceptions: [
      { id: "GHSA-a", ticket: "SEC-2", expires: "2026-12-31" },
      { id: "GHSA-b", ticket: "SEC-3", expires: "2027-03-01" },
    ],
    baseline: { rev: "abc1234", date: "2026-10-31" },
    packagesBefore: new Set(["a@1.0.0", "b@1.0.0", "w@3.3.3"]),
    packagesNow: new Set(["a@2.0.0", "c@1.0.0", "w@3.3.3", "w@4.0.0"]),
    suppressionsBefore: { "eslint-disable": 1, "betterleaks:allow": 0 },
    suppressionsNow: { "eslint-disable": 3, "betterleaks:allow": 0 },
    ...overrides,
  };
}

test("exceptions are classified as expired, expiring soon or valid", () => {
  const report = buildRiskReport(inputs());
  assert.deepEqual(
    report.exceptions.map((e) => [e.kind, e.ticket, e.state]),
    [
      ["kirjasto", "SEC-1", "vanhentunut"],
      ["haavoittuvuus", "SEC-2", "päättyy pian"],
      ["haavoittuvuus", "SEC-3", "voimassa"],
    ],
  );
});

test("an exception expiring today is expiring soon, not expired", () => {
  const report = buildRiskReport(inputs({ libraryExceptions: [{ name: "lib", ticket: "SEC-1", expires: "2026-12-01" }] }));
  assert.equal(report.exceptions[0]?.state, "päättyy pian");
});

test("approvals older than a year or without a date need review", () => {
  const report = buildRiskReport(inputs());
  assert.deepEqual(
    report.approvals.map((a) => [a.name, a.ageDays, a.needsReview]),
    [
      ["old", 395, true],
      ["new", 6, false],
      ["unknown-date", null, true],
    ],
  );
});

test("package changes keep both versions of the same package", () => {
  const report = buildRiskReport(inputs());
  assert.deepEqual(report.changes, {
    added: ["c"],
    removed: ["b"],
    changed: [
      { name: "a", from: ["1.0.0"], to: ["2.0.0"] },
      { name: "w", from: ["3.3.3"], to: ["3.3.3", "4.0.0"] },
    ],
  });
});

test("without a baseline there is no comparison", () => {
  const report = buildRiskReport(inputs({ baseline: null, packagesBefore: null, suppressionsBefore: null }));
  assert.equal(report.changes, null);
  assert.match(formatMarkdown(report), /ei vertailukohtaa/);
});

test("a check error is reported and shown as VIRHE", () => {
  const vulns = { ...inputs().vulns, error: "ENOTFOUND registry.npmjs.org", result: "HYLATTY" as const, exitCode: 1 };
  const report = buildRiskReport(inputs({ vulns }));
  assert.deepEqual(report.errors, ["Tunnetut haavoittuvuudet: ENOTFOUND registry.npmjs.org"]);
  const markdown = formatMarkdown(report);
  const checks = markdown.slice(markdown.indexOf("## Tarkastusten tila"), markdown.indexOf("## Päätökset"));
  assert.match(checks, /VIRHE/);
});

test("summary counts open vulnerabilities", () => {
  const report = buildRiskReport(inputs());
  assert.equal(report.summary.find((row) => row.area === "Tunnetut haavoittuvuudet")?.count, 1);
});

test("suppressions show current count and change", () => {
  const report = buildRiskReport(inputs());
  assert.deepEqual(report.suppressions, [
    { marker: "eslint-disable", now: 3, before: 1 },
    { marker: "betterleaks:allow", now: 0, before: 0 },
  ]);
});

test("markdown has the sections in order and the decision table", () => {
  const markdown = formatMarkdown(buildRiskReport(inputs()));
  const headings = [
    "## Yhteenveto", "## Tunnetut haavoittuvuudet", "## Poikkeukset", "## Hyväksytyt kirjastot",
    "## Muutokset edelliseen kuukauteen", "## Ohitusmerkinnät", "## Tarkastusten tila", "## Päätökset",
  ];
  const positions = headings.map((h) => markdown.indexOf(`\n${h}\n`));
  assert.ok(positions.every((p) => p > 0), JSON.stringify(positions));
  assert.deepEqual([...positions].sort((a, b) => a - b), positions);
  assert.match(markdown, /^# .*2026-12$/m);
  assert.ok(markdown.includes("| Riski | Päätös (hyväksy / korjaa) | Omistaja | Määräpäivä |"));
});

test("vulnerabilities whose exception has expired are listed and counted", () => {
  const vulns = { ...inputs().vulns, expiredExceptions: [{ name: "minimatch", id: "GHSA-x", ticket: "SEC-9", expires: "2026-11-30" }] };
  const report = buildRiskReport(inputs({ vulns }));
  assert.equal(report.summary.find((row) => row.area === "Tunnetut haavoittuvuudet")?.count, 2);
  const markdown = formatMarkdown(report);
  const section = markdown.slice(markdown.indexOf("## Tunnetut haavoittuvuudet"), markdown.indexOf("## Poikkeukset"));
  assert.match(section, /minimatch.*GHSA-x.*poikkeus vanhentunut/);
});

test("an unreadable approval date is unknown and needs review", () => {
  const report = buildRiskReport(inputs({ registry: [{ name: "x", versions: ["1.0.0"], approvedOn: "25.11.2025" }] }));
  assert.deepEqual(report.approvals.map((a) => [a.ageDays, a.needsReview]), [[null, true]]);
});

test("an unreadable expiry date is treated as expired", () => {
  const report = buildRiskReport(inputs({ libraryExceptions: [{ name: "lib", ticket: "SEC-1", expires: "?" }], vulnerabilityExceptions: [] }));
  assert.equal(report.exceptions[0]?.state, "vanhentunut");
});
