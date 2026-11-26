import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { SUPPRESSION_PATTERNS, baselineCommit, baselineDate, countSuppressions, diffPackages, lockPackagesAt } from "../scripts/lib/history.ts";
import { tempFiles } from "./helpers.ts";

const DISABLE = "eslint-" + "disable-next-line";
const MARKERS = [
  { name: "eslint-disable", pattern: SUPPRESSION_PATTERNS["eslint-disable"] },
  { name: "betterleaks:allow", pattern: SUPPRESSION_PATTERNS["betterleaks:allow"] },
];

function repoWithCommits(dates: string[]): { repo: string; commits: string[] } {
  const repo = tempFiles({});
  const git = (args: string[], env: Record<string, string> = {}) =>
    execFileSync("git", args, { cwd: repo, encoding: "utf8", env: { ...process.env, ...env } }).trim();
  git(["init", "-q"]);
  git(["config", "user.email", "test@example.invalid"]);
  git(["config", "user.name", "Testi"]);
  const commits = dates.map((date, i) => {
    writeFileSync(join(repo, "a.ts"), `// ${DISABLE} x\nconst a = ${i};\n`);
    git(["add", "a.ts"]);
    git(["commit", "-q", "-m", `c${i}`], { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date });
    return git(["rev-parse", "HEAD"]);
  });
  return { repo, commits };
}

test("baseline date is the first day of the previous month", () => {
  assert.equal(baselineDate(new Date("2026-12-01T05:00:00Z")).toISOString(), "2026-11-01T00:00:00.000Z");
});

test("baseline date in January is in December of the previous year", () => {
  assert.equal(baselineDate(new Date("2027-01-01T06:00:00Z")).toISOString(), "2026-12-01T00:00:00.000Z");
});

test("baseline commit is the last commit before the baseline date", () => {
  const { repo, commits } = repoWithCommits(["2026-10-15T12:00:00Z", "2026-11-20T12:00:00Z"]);
  assert.equal(baselineCommit(repo, new Date("2026-12-01T06:00:00Z")), commits[0]);
});

test("no commit before the baseline date gives null", () => {
  const { repo } = repoWithCommits(["2026-10-15T12:00:00Z"]);
  assert.equal(baselineCommit(repo, new Date("2026-11-05T06:00:00Z")), null);
});

test("baseline commit outside git throws", () => {
  assert.throws(() => baselineCommit(tempFiles({}), new Date("2026-12-01T06:00:00Z")));
});

test("lock packages keep every version of the same package", () => {
  const dir = tempFiles({
    "package-lock.json": JSON.stringify({
      packages: {
        "": { name: "demo" },
        "node_modules/a": { version: "1.0.0" },
        "node_modules/x/node_modules/a": { version: "2.0.0" },
        "node_modules/alias": { name: "real", version: "3.0.0" },
      },
    }),
  });
  assert.deepEqual([...lockPackagesAt(dir, null)].sort(), ["a@1.0.0", "a@2.0.0", "real@3.0.0"]);
});

test("package diff separates added, removed and changed", () => {
  assert.deepEqual(diffPackages(new Set(["a@1", "b@1", "@s/c@1"]), new Set(["a@2", "c@1", "@s/c@1"])), {
    added: ["c"],
    removed: ["b"],
    changed: [{ name: "a", from: ["1"], to: ["2"] }],
  });
});

test("suppression markers are counted at a commit and in the working tree", () => {
  const { repo, commits } = repoWithCommits(["2026-10-15T12:00:00Z"]);
  writeFileSync(join(repo, "b.ts"), `// ${DISABLE} y\nconst k = 1; /* ${DISABLE} */\nconst s = "x"; // betterleaks${":"}allow\n`);
  execFileSync("git", ["add", "b.ts"], { cwd: repo });
  assert.deepEqual(countSuppressions(repo, commits[0] ?? null, MARKERS), { "eslint-disable": 1, "betterleaks:allow": 0 });
  assert.deepEqual(countSuppressions(repo, null, MARKERS), { "eslint-disable": 3, "betterleaks:allow": 1 });
});

test("mentions in documentation, prose comments and strings are not suppressions", () => {
  const { repo } = repoWithCommits([]);
  writeFileSync(join(repo, "ohje.md"), `Merkitse \`// ${DISABLE} sääntö\` ja \`betterleaks${":"}allow\`.\n`);
  writeFileSync(join(repo, "c.ts"), `// Turha eslint-${"disable"}-kommentti on virhe.\nconst t = "kommentilla \`betterleaks${":"}allow\`";\n`);
  execFileSync("git", ["add", "ohje.md", "c.ts"], { cwd: repo });
  assert.deepEqual(countSuppressions(repo, null, MARKERS), { "eslint-disable": 0, "betterleaks:allow": 0 });
});

test("baseline follows the main line, not a merged feature branch", () => {
  const { repo, commits } = repoWithCommits(["2026-10-20T12:00:00Z"]);
  const git = (args: string[], date?: string) =>
    execFileSync("git", args, { cwd: repo, encoding: "utf8", env: { ...process.env, ...(date ? { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } : {}) } }).trim();
  const main = git(["branch", "--show-current"]);
  git(["checkout", "-q", "-b", "ominaisuus"]);
  writeFileSync(join(repo, "f.ts"), "const f = 1;\n");
  git(["add", "f.ts"]);
  git(["commit", "-q", "-m", "F"], "2026-10-30T12:00:00Z");
  git(["checkout", "-q", main]);
  git(["merge", "-q", "--no-ff", "-m", "M2", "ominaisuus"], "2026-11-05T12:00:00Z");
  assert.equal(baselineCommit(repo, new Date("2026-12-01T06:00:00Z")), commits[0]);
});

test("shallow clone is an error, not a missing baseline", () => {
  const { repo } = repoWithCommits(["2026-10-15T12:00:00Z", "2026-11-20T12:00:00Z"]);
  const clone = join(tempFiles({}), "matala");
  execFileSync("git", ["clone", "-q", "--depth", "1", `file://${repo}`, clone]);
  assert.throws(() => baselineCommit(clone, new Date("2026-12-01T06:00:00Z")), /matala klooni/);
});

test("lock packages at an unknown revision is an error", () => {
  const { repo } = repoWithCommits(["2026-10-15T12:00:00Z"]);
  assert.throws(() => lockPackagesAt(repo, "ei-ole-olemassa"));
});

test("lock file missing at a revision gives an empty set", () => {
  const { repo, commits } = repoWithCommits(["2026-10-15T12:00:00Z"]);
  assert.deepEqual([...lockPackagesAt(repo, commits[0] ?? null)], []);
});
