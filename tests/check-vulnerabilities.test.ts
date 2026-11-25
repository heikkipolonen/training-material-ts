import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { formatTextReport, parseAudit, runJsonCommand, runScan } from "../scripts/check-vulnerabilities.ts";
import { tempFiles } from "./helpers.ts";

const FINDINGS = readFileSync(new URL("./fixtures/npm-audit-findings.json", import.meta.url), "utf8");
const CLEAN = readFileSync(new URL("./fixtures/npm-audit-clean.json", import.meta.url), "utf8");
const MINIMATCH = "GHSA-g3hv-75wg-m249";
const GLOB = "GHSA-3g3m-2fjr-6pw4";
const TODAY = new Date("2026-12-01T12:00:00Z");

function exceptionsFile(content: string): string {
  return join(tempFiles({ "exceptions.yml": content }), "exceptions.yml");
}

const NONE = exceptionsFile("vulnerability_exceptions: []\n");

test("parseAudit returns one finding per package and advisory", () => {
  const findings = parseAudit(FINDINGS);
  assert.deepEqual(
    findings.map((f) => `${f.name} ${f.id}`).sort(),
    [`glob ${GLOB}`, `minimatch ${MINIMATCH}`],
  );
  const minimatch = findings.find((f) => f.name === "minimatch");
  assert.equal(minimatch?.severity, "moderate");
  assert.equal(minimatch?.url, `https://github.com/advisories/${MINIMATCH}`);
  assert.deepEqual(minimatch?.nodes, ["node_modules/glob/node_modules/minimatch", "node_modules/minimatch"]);
});

test("no vulnerabilities is approved", () => {
  const report = runScan(NONE, TODAY, () => CLEAN);
  assert.equal(report.result, "HYVAKSYTTY");
  assert.match(formatTextReport(report), /^HAAVOITTUVUUDET: ei ole$/m);
});

test("findings are rejected with GHSA ids", () => {
  const report = runScan(NONE, TODAY, () => FINDINGS);
  assert.equal(report.result, "HYLATTY");
  assert.equal(report.vulnerabilities.length, 2);
  assert.ok(report.vulnerabilities.every((v) => v.id.startsWith("GHSA-")));
  assert.match(formatTextReport(report), /^HAAVOITTUVUUS: minimatch GHSA-g3hv-75wg-m249 /m);
});

test("valid exception accepts only that advisory", () => {
  const path = exceptionsFile(`vulnerability_exceptions:\n  - id: ${MINIMATCH}\n    ticket: SEC-1\n    expires: 2026-12-31\n`);
  const report = runScan(path, TODAY, () => FINDINGS);
  assert.equal(report.acceptedVulnerabilities.length, 1);
  assert.equal(report.vulnerabilities.length, 1);
  assert.equal(report.vulnerabilities[0]?.id, GLOB);
  assert.equal(report.result, "HYLATTY");
});

test("expired exception is rejected", () => {
  const path = exceptionsFile(
    `vulnerability_exceptions:\n  - id: ${MINIMATCH}\n    ticket: SEC-1\n    expires: 2026-11-30\n  - id: ${GLOB}\n    ticket: SEC-2\n    expires: 2026-12-31\n`,
  );
  const report = runScan(path, TODAY, () => FINDINGS);
  assert.equal(report.expiredExceptions.length, 1);
  assert.equal(report.result, "HYLATTY");
  assert.match(formatTextReport(report), /^VANHENTUNUT_POIKKEUS: minimatch GHSA-g3hv-75wg-m249 \(SEC-1, 2026-11-30\)$/m);
});

test("exception without ticket is an error", () => {
  const path = exceptionsFile(`vulnerability_exceptions:\n  - id: ${MINIMATCH}\n    expires: 2026-12-31\n`);
  const report = runScan(path, TODAY, () => FINDINGS);
  assert.equal(report.exitCode, 1);
  assert.match(report.error ?? "", /ticket/);
});

test("missing exceptions file means no exceptions", () => {
  const report = runScan("/ei/ole/olemassa.yml", TODAY, () => CLEAN);
  assert.equal(report.result, "HYVAKSYTTY");
});

test("invalid audit JSON is an error, not approval", () => {
  const report = runScan(NONE, TODAY, () => "npm ERR! network");
  assert.equal(report.exitCode, 1);
  assert.match(report.error ?? "", /npm audit/);
});

test("audit failure is an error, not approval", () => {
  const report = runScan(NONE, TODAY, () => {
    throw new Error("ENOTFOUND registry.npmjs.org");
  });
  assert.equal(report.exitCode, 1);
  assert.match(report.error ?? "", /ENOTFOUND/);
});

test("exception whose id is not text is an error", () => {
  const path = exceptionsFile("vulnerability_exceptions:\n  - id: {a: 1}\n    ticket: SEC-1\n    expires: 2026-12-31\n");
  const report = runScan(path, TODAY, () => CLEAN);
  assert.equal(report.exitCode, 1);
  assert.match(report.error ?? "", /id/);
});

test("command output larger than 1 MB is read in full even when the command exits 1", () => {
  const output = runJsonCommand(process.execPath, ["-e", "process.stdout.write('x'.repeat(2000000)); process.exitCode = 1"]);
  assert.equal(output.length, 2000000);
});
