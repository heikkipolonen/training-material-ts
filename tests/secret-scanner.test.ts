import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installSecretScanner } from "../scripts/lib/secret-scanner.ts";

/** Tee tar.gz, jossa on suoritettava tiedosto "betterleaks". */
function fakeArchive(): Buffer {
  const dir = mkdtempSync(join(tmpdir(), "arkisto-"));
  writeFileSync(join(dir, "betterleaks"), "#!/bin/sh\necho fake\n");
  chmodSync(join(dir, "betterleaks"), 0o755);
  execFileSync("tar", ["-czf", join(dir, "a.tar.gz"), "-C", dir, "betterleaks"]);
  return readFileSync(join(dir, "a.tar.gz"));
}

function manifest(sha256: string): string {
  const dir = mkdtempSync(join(tmpdir(), "manifesti-"));
  const path = join(dir, "secret-scanner.json");
  writeFileSync(
    path,
    JSON.stringify({
      tool: "betterleaks",
      version: "9.9.9",
      assets: { "test-x64": { url: "https://example.invalid/a.tar.gz", sha256 } },
    }),
  );
  return path;
}

const sha256 = (data: Buffer): string => createHash("sha256").update(data).digest("hex");

test("installs the binary when the checksum matches", async () => {
  const archive = fakeArchive();
  const toolsDir = mkdtempSync(join(tmpdir(), "tools-"));
  const binary = await installSecretScanner({
    manifestPath: manifest(sha256(archive)),
    toolsDir,
    platform: "test-x64",
    download: async () => archive,
  });
  assert.equal(binary, join(toolsDir, "betterleaks-9.9.9", "betterleaks"));
  assert.ok(existsSync(binary));
});

test("refuses a download whose checksum does not match", async () => {
  const toolsDir = mkdtempSync(join(tmpdir(), "tools-"));
  await assert.rejects(
    installSecretScanner({
      manifestPath: manifest("0".repeat(64)),
      toolsDir,
      platform: "test-x64",
      download: async () => fakeArchive(),
    }),
    /tarkistussumma/,
  );
  assert.ok(!existsSync(join(toolsDir, "betterleaks-9.9.9", "betterleaks")));
});

test("does not download again when already installed", async () => {
  const archive = fakeArchive();
  const toolsDir = mkdtempSync(join(tmpdir(), "tools-"));
  const options = { manifestPath: manifest(sha256(archive)), toolsDir, platform: "test-x64" };
  await installSecretScanner({ ...options, download: async () => archive });
  let downloads = 0;
  await installSecretScanner({
    ...options,
    download: async () => {
      downloads++;
      return archive;
    },
  });
  assert.equal(downloads, 0);
});

test("unsupported platform is a clear error", async () => {
  await assert.rejects(
    installSecretScanner({ manifestPath: manifest("0".repeat(64)), toolsDir: tmpdir(), platform: "sparc-solaris", download: async () => Buffer.alloc(0) }),
    /sparc-solaris/,
  );
});

test("install command verifies a local archive and refuses a wrong one", () => {
  const dir = mkdtempSync(join(tmpdir(), "arkisto-"));
  const archive = join(dir, "vaara.tar.gz");
  writeFileSync(archive, fakeArchive());
  const result = spawnSync(process.execPath, ["scripts/install-secret-scanner.ts", "--archive", archive, "--tools-dir", join(dir, "tools")], {
    encoding: "utf8",
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /tarkistussumma/);
  assert.ok(!existsSync(join(dir, "tools", "betterleaks-1.10.0")));
});
