import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { formatAzureDevopsCommands, runSecretsScan, scanStaged, scanTracked } from "../scripts/check-secrets.ts";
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

test("missing path is an error, not approval", async () => {
  const binary = await installSecretScanner();
  const report = runSecretsScan(binary, ["/ei/ole/olemassa.ts"]);
  assert.equal(report.exitCode, 1);
  assert.match(report.error ?? "", /olemassa\.ts/);
});

test("staged mode scans the staged content of a file with ä and a space in its name", async () => {
  const binary = await installSecretScanner();
  const repo = tempFiles({});
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, stdio: "pipe" });
  git("init", "-q");
  const file = "käyttäjän tiedot.ts";
  writeFileSync(join(repo, file), `const key = "${fakeKey()}";\n`);
  git("add", file);
  // Työkopiosta avain on poistettu, mutta commitoitava (staged) sisältö sisältää sen.
  writeFileSync(join(repo, file), "const key = process.env.ARCGIS_API_KEY;\n");
  const report = scanStaged(binary, repo);
  assert.equal(report.result, "HYLATTY");
  assert.deepEqual(report.findings.map((f) => [f.file, f.line, f.rule]), [[file, 1, "arcgis-api-key"]]);
});

test("staged mode with nothing staged is approved", async () => {
  const binary = await installSecretScanner();
  const repo = tempFiles({});
  execFileSync("git", ["init", "-q"], { cwd: repo });
  const report = scanStaged(binary, repo);
  assert.equal(report.result, "HYVAKSYTTY");
  assert.equal(report.scannedFiles, 0);
});

test("staged mode scans a renamed and edited file", async () => {
  const binary = await installSecretScanner();
  const repo = tempFiles({});
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, stdio: "pipe" });
  git("init", "-q");
  git("config", "user.email", "test@example.invalid");
  git("config", "user.name", "Testi");
  writeFileSync(join(repo, "vanha.ts"), Array.from({ length: 20 }, (_, i) => `const x${i} = ${i};`).join("\n") + "\n");
  git("add", "vanha.ts");
  git("commit", "-q", "-m", "alku");
  git("mv", "vanha.ts", "uusi.ts");
  writeFileSync(join(repo, "uusi.ts"), `${Array.from({ length: 20 }, (_, i) => `const x${i} = ${i};`).join("\n")}\nconst key = "${fakeKey()}";\n`);
  git("add", "uusi.ts");
  const report = scanStaged(binary, repo);
  assert.deepEqual(report.findings.map((f) => f.file), ["uusi.ts"]);
});

test("staged mode outside git is an error, not approval", async () => {
  const binary = await installSecretScanner();
  const report = scanStaged(binary, tempFiles({ "a.ts": "const x = 1;\n" }));
  assert.equal(report.exitCode, 1);
});

test("full scan outside git is an error, not approval", async () => {
  const binary = await installSecretScanner();
  const report = scanTracked(binary, tempFiles({ "a.ts": "const x = 1;\n" }));
  assert.equal(report.exitCode, 1);
  assert.match(report.error ?? "", /git/);
});

test("full scan with no tracked files is an error", async () => {
  const binary = await installSecretScanner();
  const repo = tempFiles({});
  execFileSync("git", ["init", "-q"], { cwd: repo });
  const report = scanTracked(binary, repo);
  assert.equal(report.exitCode, 1);
});
