/**
 * Tarkasta, ettei tiedostoissa ole salaisuuksia (API-avaimia, tokeneita, salasanoja).
 *
 * Käyttää Betterleaksia (asennetaan lukittuna ohjelmana, ks. tools/secret-scanner.json)
 * asetuksilla .secrets-scanner.toml: oletussäännöt ja oma ArcGIS-avaimen sääntö.
 * Ilman argumentteja tarkastetaan kaikki versionhallinnassa olevat tiedostot
 * (git ls-files). Valitsin --staged tarkastaa commitoitavan sisällön (git add),
 * ei työkopiota: sitä käyttää pre-commit-hook. Raportissa ei koskaan ole itse salaisuutta, vain sääntö, tiedosto ja rivi.
 *
 * Raportit: artifacts/secrets-report.txt ja .json. Exit-koodi 0 = hyväksytty, 1 = hylätty.
 */

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { failureCommands } from "./lib/azure-devops.ts";
import { APPROVED, REJECTED, parseArgs, writeReports, type Result } from "./lib/report.ts";
import { installSecretScanner } from "./lib/secret-scanner.ts";

const CONFIG_FILE = ".secrets-scanner.toml";
const REPORT_BASENAME = "secrets-report";

export interface SecretFinding {
  rule: string;
  description: string;
  file: string;
  line: number;
}

export interface SecretsReport {
  check: string;
  timestampUtc: string;
  scannedFiles: number;
  findings: SecretFinding[];
  error: string | null;
  result: Result;
  exitCode: number;
  remediation: string;
}

interface ScannerFinding {
  RuleID?: string;
  Description?: string;
  File?: string;
  StartLine?: number;
}

/** Aja tarkastin annetuille tiedostoille ja palauta raporttidata. */
export function runSecretsScan(
  binary: string,
  paths: string[],
  configPath = CONFIG_FILE,
  baseDir = process.cwd(),
): SecretsReport {
  const report: SecretsReport = {
    check: "Salaisuudet",
    timestampUtc: new Date().toISOString(),
    scannedFiles: paths.length,
    findings: [],
    error: null,
    result: REJECTED,
    exitCode: 1,
    remediation: "",
  };
  // Puuttuva tiedosto on virhe: tarkastin vain varoittaisi ja hyväksyisi.
  const missing = paths.filter((path) => !existsSync(path));
  if (missing.length > 0) {
    return Object.assign(report, {
      error: `Tarkastettavaa tiedostoa ei löydy: ${missing.join(", ")}`,
      remediation: "Korjaa tiedostopolut ja aja tarkastus uudelleen.",
    });
  }
  const tempDir = mkdtempSync(join(tmpdir(), "salaisuudet-"));
  const reportPath = join(tempDir, "report.json");
  try {
    if (paths.length > 0) {
      // --exit-code 0: löydökset luetaan raportista, joten muu exit-koodi tarkoittaa virhettä.
      // --redact: salaisuus ei päädy raporttiin eikä lokiin.
      execFileSync(
        binary,
        ["dir", "--no-banner", "--redact", "--exit-code", "0", "--log-level", "error",
          "--config", configPath, "--report-format", "json", "--report-path", reportPath, ...paths],
        { stdio: ["ignore", "pipe", "pipe"] },
      );
      if (!existsSync(reportPath)) {
        throw new Error("tarkastin ei kirjoittanut raporttia");
      }
      const raw = readFileSync(reportPath, "utf8");
      report.findings = (JSON.parse(raw) as ScannerFinding[])
        .map((f) => ({
          rule: f.RuleID ?? "",
          description: f.Description ?? "",
          file: relative(baseDir, f.File ?? ""),
          line: f.StartLine ?? 0,
        }))
        .sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
    }
  } catch (error) {
    const stderr = (error as { stderr?: Buffer }).stderr?.toString().trim();
    return Object.assign(report, {
      error: `Salaisuustarkastus epäonnistui: ${stderr || (error as Error).message}`,
      remediation: "Korjaa virhe ja aja tarkastus uudelleen.",
    });
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }

  if (report.findings.length > 0) {
    return Object.assign(report, {
      result: REJECTED,
      exitCode: 1,
      remediation:
        "Poista salaisuus koodista ja lue se ympäristömuuttujasta. Jos salaisuus on jo pushattu, " +
        "se on vuotanut: mitätöi se ja luo uusi. Väärän hälytyksen voi merkitä rivin loppuun " +
        "kommentilla `betterleaks:allow`, ja katselmoija hyväksyy sen PR:ssä.",
    });
  }
  return Object.assign(report, { result: APPROVED, exitCode: 0, remediation: "Ei korjaustarvetta." });
}

