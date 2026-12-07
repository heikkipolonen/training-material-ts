import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildRelease, checkResultProblems, changeLog, parseReleaseTag, previousTag, releaseProblems, sha256Sums } from "../scripts/release-evidence.ts";
import { tempFiles } from "./helpers.ts";

const REPORTS = ["approved-libraries-report", "lock-file-report", "vulnerabilities-report", "secrets-report"];

function gitIn(repo: string) {
  return (args: string[], env: Record<string, string> = {}) =>
    execFileSync("git", args, { cwd: repo, encoding: "utf8", env: { ...process.env, ...env } }).trim();
}

/** Repo, jossa main-haarassa on annettu määrä committeja. */
function repoWithMain(count: number): { repo: string; git: ReturnType<typeof gitIn>; commits: string[] } {
  const repo = tempFiles({});
  const git = gitIn(repo);
  git(["init", "-q", "-b", "main"]);
  git(["config", "user.email", "test@example.invalid"]);
  git(["config", "user.name", "Testi"]);
  mkdirSync(join(repo, "policy"));
  const commits: string[] = [];
  for (let i = 0; i < count; i++) {
    writeFileSync(join(repo, "policy", "approved-libraries.yml"), `versio: ${i}\n`);
    git(["add", "."]);
    git(["commit", "-q", "-m", `muutos ${i}`]);
    commits.push(git(["rev-parse", "HEAD"]));
  }
  return { repo, git, commits };
}

function writeChecks(dir: string, results: Record<string, string>): void {
  mkdirSync(dir, { recursive: true });
  for (const [name, result] of Object.entries(results)) {
    writeFileSync(join(dir, `${name}.json`), JSON.stringify({ result }));
  }
}

const allApproved = () => Object.fromEntries(REPORTS.map((r) => [r, "HYVAKSYTTY"]));

test("release tag v1.2.3 gives version 1.2.3", () => {
  assert.equal(parseReleaseTag("v1.2.3"), "1.2.3");
});

test("release tag accepts the refs/tags/ prefix from Build.SourceBranch", () => {
  assert.equal(parseReleaseTag("refs/tags/v10.0.1"), "10.0.1");
});

test("release tag without v or with extra parts is rejected", () => {
  for (const tag of ["1.2.3", "v1.2", "v1.2.3-rc1", "refs/heads/main", "v1.2.3 ", "v01.2.3", "v1.02.3", "v1.2.03"]) {
    assert.throws(() => parseReleaseTag(tag), /versiotagi/, tag);
  }
});

test("release is accepted when the tag points to HEAD on main", () => {
  const { repo, git } = repoWithMain(2);
  git(["tag", "v1.0.0"]);
  assert.deepEqual(releaseProblems(repo, "v1.0.0", "main"), []);
});

test("annotated tag is resolved to its commit", () => {
  const { repo, git } = repoWithMain(1);
  git(["tag", "-a", "v1.0.0", "-m", "julkaisu"]);
  assert.deepEqual(releaseProblems(repo, "v1.0.0", "main"), []);
});

test("release is rejected when the tag does not point to HEAD", () => {
  const { repo, git, commits } = repoWithMain(2);
  git(["tag", "v1.0.0", commits[0] ?? ""]);
  const problems = releaseProblems(repo, "v1.0.0", "main");
  assert.equal(problems.length, 1);
  assert.match(problems[0] ?? "", /ei osoita/);
});

test("release is rejected when the tagged commit is not on main", () => {
  const { repo, git } = repoWithMain(1);
  git(["checkout", "-q", "-b", "sivuhaara"]);
  writeFileSync(join(repo, "x.txt"), "x");
  git(["add", "."]);
  git(["commit", "-q", "-m", "sivu"]);
  git(["tag", "v1.0.0"]);
  const problems = releaseProblems(repo, "v1.0.0", "main");
  assert.equal(problems.length, 1);
  assert.match(problems[0] ?? "", /ei ole haarassa main/);
});

test("release is rejected when the tagged commit came from a merged branch, not from main itself", () => {
  const { repo, git } = repoWithMain(1);
  git(["checkout", "-q", "-b", "ominaisuus"]);
  writeFileSync(join(repo, "x.txt"), "keskeneräinen");
  git(["add", "."]);
  git(["commit", "-q", "-m", "välivaihe"]);
  git(["tag", "v1.0.0"]);
  git(["checkout", "-q", "main"]);
  git(["merge", "-q", "--no-ff", "-m", "yhdistä", "ominaisuus"]);
  git(["checkout", "-q", "v1.0.0"]);
  const problems = releaseProblems(repo, "v1.0.0", "main");
  assert.equal(problems.length, 1);
  assert.match(problems[0] ?? "", /ei ole haarassa main/);
});

test("release is rejected when the tag does not exist", () => {
  const { repo } = repoWithMain(1);
  assert.match(releaseProblems(repo, "v9.9.9", "main")[0] ?? "", /v9\.9\.9/);
});

