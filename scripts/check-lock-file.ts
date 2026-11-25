/**
 * Tarkasta, että package-lock.json on sama, jonka npm itse tuottaisi.
 *
 * Kolme tarkastusta:
 *
 * 1. Ajan tasalla: lukitustiedosto luodaan uudelleen väliaikaisessa kansiossa
 *    (`npm install --package-lock-only`) ja verrataan versionhallinnassa olevaan.
 *    Käsin lisätty, poistettu tai muutettu paketti näkyy erona.
 * 2. Rekisteri: jokainen paketti ladataan osoitteesta https://registry.npmjs.org/.
 * 3. Integrity: jokaisen paketin hash ja latausosoite verrataan npm-rekisterin ilmoittamaan.
 *    npm säilyttää lukitustiedoston hashin uudelleenluonnissa, joten muokattu
 *    hash ei näy kohdassa 1. Siksi se tarkastetaan rekisteriä vasten erikseen.
 *
 * Raportit: artifacts/lock-file-report.txt ja .json. Exit-koodi 0 = hyväksytty, 1 = hylätty.
 */

import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { failureCommands } from "./lib/azure-devops.ts";
import { APPROVED, REJECTED, parseArgs, writeReports, type Result } from "./lib/report.ts";

const REGISTRY = "https://registry.npmjs.org/";
const REPORT_BASENAME = "lock-file-report";
const LOCK_FILE = "package-lock.json";
const COPIED_FILES = ["package.json", LOCK_FILE, ".npmrc"];
const CONCURRENCY = 8;

export interface LockEntry {
  name?: string;
  version?: string;
  resolved?: string;
  integrity?: string;
  link?: boolean;
  [field: string]: unknown;
}

export interface PackageLock {
  lockfileVersion?: number;
  packages: Record<string, LockEntry>;
}

export interface Issue {
  key: string;
  detail: string;
}

export interface LockDiff {
  added: string[];
  removed: string[];
  changed: string[];
}

/** npm-rekisterin tiedot paketin versiosta: hash ja latausosoite. */
export interface RegistryDist {
  integrity: string;
  tarball: string;
}

export type FetchDist = (name: string, version: string) => Promise<RegistryDist>;
export type Regenerate = (dir: string) => void;

export interface LockReport {
  check: string;
  timestampUtc: string;
  lockFile: string;
  checkedPackages: number;
  addedPackages: string[];
  removedPackages: string[];
  changedPackages: string[];
  foreignRegistry: Issue[];
  integrityMismatch: Issue[];
  error: string | null;
  result: Result;
  exitCode: number;
  remediation: string;
}

/** Asennettavat paketit: ei juuriprojektia eikä paikallisia linkkejä. */
function installedEntries(lock: PackageLock): [string, LockEntry][] {
  return Object.entries(lock.packages ?? {}).filter(([key, entry]) => key !== "" && !entry.link);
}

/** Paketin nimi avaimesta: osa viimeisen "node_modules/"-kohdan jälkeen. */
function packageName(key: string): string {
  const marker = "node_modules/";
  return key.slice(key.lastIndexOf(marker) + marker.length);
}

export function checkResolvedHosts(lock: PackageLock): Issue[] {
  return installedEntries(lock)
    .filter(([, entry]) => entry.resolved !== undefined && !entry.resolved.startsWith(REGISTRY))
    .map(([key, entry]) => ({ key, detail: entry.resolved ?? "" }));
}

