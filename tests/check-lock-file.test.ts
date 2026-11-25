import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  checkInSync,
  checkIntegrity,
  checkResolvedHosts,
  runLockCheck,
  type PackageLock,
} from "../scripts/check-lock-file.ts";
import { tempFiles } from "./helpers.ts";

const GOOD = "sha512-hyva";

function lock(extra: PackageLock["packages"] = {}): PackageLock {
  return {
    lockfileVersion: 3,
    packages: {
      "": { name: "demo", version: "1.0.0" },
      "node_modules/yaml": {
        version: "2.9.1",
        resolved: "https://registry.npmjs.org/yaml/-/yaml-2.9.1.tgz",
        integrity: GOOD,
      },
      "node_modules/@esri/arcgis-rest-request": {
        version: "4.11.1",
        resolved: "https://registry.npmjs.org/@esri/arcgis-rest-request/-/arcgis-rest-request-4.11.1.tgz",
        integrity: GOOD,
      },
      ...extra,
    },
  };
}

/** npm-rekisterin vastaus: hash ja latausosoite samassa muodossa kuin oikeassa rekisterissä. */
const tarball = (name: string, version: string) =>
  `https://registry.npmjs.org/${name}/-/${name.split("/").at(-1)}-${version}.tgz`;
const registry = async (name: string, version: string) => ({ integrity: GOOD, tarball: tarball(name, version) });

test("registry packages pass the host check", () => {
  assert.deepEqual(checkResolvedHosts(lock()), []);
});

test("package from another host is reported", () => {
  const issues = checkResolvedHosts(
    lock({ "node_modules/evil": { version: "1.0.0", resolved: "https://evil.example/evil-1.0.0.tgz", integrity: GOOD } }),
  );
  assert.deepEqual(issues, [{ key: "node_modules/evil", detail: "https://evil.example/evil-1.0.0.tgz" }]);
});

test("matching integrity passes", async () => {
  assert.deepEqual(await checkIntegrity(lock(), registry), []);
});

test("tampered integrity is reported with package name and version", async () => {
  const seen: string[] = [];
  const issues = await checkIntegrity(
    lock({ "node_modules/a/node_modules/cfgv-like": { version: "1.0.0", resolved: "https://registry.npmjs.org/cfgv-like/-/cfgv-like-1.0.0.tgz", integrity: "sha512-muokattu" } }),
    async (name, version) => {
      seen.push(`${name}@${version}`);
      return registry(name, version);
    },
  );
  assert.deepEqual(issues, [{ key: "node_modules/a/node_modules/cfgv-like", detail: "cfgv-like@1.0.0" }]);
  assert.ok(seen.includes("@esri/arcgis-rest-request@4.11.1"), "scoped name kept");
});

test("missing integrity is reported", async () => {
  const issues = await checkIntegrity(
    lock({ "node_modules/x": { version: "1.0.0", resolved: "https://registry.npmjs.org/x/-/x-1.0.0.tgz" } }),
    registry,
  );
  assert.equal(issues.length, 1);
  assert.equal(issues[0]?.key, "node_modules/x");
});

test("in-sync lock file has no differences", () => {
  const dir = tempFiles({ "package.json": "{}", "package-lock.json": JSON.stringify(lock()) });
  const diff = checkInSync(dir, () => {});
  assert.deepEqual(diff, { added: [], removed: [], changed: [] });
});

test("entry missing from regenerated lock is reported as added by hand", () => {
  const injected = lock({ "node_modules/injected": { version: "6.6.6", resolved: "https://registry.npmjs.org/injected/-/injected-6.6.6.tgz", integrity: GOOD } });
  const dir = tempFiles({ "package.json": "{}", "package-lock.json": JSON.stringify(injected) });
  const diff = checkInSync(dir, (tempDir) => {
    const path = join(tempDir, "package-lock.json");
    const regenerated = JSON.parse(readFileSync(path, "utf8")) as PackageLock;
    delete regenerated.packages["node_modules/injected"];
    writeFileSync(path, JSON.stringify(regenerated));
  });
  assert.deepEqual(diff, { added: ["node_modules/injected"], removed: [], changed: [] });
});

test("regeneration runs in a copy, not in the repo", () => {
  const dir = tempFiles({ "package.json": "{}", "package-lock.json": JSON.stringify(lock()) });
  let used = "";
  checkInSync(dir, (tempDir) => {
    used = tempDir;
  });
  assert.notEqual(used, dir);
});

test("changed version is reported", () => {
  const dir = tempFiles({ "package.json": "{}", "package-lock.json": JSON.stringify(lock()) });
  const diff = checkInSync(dir, (tempDir) => {
    const path = join(tempDir, "package-lock.json");
    const regenerated = JSON.parse(readFileSync(path, "utf8")) as PackageLock;
    regenerated.packages["node_modules/yaml"] = { ...regenerated.packages["node_modules/yaml"], version: "2.9.2" };
    writeFileSync(path, JSON.stringify(regenerated));
  });
  assert.deepEqual(diff.changed, ["node_modules/yaml"]);
});

test("report rejects when any check finds something and uses Finnish keys", async () => {
  const dir = tempFiles({ "package.json": "{}", "package-lock.json": JSON.stringify(lock()) });
  const report = await runLockCheck(dir, () => {}, async (name, version) => ({ integrity: "sha512-muu", tarball: tarball(name, version) }));
  assert.equal(report.result, "HYLATTY");
  assert.equal(report.integrityMismatch.length, 2);
  const ok = await runLockCheck(dir, () => {}, registry);
  assert.equal(ok.result, "HYVAKSYTTY");
  assert.equal(ok.checkedPackages, 2);
});

test("registry failure is an error, not approval", async () => {
  const dir = tempFiles({ "package.json": "{}", "package-lock.json": JSON.stringify(lock()) });
  const report = await runLockCheck(dir, () => {}, async () => {
    throw new Error("verkko poikki");
  });
  assert.equal(report.exitCode, 1);
  assert.match(report.error ?? "", /verkko poikki/);
});

test("aliased package is looked up by its real name", async () => {
  const seen: string[] = [];
  await checkIntegrity(
    lock({ "node_modules/string-width-cjs": { name: "string-width", version: "4.2.3", resolved: "https://registry.npmjs.org/string-width/-/string-width-4.2.3.tgz", integrity: GOOD } }),
    async (name, version) => {
      seen.push(`${name}@${version}`);
      return registry(name, version);
    },
  );
  assert.ok(seen.includes("string-width@4.2.3"), seen.join(","));
  assert.ok(!seen.includes("string-width-cjs@4.2.3"));
});

test("name field that points to another package is reported", async () => {
  // Avain sanoo mitt, mutta name-kenttä ja hash ovat left-padin: rekisterin
  // left-pad-tiedoston osoite ei vastaa merkinnän latausosoitetta.
  const issues = await checkIntegrity(
    lock({ "node_modules/mitt": { name: "left-pad", version: "1.3.0", resolved: "https://registry.npmjs.org/mitt/-/mitt-1.3.0.tgz", integrity: GOOD } }),
    registry,
  );
  assert.deepEqual(issues.map((i) => i.key), ["node_modules/mitt"]);
});
