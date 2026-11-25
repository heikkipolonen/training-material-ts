import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { formatAzureDevopsCommands, runSecretsScan } from "../scripts/check-secrets.ts";
import { installSecretScanner } from "../scripts/lib/secret-scanner.ts";
import { tempFiles } from "./helpers.ts";

/** Satunnainen avaimen näköinen merkkijono. Ei oikea avain. */
const fakeKey = (): string => `AAPT${randomBytes(54).toString("base64url")}`;

async function scan(files: Record<string, string>) {
  const binary = await installSecretScanner();
  const dir = tempFiles(files);
  return runSecretsScan(binary, Object.keys(files).map((name) => join(dir, name)));
}

test("ArcGIS key in code is found by the custom rule", async () => {
  const report = await scan({ "a.ts": `const key = "${fakeKey()}";\n` });
  assert.equal(report.result, "HYLATTY");
  assert.deepEqual(
    report.findings.map((f) => [f.rule, f.line]),
    [["arcgis-api-key", 1]],
  );
});

test("ArcGIS key in a function call argument is found", async () => {
  const report = await scan({ "b.ts": `\nawait searchItems({ authentication: ApiKeyManager.fromKey("${fakeKey()}") });\n` });
  assert.deepEqual(report.findings.map((f) => [f.rule, f.line]), [["arcgis-api-key", 2]]);
});

test("key read from environment is not a finding", async () => {
  const report = await scan({ "c.ts": `const key = process.env["ARCGIS_API_KEY"];\n` });
  assert.equal(report.result, "HYVAKSYTTY");
  assert.deepEqual(report.findings, []);
});

test("default rules are kept alongside the custom rule", async () => {
  // GitHubin henkilökohtaisen tokenin muoto: ghp_ ja 36 merkkiä.
  const token = `ghp_${randomBytes(27).toString("base64url").replace(/[-_]/g, "a").slice(0, 36)}`;
  const report = await scan({ "d.ts": `const token = "${token}";\n` });
  assert.equal(report.result, "HYLATTY");
  assert.ok(report.findings.every((f) => f.rule !== "arcgis-api-key"), JSON.stringify(report.findings));
});

test("findings never contain the secret itself", async () => {
  const key = fakeKey();
  const report = await scan({ "e.ts": `const key = "${key}";\n` });
  assert.ok(!JSON.stringify(report).includes(key));
});

test("azure devops commands point to file and line", async () => {
  const report = await scan({ "f.ts": `const key = "${fakeKey()}";\n` });
  const [first] = formatAzureDevopsCommands(report);
  assert.match(first ?? "", /^##vso\[task\.logissue type=error;sourcepath=.*f\.ts;linenumber=1\]/);
});
