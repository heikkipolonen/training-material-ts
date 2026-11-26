/**
 * Kuukausittainen riskiraportti kuukausikatselmointia varten.
 *
 * Kokoaa yhteen hyväksyttyjen kirjastojen, lukitustiedoston, haavoittuvuuksien ja
 * salaisuuksien tarkastukset, poikkeusten voimassaolon, hyväksyntöjen iän sekä
 * muutokset edelliseen kuukauteen (git-historiasta). Raportti ei hylkää mitään:
 * se on päätöksenteon pohja. Exit-koodi 1 vain, jos jokin tarkastus ei onnistunut
 * (esim. verkkovirhe), jolloin raportti on puutteellinen.
 *
 * Raportit: artifacts/risk-report-YYYY-MM.md ja .json.
 * Valitsin --baseline <commit> vaihtaa vertailukohdan (oletus: viimeisin commit
 * ennen edellisen kuukauden ensimmäistä päivää).
 */

import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import { runCheck, type ApprovedReport } from "./check-approved-libraries.ts";
import { npmRegenerate, registryDist, runLockCheck, type LockReport } from "./check-lock-file.ts";
import { scanTracked, type SecretsReport } from "./check-secrets.ts";
import { loadExceptions, npmAudit, runScan, type Finding, type VulnReport } from "./check-vulnerabilities.ts";
import { SUPPRESSION_PATTERNS, baselineCommit, countSuppressions, diffPackages, lockPackagesAt, type PackageDiff } from "./lib/history.ts";
import { isoDate, parseArgs, scalarText } from "./lib/report.ts";
import { installSecretScanner } from "./lib/secret-scanner.ts";

const POLICY_FILE = "policy/approved-libraries.yml";
const EXCEPTIONS_FILE = "policy/vulnerability-exceptions.yml";
const MARKERS = Object.entries(SUPPRESSION_PATTERNS).map(([name, pattern]) => ({ name, pattern }));
const SOON_DAYS = 30;
const REVIEW_AFTER_DAYS = 365;
const DAY = 24 * 60 * 60 * 1000;

export interface RegistryEntry {
  name: string;
  versions: string[];
  approvedOn: string | null;
}

export interface RiskInputs {
  runDate: Date;
  approved: ApprovedReport;
  lock: LockReport;
  vulns: VulnReport;
  secrets: SecretsReport;
  registry: RegistryEntry[];
  libraryExceptions: { name: string; ticket: string; expires: string }[];
  vulnerabilityExceptions: { id: string; ticket: string; expires: string }[];
  baseline: { rev: string; date: string } | null;
  packagesBefore: Set<string> | null;
  packagesNow: Set<string>;
  suppressionsBefore: Record<string, number> | null;
  suppressionsNow: Record<string, number>;
}

type ExceptionState = "vanhentunut" | "päättyy pian" | "voimassa";

/** Avoin haavoittuvuus: joko ilman poikkeusta tai poikkeus on vanhentunut. */
export interface VulnerabilityRow {
  name: string;
  id: string;
  severity: string;
  range: string;
  title: string;
  note: string;
}

const isIsoDate = (text: string): boolean => /^\d{4}-\d{2}-\d{2}$/.test(text) && !Number.isNaN(Date.parse(`${text}T00:00:00Z`));

export interface RiskReport {
  month: string;
  runDate: string;
  baseline: { rev: string; date: string } | null;
  summary: { area: string; count: number | null; status: string }[];
  vulnerabilities: VulnerabilityRow[];
  exceptions: { kind: "kirjasto" | "haavoittuvuus"; subject: string; ticket: string; expires: string; state: ExceptionState }[];
  approvals: { name: string; versions: string[]; approvedOn: string | null; ageDays: number | null; needsReview: boolean }[];
  changes: PackageDiff | null;
  suppressions: { marker: string; now: number; before: number | null }[];
  checks: { name: string; result: string; error: string | null }[];
  errors: string[];
}

