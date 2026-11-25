/**
 * Tarkasta, ettei tiedostoissa ole salaisuuksia (API-avaimia, tokeneita, salasanoja).
 *
 * Käyttää Betterleaksia (asennetaan lukittuna ohjelmana, ks. tools/secret-scanner.json)
 * asetuksilla .secrets-scanner.toml: oletussäännöt ja oma ArcGIS-avaimen sääntö.
 * Ilman argumentteja tarkastetaan kaikki versionhallinnassa olevat tiedostot
 * (git ls-files). Raportissa ei koskaan ole itse salaisuutta, vain sääntö, tiedosto ja rivi.
 *
 * Raportit: artifacts/secrets-report.txt ja .json. Exit-koodi 0 = hyväksytty, 1 = hylätty.
 */

import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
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
export function runSecretsScan(binary: string, paths: string[], configPath = CONFIG_FILE): SecretsReport {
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
      const raw = existsSync(reportPath) ? readFileSync(reportPath, "utf8") : "[]";
      report.findings = (JSON.parse(raw) as ScannerFinding[])
        .map((f) => ({
          rule: f.RuleID ?? "",
          description: f.Description ?? "",
          file: relative(process.cwd(), f.File ?? ""),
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

function trackedFiles(): string[] {
  return execFileSync("git", ["ls-files", "-z"], { encoding: "utf8" })
    .split("\0")
    .filter((path) => path !== "" && existsSync(path));
}

export async function main(argv: string[]): Promise<number> {
  const args = parseArgs(argv);
  const binary = await installSecretScanner();
  const paths = args.positional.length > 0 ? args.positional : trackedFiles();
  const report = runSecretsScan(binary, paths);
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
