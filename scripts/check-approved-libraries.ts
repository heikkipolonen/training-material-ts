/**
 * Tarkasta suorat riippuvuudet hyväksyttyjen kirjastojen rekisteriä vasten.
 *
 * Oletuksena tarkastetaan package.jsonin dependencies, devDependencies,
 * optionalDependencies, peerDependencies ja overrides. Jokaisen riippuvuuden pitää olla lukittu tarkkaan
 * versioon (X.Y.Z, ei ^ tai ~), ja version pitää olla hyväksytty rekisterissä
 * policy/approved-libraries.yml. Tarkastus tuottaa kaksi raporttia samasta datasta:
 *
 * - artifacts/approved-libraries-report.txt  (ihmisen luettava)
 * - artifacts/approved-libraries-report.json (koneluettava auditointievidenssi)
 *
 * Exit-koodi 0 = hyväksytty, 1 = hylätty.
 */

import { existsSync, readFileSync } from "node:fs";
import { basename } from "node:path";
import { parse } from "yaml";
import { failureCommands } from "./lib/azure-devops.ts";
import { APPROVED, REJECTED, isoDate, parseArgs, scalarText, writeReports, type Result } from "./lib/report.ts";

const DEFAULT_PACKAGE_FILES = ["package.json"];
const DEFAULT_POLICY_FILE = "policy/approved-libraries.yml";
const REPORT_BASENAME = "approved-libraries-report";
const CHECK_NAME = "ArcGIS TypeScript -projektin hyväksytyt kirjastot";
// peerDependencies: npm 7+ asentaa juuriprojektin peer-riippuvuudet, joten ne ovat riippuvuuksia muiden tavoin.
const DEPENDENCY_FIELDS = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"] as const;

/** Tarkka semver-versio: X.Y.Z ja valinnainen esijulkaisuosa. Ei ^, ~, *, URL:ia tai aliasta. */
// eslint-disable-next-line security/detect-unsafe-regex -- Ei sisäkkäisiä toistoja, joten aika on lineaarinen.
const EXACT_VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

export interface Requirement {
  name: string;
  /** null = versiota ei ole lukittu tarkkaan versioon */
  version: string | null;
}

interface PolicyException {
  name: string;
  ticket: string;
  expires: string;
  versions: Set<string>;
}

interface Policy {
  approved: Map<string, Set<string>>;
  exceptions: Map<string, PolicyException>;
}

interface ExceptionSummary {
  name: string;
  ticket: string;
  expires: string;
}

export interface ApprovedReport {
  check: string;
  timestampUtc: string;
  packageFiles: string[];
  policyFile: string;
  dependencies: Record<string, string[]>;
  unknownLibraries: string[];
  unpinnedLibraries: string[];
  unapprovedVersions: { name: string; version: string; approvedVersions: string[] }[];
  exceptionsUsed: ExceptionSummary[];
  expiredExceptions: ExceptionSummary[];
  error: string | null;
  result: Result;
  exitCode: number;
  remediation: string;
}

function normalizeName(name: string): string {
  return name.trim().toLowerCase();
}

/** Lue package.jsonin suorat riippuvuudet. */
export function readDirectDependencies(path: string): Requirement[] {
  let data: unknown;
  try {
    data = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new Error(`JSON on virheellinen: ${(error as Error).message}`);
  }
  const requirements: Requirement[] = [];
  for (const field of DEPENDENCY_FIELDS) {
    const deps = (data as Record<string, unknown>)[field];
    if (deps === undefined) {
      continue;
    }
    if (typeof deps !== "object" || deps === null) {
      throw new Error(`Kenttä '${field}' ei ole objekti`);
    }
    for (const [name, spec] of Object.entries(deps)) {
      const version = typeof spec === "string" && EXACT_VERSION.test(spec.trim()) ? spec.trim() : null;
      requirements.push({ name: normalizeName(name), version });
    }
  }
  // overrides vaihtaa transitiivisen riippuvuuden version (tai jopa paketin npm:-aliaksella).
  // Jokainen override on siis riippuvuus: tarkka versio ja hyväksytty kuten muutkin.
  // Sisäkkäiset overridet ja muut kuin tarkat versiot hylätään (version null).
  const overrides = (data as Record<string, unknown>)["overrides"];
  if (overrides !== undefined) {
    if (typeof overrides !== "object" || overrides === null) {
      throw new Error("Kenttä 'overrides' ei ole objekti");
    }
    for (const [name, spec] of Object.entries(overrides)) {
      const version = typeof spec === "string" && EXACT_VERSION.test(spec.trim()) ? spec.trim() : null;
      requirements.push({ name: normalizeName(name), version });
    }
  }
  return requirements;
}