function exceptionState(expires: string, today: string, soon: string): ExceptionState {
  // Lukukelvoton päivämäärä ei ole voimassa oleva poikkeus.
  if (!isIsoDate(expires) || expires < today) {
    return "vanhentunut";
  }
  return expires <= soon ? "päättyy pian" : "voimassa";
}

export function buildRiskReport(inputs: RiskInputs): RiskReport {
  const today = isoDate(inputs.runDate);
  const soon = isoDate(new Date(inputs.runDate.getTime() + SOON_DAYS * DAY));
  const exceptions: RiskReport["exceptions"] = [
    ...inputs.libraryExceptions.map((e) => ({ kind: "kirjasto" as const, subject: e.name, ticket: e.ticket, expires: e.expires, state: exceptionState(e.expires, today, soon) })),
    ...inputs.vulnerabilityExceptions.map((e) => ({ kind: "haavoittuvuus" as const, subject: e.id, ticket: e.ticket, expires: e.expires, state: exceptionState(e.expires, today, soon) })),
  ];
  const approvals = inputs.registry.map((entry) => {
    const ageDays =
      entry.approvedOn === null || !isIsoDate(entry.approvedOn)
        ? null
        : Math.floor((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${entry.approvedOn}T00:00:00Z`)) / DAY);
    return { ...entry, ageDays, needsReview: ageDays === null || ageDays > REVIEW_AFTER_DAYS };
  });
  const checks = [
    { name: "Hyväksytyt kirjastot", report: inputs.approved },
    { name: "Lukitustiedosto", report: inputs.lock },
    { name: "Tunnetut haavoittuvuudet", report: inputs.vulns },
    { name: "Salaisuudet", report: inputs.secrets },
  ].map(({ name, report }) => ({ name, result: report.result, error: report.error }));
  const changes = inputs.packagesBefore === null ? null : diffPackages(inputs.packagesBefore, inputs.packagesNow);
  const suppressions = Object.entries(inputs.suppressionsNow).map(([marker, now]) => ({
    marker,
    now,
    before: inputs.suppressionsBefore === null ? null : (inputs.suppressionsBefore[marker] ?? 0),
  }));

  const vulnerabilities: VulnerabilityRow[] = [
    ...inputs.vulns.vulnerabilities.map((v: Finding) => ({ name: v.name, id: v.id, severity: v.severity, range: v.range, title: v.title, note: "" })),
    ...inputs.vulns.expiredExceptions.map((e) => ({
      name: e.name, id: e.id, severity: "–", range: "–", title: "", note: `poikkeus vanhentunut ${e.expires} (${e.ticket})`,
    })),
  ];
  const count = (n: number, bad = n > 0) => ({ count: n, status: bad ? "vaatii päätöksen" : "kunnossa" });
  const expired = exceptions.filter((e) => e.state === "vanhentunut").length;
  const expiring = exceptions.filter((e) => e.state === "päättyy pian").length;
  const reviews = approvals.filter((a) => a.needsReview).length;
  const failed = checks.filter((c) => c.result !== "HYVAKSYTTY").length;
  const totalNow = suppressions.reduce((s, x) => s + x.now, 0);
  const totalBefore = suppressions.every((x) => x.before !== null) ? suppressions.reduce((s, x) => s + (x.before ?? 0), 0) : null;
  const summary: RiskReport["summary"] = [
    { area: "Tunnetut haavoittuvuudet", ...count(vulnerabilities.length) },
    { area: "Vanhentuneet poikkeukset", ...count(expired) },
    { area: "Poikkeukset, jotka päättyvät 30 päivän sisällä", ...count(expiring) },
    { area: "Hyväksynnät, jotka pitää arvioida uudelleen", ...count(reviews) },
    changes === null
      ? { area: "Uudet paketit edelliseen kuukauteen", count: null, status: "ei vertailukohtaa" }
      : { area: "Uudet paketit edelliseen kuukauteen", count: changes.added.length, status: changes.added.length > 0 ? "tarkista" : "kunnossa" },
    {
      area: "Ohitusmerkinnät",
      count: totalNow,
      status: totalBefore === null ? "ei vertailukohtaa" : totalNow > totalBefore ? `lisääntynyt (+${totalNow - totalBefore})` : "ei lisääntynyt",
    },
    { area: "Hylätyt tai epäonnistuneet tarkastukset", ...count(failed) },
  ];

  return {
    month: today.slice(0, 7),
    runDate: today,
    baseline: inputs.baseline,
    summary,
    vulnerabilities,
    exceptions,
    approvals,
    changes,
    suppressions,
    checks,
    errors: checks.filter((c) => c.error !== null).map((c) => `${c.name}: ${c.error}`),
  };
}

function cell(text: string): string {
  return text.replaceAll("|", "\\|").replaceAll("\n", " ");
}

function table(header: string[], rows: string[][]): string {
  if (rows.length === 0) {
    return "Ei rivejä.\n";
  }
  const line = (cells: string[]) => `| ${cells.map(cell).join(" | ")} |`;
  return [line(header), `| ${header.map(() => "---").join(" | ")} |`, ...rows.map(line)].join("\n") + "\n";
}

export function formatMarkdown(report: RiskReport): string {
  const parts: string[] = [];
  parts.push(`# Tietoturvariskien kuukausiraportti ${report.month}\n`);
  parts.push(
    `Ajettu ${report.runDate}. Vertailukohta: ${
      report.baseline === null ? "ei vertailukohtaa (repositoriossa ei ole commitia ennen edellisen kuukauden alkua)" : `commit ${report.baseline.rev.slice(0, 7)} (${report.baseline.date})`
    }.\n`,
  );
  if (report.errors.length > 0) {
    parts.push(`**Raportti on puutteellinen:** ${report.errors.join("; ")}\n`);
  }

  parts.push("## Yhteenveto\n");
  parts.push(table(["Alue", "Määrä", "Tila"], report.summary.map((r) => [r.area, r.count === null ? "–" : String(r.count), r.status])));

  parts.push("## Tunnetut haavoittuvuudet\n");
  parts.push(
    table(
      ["Paketti", "Tunniste", "Vakavuus", "Haavoittuvat versiot", "Kuvaus", "Huom"],
      report.vulnerabilities.map((v) => [v.name, v.id, v.severity, v.range, v.title, v.note]),
    ),
  );

  parts.push("## Poikkeukset\n");
  parts.push(
    table(
      ["Tyyppi", "Kohde", "Tiketti", "Päättyy", "Tila"],
      report.exceptions.map((e) => [e.kind, e.subject, e.ticket, e.expires, e.state]),
    ),
  );

  parts.push("## Hyväksytyt kirjastot\n");
  parts.push(`Hyväksyntä, joka on yli ${REVIEW_AFTER_DAYS} päivää vanha tai jonka päivä puuttuu, kannattaa arvioida uudelleen.\n`);
  parts.push(
    table(
      ["Kirjasto", "Versiot", "Hyväksytty", "Ikä (pv)", "Arvioi uudelleen"],
      report.approvals.map((a) => [a.name, a.versions.join(", "), a.approvedOn ?? "ei tiedossa", a.ageDays === null ? "–" : String(a.ageDays), a.needsReview ? "kyllä" : "ei"]),
    ),
  );

  parts.push("## Muutokset edelliseen kuukauteen\n");
  if (report.changes === null) {
    parts.push("Ei vertailukohtaa: repositoriossa ei ole commitia ennen edellisen kuukauden alkua. Vertailukohdan voi antaa valitsimella `--baseline <commit>`.\n");
  } else {
    parts.push(`Uudet paketit (${report.changes.added.length}): ${report.changes.added.join(", ") || "ei ole"}\n`);
    parts.push(`Poistuneet paketit (${report.changes.removed.length}): ${report.changes.removed.join(", ") || "ei ole"}\n`);
    parts.push(
      table(
        ["Paketti", "Ennen", "Nyt"],
        report.changes.changed.map((c) => [c.name, c.from.join(", "), c.to.join(", ")]),
      ),
    );
  }

  parts.push("## Ohitusmerkinnät\n");
  parts.push(
    table(
      ["Merkintä", "Nyt", "Vertailukohdassa"],
      report.suppressions.map((s) => [s.marker, String(s.now), s.before === null ? "ei vertailukohtaa" : String(s.before)]),
    ),
  );

  parts.push("## Tarkastusten tila\n");
  parts.push(
    table(
      ["Tarkastus", "Tulos", "Virhe"],
      report.checks.map((c) => [c.name, c.error === null ? c.result : "VIRHE", c.error ?? ""]),
    ),
  );

  parts.push("## Päätökset\n");
  parts.push("Täytetään kuukausikatselmoinnissa.\n");
  parts.push("| Riski | Päätös (hyväksy / korjaa) | Omistaja | Määräpäivä |\n| --- | --- | --- | --- |\n|  |  |  |  |\n");
  return parts.join("\n");
}

/** Lue rekisterin hyväksynnät (myös hyväksymispäivä) ja kirjastopoikkeukset. */
export function loadRegistry(path: string): { registry: RegistryEntry[]; exceptions: RiskInputs["libraryExceptions"] } {
  const data = parse(readFileSync(path, "utf8")) as { approved?: unknown[]; exceptions?: unknown[] } | null;
  const text = (value: unknown): string | null => (value instanceof Date ? isoDate(value) : scalarText(value));
  const registry = (data?.approved ?? []).map((entry) => {
    const item = entry as Record<string, unknown>;
    return {
      name: text(item["name"]) ?? "?",
      versions: Array.isArray(item["versions"]) ? item["versions"].map((v) => text(v) ?? "?") : [],
      approvedOn: text(item["approved_on"]),
    };
  });
  const exceptions = (data?.exceptions ?? []).map((entry) => {
    const item = entry as Record<string, unknown>;
    return { name: text(item["name"]) ?? "?", ticket: text(item["ticket"]) ?? "?", expires: text(item["expires"]) ?? "?" };
  });
  return { registry, exceptions };
}

export async function main(argv: string[]): Promise<number> {
  const args = parseArgs(argv);
  const cwd = process.cwd();
  const runDate = new Date();
  const historyErrors: string[] = [];

  let baseline: RiskInputs["baseline"] = null;
  try {
    const rev = args.options["baseline"] ?? baselineCommit(cwd, runDate);
    if (rev !== null) {
      const date = execFileSync("git", ["show", "-s", "--format=%cs", rev], { cwd, encoding: "utf8" }).trim();
      baseline = { rev: execFileSync("git", ["rev-parse", rev], { cwd, encoding: "utf8" }).trim(), date };
    }
  } catch (error) {
    historyErrors.push(`Git-historia: ${(error as Error).message}`);
  }

  const { registry, exceptions } = loadRegistry(POLICY_FILE);
  const inputs: RiskInputs = {
    runDate,
    approved: runCheck(["package.json"], POLICY_FILE, runDate),
    lock: await runLockCheck(cwd, npmRegenerate, registryDist),
    vulns: runScan(EXCEPTIONS_FILE, runDate, npmAudit),
    secrets: scanTracked(await installSecretScanner(), cwd),
    registry,
    libraryExceptions: exceptions,
    vulnerabilityExceptions: loadExceptions(EXCEPTIONS_FILE),
    baseline,
    packagesBefore: baseline === null ? null : lockPackagesAt(cwd, baseline.rev),
    packagesNow: lockPackagesAt(cwd, null),
    suppressionsBefore: baseline === null ? null : countSuppressions(cwd, baseline.rev, MARKERS),
    suppressionsNow: countSuppressions(cwd, null, MARKERS),
  };
  const report = buildRiskReport(inputs);
  report.errors.push(...historyErrors);
  const markdown = formatMarkdown(report);

  mkdirSync(args.outputDir, { recursive: true });
  writeFileSync(join(args.outputDir, `risk-report-${report.month}.md`), markdown, "utf8");
  writeFileSync(join(args.outputDir, `risk-report-${report.month}.json`), `${JSON.stringify(report, null, 2)}\n`, "utf8");
  process.stdout.write(markdown);
  return report.errors.length > 0 ? 1 : 0;
}

if (import.meta.main) {
  process.exitCode = await main(process.argv.slice(2));
}
