/**
 * Tarkasta lukitustiedoston kaikki paketit tunnettuja haavoittuvuuksia vasten.
 *
 * Käyttää komentoa `npm audit --json`. Se tarkastaa koko package-lock.jsonin:
 * myös transitiiviset riippuvuudet ja kehitystyökalut. Hyväksytyt poikkeukset
 * luetaan tiedostosta policy/vulnerability-exceptions.yml. Poikkeus on aina
 * määräaikainen: vanhentunut poikkeus hylätään uudelleen.
 *
 * Raportit: artifacts/vulnerabilities-report.txt ja .json. Exit-koodi 0 = hyväksytty, 1 = hylätty.
 */

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { parse } from "yaml";
import { failureCommands } from "./lib/azure-devops.ts";
import { APPROVED, REJECTED, isoDate, parseArgs, scalarText, writeReports, type Result } from "./lib/report.ts";

const DEFAULT_EXCEPTIONS_FILE = "policy/vulnerability-exceptions.yml";
const REPORT_BASENAME = "vulnerabilities-report";

export interface Finding {
  name: string;
  id: string;
  title: string;
  severity: string;
  url: string;
  /** Haavoittuvat versiot, esim. ">=7.0.0 <11.0.1" */
  range: string;
  /** Asennuspaikat lukitustiedostossa */
  nodes: string[];
}

interface VulnerabilityException {
  id: string;
  ticket: string;
  expires: string;
}

interface ExceptionUse {
  name: string;
  id: string;
  ticket: string;
  expires: string;
}

export interface VulnReport {
  check: string;
  timestampUtc: string;
  policyFile: string;
  vulnerabilities: Finding[];
  acceptedVulnerabilities: ExceptionUse[];
  expiredExceptions: ExceptionUse[];
  error: string | null;
  result: Result;
  exitCode: number;
  remediation: string;
}

export type Audit = () => string;

interface AuditVia {
  name?: string;
  title?: string;
  url?: string;
  severity?: string;
  range?: string;
}

interface AuditEntry {
  via?: (string | AuditVia)[];
  nodes?: string[];
}

/** Lue npm auditin JSON. Via-listan merkkijonot viittaavat toiseen pakettiin, joten ne ohitetaan. */
export function parseAudit(json: string): Finding[] {
  let data: { vulnerabilities?: Record<string, AuditEntry> };
  try {
    data = JSON.parse(json) as typeof data;
  } catch {
    throw new Error(`npm audit ei palauttanut JSONia: ${json.slice(0, 200)}`);
  }
  if (typeof data.vulnerabilities !== "object" || data.vulnerabilities === null) {
    throw new Error("npm auditin JSONista puuttuu 'vulnerabilities'");
  }
  const findings = new Map<string, Finding>();
  for (const [packageName, entry] of Object.entries(data.vulnerabilities)) {
    for (const via of entry.via ?? []) {
      if (typeof via === "string") {
        continue;
      }
      const url = via.url ?? "";
      const id = /GHSA-[a-z0-9-]+/i.exec(url)?.[0] ?? url;
      const name = via.name ?? packageName;
      findings.set(`${name} ${id}`, {
        name,
        id,
        title: via.title ?? "",
        severity: via.severity ?? "",
        url,
        range: via.range ?? "",
        nodes: entry.nodes ?? [],
      });
    }
  }
  return [...findings.values()].sort((a, b) => `${a.name} ${a.id}`.localeCompare(`${b.name} ${b.id}`));
}

function asDate(value: unknown, id: string): string {
  const text = value instanceof Date ? isoDate(value) : (scalarText(value) ?? "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text) || Number.isNaN(Date.parse(text))) {
    throw new Error(`Poikkeuksen '${id}' kentän 'expires' pitää olla päivämäärä (YYYY-MM-DD)`);
  }
  return text;
}

/** Lue hyväksytyt haavoittuvuuspoikkeukset. Puuttuva tiedosto = ei poikkeuksia. */
export function loadExceptions(path: string): VulnerabilityException[] {
  if (!existsSync(path)) {
    return [];
  }
  let data: { vulnerability_exceptions?: unknown } | null;
  try {
    data = parse(readFileSync(path, "utf8")) as typeof data;
  } catch (error) {
    throw new Error(`Poikkeustiedoston YAML on virheellinen: ${(error as Error).message}`);
  }
  const entries = data?.vulnerability_exceptions ?? [];
  if (!Array.isArray(entries)) {
    throw new Error("Poikkeustiedoston 'vulnerability_exceptions' pitää olla lista");
  }
  return entries.map((entry: unknown) => {
    const item = entry as Record<string, unknown> | null;
    const id = typeof item === "object" && item !== null ? scalarText(item["id"]) : null;
    if (item === null || id === null) {
      throw new Error(`Poikkeukselta puuttuu 'id' tekstinä: ${JSON.stringify(entry)}`);
    }
    for (const field of ["ticket", "expires"]) {
      if (!item[field]) {
        throw new Error(`Poikkeukselta '${id}' puuttuu '${field}'`);
      }
    }
    return { id, ticket: scalarText(item["ticket"]) ?? "", expires: asDate(item["expires"], id) };
  });
}