function parseVersions(entry: Record<string, unknown>, name: string): Set<string> {
  const versions = entry["versions"];
  if (!Array.isArray(versions) || versions.length === 0) {
    throw new Error(`Kirjastolta '${name}' puuttuu lista 'versions'`);
  }
  return new Set(
    versions.map((v) => {
      const text = scalarText(v);
      if (text === null) {
        throw new Error(`Kirjaston '${name}' versio ei ole tekstiä: ${JSON.stringify(v)}`);
      }
      return text;
    }),
  );
}

function parseDate(value: unknown, field: string, name: string): string {
  const text = value instanceof Date ? isoDate(value) : (scalarText(value) ?? "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text) || Number.isNaN(Date.parse(text))) {
    throw new Error(`Poikkeuksen '${name}' kentän '${field}' pitää olla päivämäärä (YYYY-MM-DD)`);
  }
  return text;
}

/** Lue ja validoi hyväksyttyjen kirjastojen rekisteri YAML-tiedostosta. */
export function loadPolicy(path: string): Policy {
  let data: unknown;
  try {
    data = parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new Error(`Rekisterin YAML on virheellinen: ${(error as Error).message}`);
  }
  const root = data as Record<string, unknown> | null;
  if (typeof root !== "object" || root === null || !Array.isArray(root["approved"])) {
    throw new Error("Rekisteristä puuttuu lista 'approved'");
  }

  const approved = new Map<string, Set<string>>();
  for (const entry of root["approved"] as unknown[]) {
    const item = entry as Record<string, unknown> | null;
    const rawName = typeof item === "object" && item !== null ? scalarText(item["name"]) : null;
    if (item === null || rawName === null) {
      throw new Error(`Hyväksytyltä kirjastolta puuttuu 'name' tekstinä: ${JSON.stringify(entry)}`);
    }
    const name = normalizeName(rawName);
    approved.set(name, parseVersions(item, name));
  }

  const exceptions = new Map<string, PolicyException>();
  const rawExceptions = root["exceptions"] ?? [];
  if (!Array.isArray(rawExceptions)) {
    throw new Error("Rekisterin 'exceptions' pitää olla lista");
  }
  for (const entry of rawExceptions as unknown[]) {
    const item = entry as Record<string, unknown> | null;
    const rawName = typeof item === "object" && item !== null ? scalarText(item["name"]) : null;
    if (item === null || rawName === null) {
      throw new Error(`Poikkeukselta puuttuu 'name' tekstinä: ${JSON.stringify(entry)}`);
    }
    const name = normalizeName(rawName);
    for (const field of ["ticket", "expires"]) {
      if (!item[field]) {
        throw new Error(`Poikkeukselta '${name}' puuttuu '${field}'`);
      }
    }
    exceptions.set(name, {
      name,
      ticket: scalarText(item["ticket"]) ?? "",
      expires: parseDate(item["expires"], "expires", name),
      versions: parseVersions(item, name),
    });
  }
  return { approved, exceptions };
}

function summary(exception: PolicyException): ExceptionSummary {
  return { name: exception.name, ticket: exception.ticket, expires: exception.expires };
}

