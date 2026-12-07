/**
 * Julkaisun näyttöpaketti.
 *
 * Julkaisupipeline ajaa ensin tarkastukset (raportit kansioon <kansio>/tarkastukset),
 * luo SBOM:n (<kansio>/sbom.json) ja rakentaa ohjelman (<kansio>/ohjelma). Tämä komento
 * tarkistaa, että julkaisu on kunnossa, ja täydentää näyttöpaketin:
 *
 * - julkaisu.json  versio, tagi, commit, edellinen tagi, pipeline-ajo, tarkastusten tulokset
 * - muutokset.md   commitit edellisestä julkaisusta
 * - politiikka/    hyväksytyt kirjastot ja poikkeukset julkaisuhetkellä
 * - SHA256SUMS     kaikkien tiedostojen tarkistussummat (sha256sum -c SHA256SUMS)
 *
 * Julkaisu hylätään, jos tagi ei ole muotoa vX.Y.Z, tagi ei osoita tarkastettuun
 * committiin, commit ei ole päähaarassa tai jokin tarkastus puuttuu tai on hylätty.
 *
 * Käyttö: npm run release-evidence -- --tag v1.2.3 [--main-ref origin/main] [--output-dir artifacts/julkaisu] [--azure-devops]
 * Exit-koodi 0 = hyväksytty, 1 = hylätty.
 */

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { failureCommands } from "./lib/azure-devops.ts";
import { APPROVED, parseArgs } from "./lib/report.ts";

/** Tarkastukset, joiden raportti pitää olla näyttöpaketissa hyväksyttynä. */
export const REQUIRED_REPORTS = ["approved-libraries-report", "lock-file-report", "vulnerabilities-report", "secrets-report"];
const POLICY_DIR = "policy";
const SUMS_FILE = "SHA256SUMS";

function git(repoDir: string, args: string[]): string {
  return execFileSync("git", args, { cwd: repoDir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 256 * 1024 * 1024 }).trim();
}

function gitOk(repoDir: string, args: string[]): boolean {
  try {
    git(repoDir, args);
    return true;
  } catch {
    return false;
  }
}

/** Tagin nimi ilman refs/tags/-alkua. */
function tagName(tag: string): string {
  return tag.startsWith("refs/tags/") ? tag.slice("refs/tags/".length) : tag;
}

/** Versio tagista vX.Y.Z (myös refs/tags/vX.Y.Z). Muu muoto heittää virheen. */
export function parseReleaseTag(tag: string): string {
  const match = /^v((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*))$/.exec(tagName(tag));
  if (!match?.[1]) {
    throw new Error(`'${tag}' ei ole versiotagi muotoa vX.Y.Z (esim. v1.2.3)`);
  }
  return match[1];
}

/** Ongelmat tagin ja commitin välillä. Tyhjä lista = kunnossa. */
export function releaseProblems(repoDir: string, tag: string, mainRef: string): string[] {
  if (git(repoDir, ["rev-parse", "--is-shallow-repository"]) === "true") {
    return ["matala klooni (shallow clone): päähaaratarkistus tarvitsee koko historian. Aseta pipelineen checkout fetchDepth: 0."];
  }
  const name = tagName(tag);
  let tagged: string;
  try {
    tagged = git(repoDir, ["rev-parse", "--verify", `refs/tags/${name}^{commit}`]);
  } catch {
    return [`tagia ${name} ei löydy repositoriosta`];
  }
  const head = git(repoDir, ["rev-parse", "HEAD"]);
  if (tagged !== head) {
    return [`tagi ${name} ei osoita tarkastettuun committiin (tagi ${tagged.slice(0, 7)}, tarkastettu ${head.slice(0, 7)})`];
  }
  if (!gitOk(repoDir, ["rev-parse", "--verify", `${mainRef}^{commit}`])) {
    return [`päähaaraa ${mainRef} ei löydy: hae se ennen tarkistusta (git fetch origin main)`];
  }
  // Vain päähaaran omat commitit (--first-parent): yhdistetyn haaran välivaihe ei ole koskaan
  // ollut päähaaran tila, vaikka se löytyy päähaaran historiasta.
  if (!git(repoDir, ["rev-list", "--first-parent", mainRef]).split("\n").includes(head)) {
    return [`tagattu commit ${head.slice(0, 7)} ei ole haarassa ${mainRef.replace(/^origin\//, "")}: julkaise vain päähaarasta`];
  }
  return [];
}

/** Edellinen versiotagi ennen committia, tai null jos tämä on ensimmäinen julkaisu. */
export function previousTag(repoDir: string, commit: string): string | null {
  if (!gitOk(repoDir, ["rev-parse", "--verify", `${commit}^`])) {
    return null;
  }
  try {
    return git(repoDir, ["describe", "--tags", "--abbrev=0", "--match", "v[0-9]*.[0-9]*.[0-9]*", `${commit}^`]);
  } catch {
    return null;
  }
}

/** Muutosloki Markdownina: päähaaran commitit välillä from..to (from null = alusta asti). */
export function changeLog(repoDir: string, from: string | null, to: string): string {
  const range = from === null ? to : `${from}..${to}`;
  const lines = git(repoDir, ["log", "--first-parent", "--date=short", "--format=- %h %ad %an: %s", range]);
  const heading = from === null ? "Muutokset (ensimmäinen julkaisu)" : `Muutokset edellisestä julkaisusta (${from})`;
  return `# ${heading}\n\n${lines === "" ? "Ei muutoksia." : lines}\n`;
}