export async function checkIntegrity(lock: PackageLock, fetchDist: FetchDist): Promise<Issue[]> {
  const entries = installedEntries(lock);
  const issues: Issue[] = [];
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < entries.length) {
      const item = entries[next++];
      if (item === undefined) {
        break;
      }
      const [key, entry] = item;
      // npm-alias (esim. "string-width-cjs": "npm:string-width@4.2.3"): oikea nimi on kentässä name.
      const name = entry.name ?? packageName(key);
      const id = `${name}@${entry.version ?? "?"}`;
      if (!entry.integrity || !entry.version) {
        issues.push({ key, detail: `${id} (integrity puuttuu)` });
        continue;
      }
      // Hash ja latausosoite verrataan rekisteriin. Osoitteen vertailu estää sen, että
      // name-kenttä osoittaisi toiseen pakettiin kuin se, joka oikeasti ladataan.
      const expected = await fetchDist(name, entry.version);
      if (expected.integrity !== entry.integrity || expected.tarball !== entry.resolved) {
        issues.push({ key, detail: id });
      }
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  return issues.sort((a, b) => a.key.localeCompare(b.key));
}

function readLock(path: string): PackageLock {
  const lock = JSON.parse(readFileSync(path, "utf8")) as PackageLock;
  if (typeof lock.packages !== "object" || lock.packages === null) {
    throw new Error(`${path}: kenttä 'packages' puuttuu (lockfileVersion 2 tai 3 vaaditaan)`);
  }
  return lock;
}

function sameEntry(a: LockEntry, b: LockEntry): boolean {
  return a.version === b.version && a.resolved === b.resolved && a.integrity === b.integrity;
}