test("release is rejected in a shallow clone", () => {
  const { repo, git } = repoWithMain(3);
  git(["tag", "v1.0.0"]);
  const clone = tempFiles({});
  execFileSync("git", ["clone", "-q", "--depth", "1", "--no-single-branch", `file://${repo}`, clone]);
  gitIn(clone)(["fetch", "-q", "--depth", "1", "origin", "tag", "v1.0.0"]);
  assert.match(releaseProblems(clone, "v1.0.0", "origin/main")[0] ?? "", /fetchDepth: 0/);
});

test("previous tag is the latest release tag before the commit", () => {
  const { repo, git, commits } = repoWithMain(3);
  git(["tag", "v1.0.0", commits[0] ?? ""]);
  git(["tag", "muu-tagi", commits[1] ?? ""]);
  git(["tag", "v1.1.0"]);
  assert.equal(previousTag(repo, commits[2] ?? ""), "v1.0.0");
});

test("first release has no previous tag", () => {
  const { repo, commits } = repoWithMain(2);
  assert.equal(previousTag(repo, commits[1] ?? ""), null);
});

test("change log lists commits after the previous tag", () => {
  const { repo, commits } = repoWithMain(3);
  const log = changeLog(repo, commits[0] ?? "", commits[2] ?? "");
  assert.match(log, /muutos 2/);
  assert.match(log, /muutos 1/);
  assert.doesNotMatch(log, /muutos 0/);
});

test("change log of the first release starts from the first commit", () => {
  const { repo, commits } = repoWithMain(2);
  assert.match(changeLog(repo, null, commits[1] ?? ""), /muutos 0/);
});

test("all four check reports approved gives no problems", () => {
  const dir = tempFiles({});
  writeChecks(dir, allApproved());
  assert.deepEqual(checkResultProblems(dir), []);
});

test("missing or rejected check report is a problem", () => {
  const dir = tempFiles({});
  writeChecks(dir, { ...allApproved(), "secrets-report": "HYLATTY" });
  const missing = tempFiles({});
  writeChecks(missing, { "approved-libraries-report": "HYVAKSYTTY" });
  assert.match(checkResultProblems(dir).join("\n"), /secrets-report.*HYLATTY/);
  assert.equal(checkResultProblems(missing).length, 3);
});

test("SHA256SUMS lists every file sorted, in sha256sum format, without itself", () => {
  const dir = tempFiles({ "b.txt": "b", "SHA256SUMS": "vanha" });
  mkdirSync(join(dir, "kansio a"));
  writeFileSync(join(dir, "kansio a", "a.txt"), "a");
  assert.equal(
    sha256Sums(dir),
    "3e23e8160039594a33894f6564e1b1348bbd7a0088d42c4acb73eeaed59c009d  b.txt\n" +
      "ca978112ca1bbdcafac231b39a23dc4da786eff8147c4e72b9807785afee48bb  kansio a/a.txt\n",
  );
});

test("building a release writes the evidence files and replaces stale ones", () => {
  const { repo, git } = repoWithMain(2);
  git(["tag", "v1.0.0"]);
  const out = join(repo, "artifacts", "julkaisu");
  writeChecks(join(out, "tarkastukset"), allApproved());
  writeFileSync(join(out, "sbom.json"), "{}");
  mkdirSync(join(out, "politiikka"));
  writeFileSync(join(out, "politiikka", "vanha.yml"), "x");

  const result = buildRelease({ repoDir: repo, tag: "refs/tags/v1.0.0", mainRef: "main", outputDir: out, pipeline: { runId: "42", requestedFor: "Testi" }, now: new Date("2026-12-07T10:00:00Z") });

  assert.deepEqual(result.problems, []);
  const info = JSON.parse(readFileSync(join(out, "julkaisu.json"), "utf8")) as { versio: string; tagi: string; commit: string; edellinenTagi: string | null; luotu: string; pipeline: Record<string, string>; tarkastukset: unknown[] };
  assert.equal(info.versio, "1.0.0");
  assert.equal(info.tagi, "v1.0.0");
  assert.equal(info.commit, git(["rev-parse", "HEAD"]));
  assert.equal(info.edellinenTagi, null);
  assert.equal(info.luotu, "2026-12-07T10:00:00.000Z");
  assert.equal(info.pipeline.runId, "42");
  assert.equal(info.tarkastukset.length, 4);
  assert.ok(existsSync(join(out, "muutokset.md")));
  assert.ok(existsSync(join(out, "politiikka", "approved-libraries.yml")));
  assert.ok(!existsSync(join(out, "politiikka", "vanha.yml")));
  const sums = readFileSync(join(out, "SHA256SUMS"), "utf8");
  assert.match(sums, / {2}julkaisu\.json\n/);
  assert.match(sums, / {2}sbom\.json\n/);
});

test("building a release without SBOM or with problems writes no julkaisu.json", () => {
  const { repo, git } = repoWithMain(1);
  git(["tag", "v1.0.0"]);
  const out = join(repo, "artifacts", "julkaisu");
  writeChecks(join(out, "tarkastukset"), allApproved());
  const result = buildRelease({ repoDir: repo, tag: "v1.0.0", mainRef: "main", outputDir: out, pipeline: {}, now: new Date() });
  assert.match(result.problems.join("\n"), /sbom\.json/);
  assert.ok(!existsSync(join(out, "julkaisu.json")));
});