/** Suorita tarkastus kaikille package.json-tiedostoille ja palauta raporttidata. */
export function runCheck(packagePaths: string[], policyPath: string, today: Date): ApprovedReport {
  const report: ApprovedReport = {
    check: CHECK_NAME,
    timestampUtc: new Date().toISOString(),
    packageFiles: packagePaths,
    policyFile: policyPath,
    dependencies: {},
    unknownLibraries: [],
    unpinnedLibraries: [],
    unapprovedVersions: [],
    exceptionsUsed: [],
    expiredExceptions: [],
    error: null,
    result: REJECTED,
    exitCode: 1,
    remediation: "",
  };
  const rejectWithError = (message: string, remediation: string): ApprovedReport =>
    Object.assign(report, { result: REJECTED, exitCode: 1, error: message, remediation });

  for (const path of packagePaths) {
    if (!existsSync(path)) {
      return rejectWithError(`${path} puuttuu`, `Lisää ${basename(path)} ja suorita tarkastus uudelleen.`);
    }
  }
  if (!existsSync(policyPath)) {
    return rejectWithError(
      `${policyPath} puuttuu`,
      "Palauta hyväksyttyjen kirjastojen rekisteri ja suorita tarkastus uudelleen.",
    );
  }

  let policy: Policy;
  try {
    policy = loadPolicy(policyPath);
  } catch (error) {
    return rejectWithError((error as Error).message, "Korjaa rekisteritiedoston virhe.");
  }

  const all = new Map<string, Requirement>();
  for (const path of packagePaths) {
    let dependencies: Requirement[];
    try {
      dependencies = readDirectDependencies(path);
    } catch (error) {
      return rejectWithError(`${path}: ${(error as Error).message}`, "Korjaa package.json.");
    }
    report.dependencies[path] = dependencies.map((d) => `${d.name}@${d.version ?? "?"}`);
    for (const dependency of dependencies) {
      all.set(`${dependency.name}@${dependency.version ?? ""}`, dependency);
    }
  }

  const sorted = [...all.values()].sort((a, b) =>
    a.name === b.name ? (a.version ?? "").localeCompare(b.version ?? "") : a.name.localeCompare(b.name),
  );
  for (const requirement of sorted) {
    evaluate(requirement, policy, isoDate(today), report);
  }

  const remediation: string[] = [];
  if (report.unknownLibraries.length > 0 || report.expiredExceptions.length > 0) {
    remediation.push(
      "Poista riippuvuus tai dokumentoi ja hyväksytä poikkeus (policy/approved-libraries.yml) ennen mergeä.",
    );
  }
  if (report.unpinnedLibraries.length > 0) {
    remediation.push("Lukitse versio tarkkaan versioon (X.Y.Z) npm-rekisteristä, ilman ^ tai ~.");
  }
  if (report.unapprovedVersions.length > 0) {
    remediation.push(
      "Käytä hyväksyttyä versiota tai hyväksytä uusi versio (policy/approved-libraries.yml) ennen mergeä.",
    );
  }
  if (remediation.length > 0) {
    return Object.assign(report, { result: REJECTED, exitCode: 1, remediation: remediation.join(" ") });
  }
  return Object.assign(report, { result: APPROVED, exitCode: 0, remediation: "Ei korjaustarvetta." });
}

/** Luokittele yksi riippuvuus raportin listoihin. */
function evaluate(requirement: Requirement, policy: Policy, today: string, report: ApprovedReport): void {
  const { name, version } = requirement;
  const approvedVersions = policy.approved.get(name);
  const exception = policy.exceptions.get(name);

  if (approvedVersions === undefined && exception === undefined) {
    if (!report.unknownLibraries.includes(name)) {
      report.unknownLibraries.push(name);
    }
    return;
  }
  if (version === null) {
    report.unpinnedLibraries.push(name);
    return;
  }

  let allowed: Set<string>;
  if (approvedVersions !== undefined) {
    if (approvedVersions.has(version)) {
      return;
    }
    allowed = approvedVersions;
  } else if (exception !== undefined && !exception.versions.has(version)) {
    allowed = exception.versions;
  } else if (exception !== undefined && exception.expires >= today) {
    report.exceptionsUsed.push(summary(exception));
    return;
  } else {
    report.expiredExceptions.push(summary(exception as PolicyException));
    return;
  }
  report.unapprovedVersions.push({ name, version, approvedVersions: [...allowed].sort() });
}