export interface CheckResult {
  file: string;
  result: string;
}

function readCheckResults(dir: string): Map<string, string> {
  const results = new Map<string, string>();
  for (const name of REQUIRED_REPORTS) {
    const path = join(dir, `${name}.json`);
    if (existsSync(path)) {
      const data = JSON.parse(readFileSync(path, "utf8")) as { result?: unknown };
      results.set(name, typeof data.result === "string" ? data.result : "tuntematon");
    }
  }
  return results;
}

/** Puuttuvat ja hylätyt tarkastusraportit. Tyhjä lista = kaikki hyväksytty. */
export function checkResultProblems(dir: string): string[] {
  const results = readCheckResults(dir);
  return REQUIRED_REPORTS.flatMap((name) => {
    const result = results.get(name);
    if (result === undefined) {
      return [`tarkastusraportti ${name}.json puuttuu`];
    }
    return result === APPROVED ? [] : [`tarkastus ${name}: ${result}`];
  });
}

function listFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(dir, join(entry.parentPath, entry.name)).split(sep).join("/"))
    .filter((path) => path !== SUMS_FILE)
    .sort();
}

/** Tarkistussummat sha256sum-muodossa (`<hash>  <polku>`), aakkosjärjestyksessä, ilman SHA256SUMS-tiedostoa. */
export function sha256Sums(dir: string): string {
  return listFiles(dir)
    .map((path) => `${createHash("sha256").update(readFileSync(join(dir, path))).digest("hex")}  ${path}\n`)
    .join("");
}

export interface ReleaseOptions {
  repoDir: string;
  tag: string;
  mainRef: string;
  outputDir: string;
  /** Pipeline-ajon tiedot (Azure DevOpsin muuttujista); tyhjä paikallisesti. */
  pipeline: Record<string, string | undefined>;
  now: Date;
}

/** Tarkista julkaisu ja kirjoita näyttöpaketti. Ongelmien kanssa julkaisu.json jää kirjoittamatta. */
export function buildRelease(options: ReleaseOptions): { problems: string[] } {
  const { repoDir, outputDir } = options;
  let version: string;
  try {
    version = parseReleaseTag(options.tag);
  } catch (error) {
    return { problems: [(error as Error).message] };
  }
  const problems = [...releaseProblems(repoDir, options.tag, options.mainRef), ...checkResultProblems(join(outputDir, "tarkastukset"))];
  if (!existsSync(join(outputDir, "sbom.json"))) {
    problems.push("SBOM puuttuu (sbom.json)");
  }
  if (problems.length > 0) {
    return { problems };
  }

  const commit = git(repoDir, ["rev-parse", "HEAD"]);
  const previous = previousTag(repoDir, commit);
  writeFileSync(join(outputDir, "muutokset.md"), changeLog(repoDir, previous, commit), "utf8");
  rmSync(join(outputDir, "politiikka"), { recursive: true, force: true });
  cpSync(join(repoDir, POLICY_DIR), join(outputDir, "politiikka"), { recursive: true });

  const checks: CheckResult[] = [...readCheckResults(join(outputDir, "tarkastukset"))].map(([name, result]) => ({ file: `tarkastukset/${name}.json`, result }));
  const info = {
    versio: version,
    tagi: tagName(options.tag),
    commit,
    edellinenTagi: previous,
    luotu: options.now.toISOString(),
    pipeline: options.pipeline,
    tarkastukset: checks,
  };
  writeFileSync(join(outputDir, "julkaisu.json"), `${JSON.stringify(info, null, 2)}\n`, "utf8");
  writeFileSync(join(outputDir, SUMS_FILE), sha256Sums(outputDir), "utf8");
  return { problems: [] };
}

function main(): void {
  const args = parseArgs(process.argv.slice(2));
  const outputDir = args.outputDir === "artifacts" ? join("artifacts", "julkaisu") : args.outputDir;
  const tag = args.options["tag"] ?? process.env["BUILD_SOURCEBRANCH"] ?? "";
  const env = process.env;
  const { problems } = buildRelease({
    repoDir: process.cwd(),
    tag,
    mainRef: args.options["main-ref"] ?? "origin/main",
    outputDir,
    pipeline: {
      runId: env["BUILD_BUILDID"],
      runNumber: env["BUILD_BUILDNUMBER"],
      pipeline: env["BUILD_DEFINITIONNAME"],
      project: env["SYSTEM_TEAMPROJECT"],
      requestedFor: env["BUILD_REQUESTEDFOR"],
      url: env["SYSTEM_COLLECTIONURI"] && env["BUILD_BUILDID"] ? `${env["SYSTEM_COLLECTIONURI"]}${env["SYSTEM_TEAMPROJECT"]}/_build/results?buildId=${env["BUILD_BUILDID"]}` : undefined,
    },
    now: new Date(),
  });
  if (problems.length === 0) {
    console.log(`TULOS: HYVAKSYTTY\nNäyttöpaketti: ${outputDir}`);
    return;
  }
  console.log(["TULOS: HYLATTY", ...problems.map((p) => `- ${p}`)].join("\n"));
  if (args.azureDevops) {
    console.log(failureCommands(problems, "Julkaisu hylätty").join("\n"));
  }
  process.exitCode = 1;
}

if (import.meta.main) {
  main();
}