/** Luo lukitustiedosto uudelleen kopiossa ja vertaa versionhallinnassa olevaan. */
export function checkInSync(repoDir: string, regenerate: Regenerate): LockDiff {
  const committed = readLock(join(repoDir, LOCK_FILE)).packages;
  const tempDir = mkdtempSync(join(tmpdir(), "lukitus-"));
  try {
    for (const file of COPIED_FILES) {
      if (existsSync(join(repoDir, file))) {
        copyFileSync(join(repoDir, file), join(tempDir, file));
      }
    }
    regenerate(tempDir);
    const regenerated = readLock(join(tempDir, LOCK_FILE)).packages;
    return {
      added: Object.keys(committed).filter((key) => !(key in regenerated)).sort(),
      removed: Object.keys(regenerated).filter((key) => !(key in committed)).sort(),
      changed: Object.keys(committed)
        .filter((key) => {
          const before = committed[key];
          const after = regenerated[key];
          return before !== undefined && after !== undefined && !sameEntry(before, after);
        })
        .sort(),
    };
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

/** npm luo lukitustiedoston uudelleen ilman asennusta ja ilman asennusskriptejä. */
export const npmRegenerate: Regenerate = (dir) => {
  execFileSync("npm", ["install", "--package-lock-only", "--ignore-scripts", "--no-audit", "--no-fund"], {
    cwd: dir,
    stdio: "pipe",
  });
};

/** Hae paketin hash ja latausosoite npm-rekisteristä. */
export const registryDist: FetchDist = async (name, version) => {
  const response = await fetch(`${REGISTRY}${name}/${version}`);
  if (!response.ok) {
    throw new Error(`npm-rekisteri vastasi ${response.status} paketille ${name}@${version}`);
  }
  const data = (await response.json()) as { dist?: { integrity?: string; tarball?: string } };
  return { integrity: data.dist?.integrity ?? "", tarball: data.dist?.tarball ?? "" };
};

export async function runLockCheck(
  repoDir: string,
  regenerate: Regenerate,
  fetchDist: FetchDist,
): Promise<LockReport> {
  const report: LockReport = {
    check: "npm-lukitustiedosto",
    timestampUtc: new Date().toISOString(),
    lockFile: LOCK_FILE,
    checkedPackages: 0,
    addedPackages: [],
    removedPackages: [],
    changedPackages: [],
    foreignRegistry: [],
    integrityMismatch: [],
    error: null,
    result: REJECTED,
    exitCode: 1,
    remediation: "",
  };
  try {
    const lock = readLock(join(repoDir, LOCK_FILE));
    report.checkedPackages = installedEntries(lock).length;
    const diff = checkInSync(repoDir, regenerate);
    report.addedPackages = diff.added;
    report.removedPackages = diff.removed;
    report.changedPackages = diff.changed;
    report.foreignRegistry = checkResolvedHosts(lock);
    report.integrityMismatch = await checkIntegrity(lock, fetchDist);
  } catch (error) {
    return Object.assign(report, {
      error: (error as Error).message,
      remediation: "Korjaa virhe ja aja tarkastus uudelleen.",
    });
  }

  const remediation: string[] = [];
  if (report.addedPackages.length + report.removedPackages.length + report.changedPackages.length > 0) {
    remediation.push(
      "Lukitustiedosto ei vastaa package.jsonia. Älä muokkaa package-lock.jsonia käsin: " +
        "palauta se (git checkout package-lock.json) ja päivitä riippuvuudet npm installilla.",
    );
  }
  if (report.foreignRegistry.length > 0) {
    remediation.push("Asenna paketit vain npm-rekisteristä (registry.npmjs.org).");
  }
  if (report.integrityMismatch.length > 0) {
    remediation.push("Paketin hash ei vastaa npm-rekisteriä. Älä hyväksy muutosta: selvitä, kuka hashia muutti ja miksi.");
  }
  if (remediation.length > 0) {
    return Object.assign(report, { result: REJECTED, exitCode: 1, remediation: remediation.join(" ") });
  }
  return Object.assign(report, { result: APPROVED, exitCode: 0, remediation: "Ei korjaustarvetta." });
}

function list(items: string[]): string {
  return items.join(", ") || "ei ole";
}

export function formatTextReport(report: LockReport): string {
  const lines = [
    `TARKASTUS: ${report.check}`,
    `AIKA_UTC: ${report.timestampUtc}`,
    `LUKITUSTIEDOSTO: ${report.lockFile}`,
    `TARKASTETUT_PAKETIT: ${report.checkedPackages}`,
    `TULOS: ${report.result}`,
  ];
  if (report.error) {
    lines.push(`VIRHE: ${report.error}`);
  } else {
    lines.push(
      `LISATYT_PAKETIT: ${list(report.addedPackages)}`,
      `POISTETUT_PAKETIT: ${list(report.removedPackages)}`,
      `MUUTTUNEET_PAKETIT: ${list(report.changedPackages)}`,
      `VIERAS_REKISTERI: ${list(report.foreignRegistry.map((i) => `${i.key} (${i.detail})`))}`,
      `VAARA_INTEGRITY: ${list(report.integrityMismatch.map((i) => i.detail))}`,
    );
  }
  lines.push(`KORJAUSOHJE: ${report.remediation}`);
  return `${lines.join("\n")}\n`;
}

export function formatAzureDevopsCommands(report: LockReport): string[] {
  if (report.result === APPROVED) {
    return [];
  }
  const messages: string[] = [];
  if (report.error) {
    messages.push(report.error);
  }
  messages.push(...report.addedPackages.map((key) => `Lukitustiedostoon lisätty paketti, jota npm ei tuottaisi: ${key}`));
  messages.push(...report.removedPackages.map((key) => `Lukitustiedostosta puuttuu paketti: ${key}`));
  messages.push(...report.changedPackages.map((key) => `Lukitustiedoston paketti muuttunut: ${key}`));
  messages.push(...report.foreignRegistry.map((i) => `Paketti muualta kuin npm-rekisteristä: ${i.key} (${i.detail})`));
  messages.push(...report.integrityMismatch.map((i) => `Hash ei vastaa npm-rekisteriä: ${i.detail}`));
  messages.push(`Korjausohje: ${report.remediation}`);
  return failureCommands(messages, "Lukitustiedoston tarkastus hylkäsi muutoksen");
}

export async function main(argv: string[]): Promise<number> {
  const args = parseArgs(argv);
  const report = await runLockCheck(process.cwd(), npmRegenerate, registryDist);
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