function names(items: (string | { name: string })[]): string {
  return items.map((item) => (typeof item === "string" ? item : item.name)).join(", ") || "ei ole";
}

/** Muodosta ihmisen luettava raportti samasta datasta kuin JSON-raportti. */
export function formatTextReport(report: ApprovedReport): string {
  const lines = [`TARKASTUS: ${report.check}`, `AIKA_UTC: ${report.timestampUtc}`];
  const files = Object.entries(report.dependencies);
  if (files.length === 0) {
    lines.push("SUORAT_RIIPPUVUUDET: ei voitu tarkastaa");
  }
  for (const [path, deps] of files) {
    lines.push(`SUORAT_RIIPPUVUUDET (${basename(path)}): ${deps.join(", ") || "ei ole"}`);
  }
  lines.push(`TULOS: ${report.result}`);
  if (report.error) {
    lines.push(`VIRHE: ${report.error}`);
  } else {
    lines.push(
      `TUNTEMATTOMAT_KIRJASTOT: ${names(report.unknownLibraries)}`,
      `LUKITSEMATTOMAT_VERSIOT: ${names(report.unpinnedLibraries)}`,
      `HYVAKSYMATTOMAT_VERSIOT: ${report.unapprovedVersions.map((u) => `${u.name}@${u.version}`).join(", ") || "ei ole"}`,
      `KAYTETYT_POIKKEUKSET: ${names(report.exceptionsUsed)}`,
      `VANHENTUNEET_POIKKEUKSET: ${names(report.expiredExceptions)}`,
    );
  }
  lines.push(`KORJAUSOHJE: ${report.remediation}`);
  return `${lines.join("\n")}\n`;
}

function filesContaining(report: ApprovedReport, name: string): string {
  return Object.entries(report.dependencies)
    .filter(([, deps]) => deps.some((dep) => dep.slice(0, dep.lastIndexOf("@")) === name))
    .map(([path]) => basename(path))
    .join(", ");
}

/** Muodosta Azure DevOpsin logging-komennot hylätylle tarkastukselle. */
export function formatAzureDevopsCommands(report: ApprovedReport): string[] {
  if (report.result === APPROVED) {
    return [];
  }
  const messages: string[] = [];
  if (report.error) {
    messages.push(report.error);
  }
  for (const name of report.unknownLibraries) {
    messages.push(`Hyväksymätön kirjasto: ${name} (${filesContaining(report, name)})`);
  }
  for (const e of report.expiredExceptions) {
    messages.push(`Poikkeus vanhentunut ${e.expires}: ${e.name} (${filesContaining(report, e.name)}, ${e.ticket})`);
  }
  for (const name of report.unpinnedLibraries) {
    messages.push(
      `Versiota ei ole lukittu: ${name} (${filesContaining(report, name)}). Käytä tarkkaa versiota X.Y.Z`,
    );
  }
  for (const u of report.unapprovedVersions) {
    messages.push(
      `Versiota ei ole hyväksytty: ${u.name}@${u.version} (${filesContaining(report, u.name)}). ` +
        `Hyväksytyt versiot: ${u.approvedVersions.join(", ")}`,
    );
  }
  messages.push(`Korjausohje: ${report.remediation}`);
  return failureCommands(messages, "Tarkastus hylkäsi riippuvuudet");
}

export function main(argv: string[]): number {
  const args = parseArgs(argv);
  const packageFiles = args.positional.length > 0 ? args.positional : DEFAULT_PACKAGE_FILES;
  const report = runCheck(packageFiles, args.options["policy"] ?? DEFAULT_POLICY_FILE, new Date());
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