export function runScan(exceptionsPath: string, today: Date, audit: Audit): VulnReport {
  const report: VulnReport = {
    check: "Tunnetut haavoittuvuudet",
    timestampUtc: new Date().toISOString(),
    policyFile: exceptionsPath,
    vulnerabilities: [],
    acceptedVulnerabilities: [],
    expiredExceptions: [],
    error: null,
    result: REJECTED,
    exitCode: 1,
    remediation: "",
  };
  let findings: Finding[];
  let exceptions: VulnerabilityException[];
  try {
    exceptions = loadExceptions(exceptionsPath);
    findings = parseAudit(audit());
  } catch (error) {
    return Object.assign(report, {
      error: (error as Error).message,
      remediation: "Korjaa virhe ja aja tarkastus uudelleen.",
    });
  }

  const todayText = isoDate(today);
  for (const finding of findings) {
    const exception = exceptions.find((e) => e.id.toLowerCase() === finding.id.toLowerCase());
    if (exception === undefined) {
      report.vulnerabilities.push(finding);
      continue;
    }
    const use = { name: finding.name, id: finding.id, ticket: exception.ticket, expires: exception.expires };
    if (exception.expires >= todayText) {
      report.acceptedVulnerabilities.push(use);
    } else {
      report.expiredExceptions.push(use);
    }
  }

  if (report.vulnerabilities.length > 0 || report.expiredExceptions.length > 0) {
    return Object.assign(report, {
      result: REJECTED,
      exitCode: 1,
      remediation:
        "Päivitä haavoittuva paketti korjattuun versioon tai kirjaa määräaikainen poikkeus " +
        "(policy/vulnerability-exceptions.yml).",
    });
  }
  return Object.assign(report, { result: APPROVED, exitCode: 0, remediation: "Ei korjaustarvetta." });
}

function describe(finding: Finding): string {
  return `${finding.name} ${finding.id} (${finding.severity}, versiot ${finding.range}): ${finding.title}`;
}

function exceptionLine(use: ExceptionUse): string {
  return `${use.name} ${use.id} (${use.ticket}, ${use.expires})`;
}

export function formatTextReport(report: VulnReport): string {
  const lines = [`TARKASTUS: ${report.check}`, `AIKA_UTC: ${report.timestampUtc}`, `TULOS: ${report.result}`];
  if (report.error) {
    lines.push(`VIRHE: ${report.error}`);
  }
  lines.push(...report.vulnerabilities.map((v) => `HAAVOITTUVUUS: ${describe(v)}`));
  if (!report.error && report.vulnerabilities.length === 0) {
    lines.push("HAAVOITTUVUUDET: ei ole");
  }
  lines.push(...report.acceptedVulnerabilities.map((v) => `HYVAKSYTTY_POIKKEUKSELLA: ${exceptionLine(v)}`));
  lines.push(...report.expiredExceptions.map((v) => `VANHENTUNUT_POIKKEUS: ${exceptionLine(v)}`));
  lines.push(`KORJAUSOHJE: ${report.remediation}`);
  return `${lines.join("\n")}\n`;
}

export function formatAzureDevopsCommands(report: VulnReport): string[] {
  if (report.result === APPROVED) {
    return [];
  }
  const messages: string[] = [];
  if (report.error) {
    messages.push(report.error);
  }
  messages.push(...report.vulnerabilities.map((v) => `Tunnettu haavoittuvuus: ${describe(v)} ${v.url}`));
  messages.push(...report.expiredExceptions.map((v) => `Poikkeus vanhentunut: ${exceptionLine(v)}`));
  messages.push(`Korjausohje: ${report.remediation}`);
  return failureCommands(messages, "Tarkastus löysi tunnettuja haavoittuvuuksia");
}

/**
 * Aja komento ja palauta sen tuloste myös silloin, kun exit-koodi ei ole 0.
 * `npm audit` palauttaa exit-koodin 1, kun haavoittuvuuksia löytyy, mutta JSON luetaan silti.
 * Isossa projektissa JSON voi olla megatavuja, joten puskuri on suuri.
 */
export function runJsonCommand(command: string, args: string[]): string {
  try {
    return execFileSync(command, args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 256 * 1024 * 1024,
    });
  } catch (error) {
    const output = (error as { stdout?: string }).stdout;
    if (output) {
      return output;
    }
    throw new Error(`${command} epäonnistui: ${(error as Error).message}`);
  }
}

export const npmAudit: Audit = () => runJsonCommand("npm", ["audit", "--json"]);

export function main(argv: string[]): number {
  const args = parseArgs(argv);
  const report = runScan(args.options["exceptions"] ?? DEFAULT_EXCEPTIONS_FILE, new Date(), npmAudit);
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
  process.exitCode = main(process.argv.slice(2));
}