export function formatTextReport(report: SecretsReport): string {
  const lines = [
    `TARKASTUS: ${report.check}`,
    `AIKA_UTC: ${report.timestampUtc}`,
    `TARKASTETUT_TIEDOSTOT: ${report.scannedFiles}`,
    `TULOS: ${report.result}`,
  ];
  if (report.error) {
    lines.push(`VIRHE: ${report.error}`);
  }
  lines.push(...report.findings.map((f) => `SALAISUUS: ${f.file}:${f.line} ${f.rule} (${f.description})`));
  if (!report.error && report.findings.length === 0) {
    lines.push("SALAISUUDET: ei ole");
  }
  lines.push(`KORJAUSOHJE: ${report.remediation}`);
  return `${lines.join("\n")}\n`;
}

export function formatAzureDevopsCommands(report: SecretsReport): string[] {
  if (report.result === APPROVED) {
    return [];
  }
  const errors = report.findings.map((f) => ({
    message: `Mahdollinen salaisuus: ${f.rule} (${f.description})`,
    sourcepath: f.file,
    linenumber: f.line,
  }));
  return failureCommands(
    [...(report.error ? [report.error] : []), ...errors, `Korjausohje: ${report.remediation}`],
    "Salaisuustarkastus hylkäsi muutoksen",
  );
}

/**
 * Tarkasta commitoitava sisältö (staged), ei työkopiota. Tiedostot kirjoitetaan
 * väliaikaiseen kansioon Gitin indeksistä (git show :polku). Nimet luetaan
 * nollamerkillä eroteltuina, joten ä, ö ja välilyönnit toimivat.
 */
function errorReport(error: string): SecretsReport {
  return {
    check: "Salaisuudet",
    timestampUtc: new Date().toISOString(),
    scannedFiles: 0,
    findings: [],
    error,
    result: REJECTED,
    exitCode: 1,
    remediation: "Korjaa virhe ja aja tarkastus uudelleen. Tarkastus ei voi hyväksyä, jos se ei näe tiedostoja.",
  };
}

function git(repoDir: string, args: string[]): string {
  return execFileSync("git", args, { cwd: repoDir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 256 * 1024 * 1024 });
}

/** Tarkasta kaikki versionhallinnassa olevat tiedostot. Git-virhe tai nolla tiedostoa on virhe, ei hyväksyntä. */
export function scanTracked(binary: string, repoDir: string, configPath = CONFIG_FILE): SecretsReport {
  let files: string[];
  try {
    files = git(repoDir, ["ls-files", "-z"])
      .split("\0")
      .filter((path) => path !== "")
      .map((path) => join(repoDir, path))
      .filter((path) => existsSync(path));
  } catch (error) {
    return errorReport(`git ls-files epäonnistui: ${(error as Error).message}`);
  }
  if (files.length === 0) {
    return errorReport("Versionhallinnassa ei ole yhtään tarkastettavaa tiedostoa");
  }
  return runSecretsScan(binary, files, configPath, repoDir);
}

/**
 * Tarkasta commitoitava sisältö (staged), ei työkopiota. Tiedostot kirjoitetaan
 * väliaikaiseen kansioon Gitin indeksistä (git show :polku). Nimet luetaan
 * nollamerkillä eroteltuina, joten ä, ö ja välilyönnit toimivat. Uudelleennimetyt
 * tiedostot ovat mukana (--no-renames).
 */
export function scanStaged(binary: string, repoDir: string, configPath = CONFIG_FILE): SecretsReport {
  let staged: string[];
  try {
    staged = git(repoDir, ["diff", "--cached", "--name-only", "-z", "--no-renames", "--diff-filter=d"])
      .split("\0")
      .filter((path) => path !== "");
  } catch (error) {
    return errorReport(`git diff --cached epäonnistui: ${(error as Error).message}`);
  }
  const tempDir = mkdtempSync(join(tmpdir(), "staged-"));
  try {
    const files = staged.map((path) => {
      const target = join(tempDir, path);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, execFileSync("git", ["show", `:${path}`], { cwd: repoDir, maxBuffer: 256 * 1024 * 1024 }));
      return target;
    });
    return runSecretsScan(binary, files, configPath, tempDir);
  } catch (error) {
    return errorReport(`git show epäonnistui: ${(error as Error).message}`);
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

export async function main(argv: string[]): Promise<number> {
  const args = parseArgs(argv);
  const binary = await installSecretScanner();
  const report =
    args.options["staged"] === "true"
      ? scanStaged(binary, process.cwd())
      : args.positional.length > 0
        ? runSecretsScan(binary, args.positional)
        : scanTracked(binary, process.cwd());
  const text = formatTextReport(report);
  writeReports(args.outputDir, REPORT_BASENAME, text, report);
  process.stdout.write(text);
  if (args.azureDevops) {
    for (const command of formatAzureDevopsCommands(report)) {
      console.log(command);
    }
    return 0;
  }
  return report.exitCode;
}

if (import.meta.main) {
  process.exitCode = await main(process.argv.slice(2));
}
