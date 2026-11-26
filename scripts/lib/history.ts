/**
 * Git-historia kuukausiraporttia varten: vertailukohta edelliseen kuukauteen ilman,
 * että mitään tarvitsee tallentaa ajojen välillä.
 */

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

function git(repoDir: string, args: string[]): string {
  return execFileSync("git", args, { cwd: repoDir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 256 * 1024 * 1024 });
}

/** Edellisen kuukauden ensimmäinen päivä klo 00:00 UTC. */
export function baselineDate(runDate: Date): Date {
  return new Date(Date.UTC(runDate.getUTCFullYear(), runDate.getUTCMonth() - 1, 1));
}

/**
 * Viimeisin commit ennen vertailupäivää, tai null jos sellaista ei ole. Git-virhe heittää poikkeuksen.
 * --first-parent: vain päähaaran historia, ei yhdistettyjen haarojen committeja, jotka eivät
 * vielä olleet päähaarassa vertailupäivänä.
 * Matalassa kloonissa (shallow clone) vanhaa historiaa ei ole, joten se on virhe eikä "ei vertailukohtaa".
 */
export function baselineCommit(repoDir: string, runDate: Date): string | null {
  if (git(repoDir, ["rev-parse", "--is-shallow-repository"]).trim() === "true") {
    throw new Error("matala klooni (shallow clone): vertailu edelliseen kuukauteen tarvitsee koko historian. Aseta pipelineen checkout fetchDepth: 0.");
  }
  const rev = git(repoDir, ["rev-list", "-1", "--first-parent", `--before=${baselineDate(runDate).toISOString()}`, "HEAD"]).trim();
  return rev === "" ? null : rev;
}

interface LockEntry {
  name?: string;
  version?: string;
  link?: boolean;
}

/** Lukitustiedoston paketit muodossa nimi@versio. rev null = työkopio. Puuttuva tiedosto = tyhjä joukko, muu virhe heittää. */
export function lockPackagesAt(repoDir: string, rev: string | null): Set<string> {
  let text: string;
  if (rev === null) {
    const path = join(repoDir, "package-lock.json");
    if (!existsSync(path)) {
      return new Set();
    }
    text = readFileSync(path, "utf8");
  } else {
    const commit = git(repoDir, ["rev-parse", "--verify", `${rev}^{commit}`]).trim(); // tuntematon commit heittää
    try {
      git(repoDir, ["cat-file", "-e", `${commit}:package-lock.json`]);
    } catch {
      return new Set(); // tiedostoa ei ollut vielä tässä commitissa
    }
    text = git(repoDir, ["show", `${commit}:package-lock.json`]);
  }
  const packages = (JSON.parse(text) as { packages?: Record<string, LockEntry> }).packages ?? {};
  const result = new Set<string>();
  for (const [key, entry] of Object.entries(packages)) {
    if (key === "" || entry.link || !entry.version) {
      continue;
    }
    const name = entry.name ?? key.slice(key.lastIndexOf("node_modules/") + "node_modules/".length);
    result.add(`${name}@${entry.version}`);
  }
  return result;
}

export interface PackageDiff {
  added: string[];
  removed: string[];
  changed: { name: string; from: string[]; to: string[] }[];
}

function byName(packages: Set<string>): Map<string, string[]> {
  const map = new Map<string, string[]>();
  for (const item of packages) {
    // Scoped-nimessä on @ alussa, joten versio erotetaan viimeisestä @-merkistä.
    const at = item.lastIndexOf("@");
    const name = item.slice(0, at);
    map.set(name, [...(map.get(name) ?? []), item.slice(at + 1)].sort());
  }
  return map;
}

/** Vertaa kahta pakettijoukkoa. Sama nimi eri versioilla on muutos, ei lisäys ja poisto. */
export function diffPackages(before: Set<string>, after: Set<string>): PackageDiff {
  const old = byName(before);
  const now = byName(after);
  const changed = [...now.keys()]
    .filter((name) => old.has(name) && JSON.stringify(old.get(name)) !== JSON.stringify(now.get(name)))
    .sort()
    .map((name) => ({ name, from: old.get(name) ?? [], to: now.get(name) ?? [] }));
  return {
    added: [...now.keys()].filter((name) => !old.has(name)).sort(),
    removed: [...old.keys()].filter((name) => !now.has(name)).sort(),
    changed,
  };
}

/**
 * Ohitusmerkintöjen tunnistus: vain kommentin alussa oleva merkintä (direktiivi) lasketaan.
 * Näin dokumentaatio, kommentit, jotka puhuvat merkinnästä, ja merkkijonot eivät kasvata lukua.
 * Säännölliset lausekkeet ovat git grepin ERE-muodossa.
 */
export const SUPPRESSION_PATTERNS = {
  "eslint-disable": "(//|/\\*)[[:space:]]*eslint-disable",
  "betterleaks:allow": "(#|//|/\\*|<!--)[[:space:]]*betterleaks:allow",
} as const;

export interface SuppressionMarker {
  name: string;
  pattern: string;
}

/** Ohitusmerkintöjen määrä versionhallinnan tiedostoissa (ei Markdown-tiedostoja). rev null = työkopio. */
export function countSuppressions(repoDir: string, rev: string | null, markers: SuppressionMarker[]): Record<string, number> {
  const result: Record<string, number> = {};
  for (const { name, pattern } of markers) {
    let output = "";
    try {
      output = git(repoDir, ["grep", "-c", "-E", "-e", pattern, ...(rev === null ? [] : [rev]), "--", ".", ":(exclude)*.md"]);
    } catch (error) {
      // git grep palauttaa exit-koodin 1, kun osumia ei ole. Muu virhe on oikea virhe.
      if ((error as { status?: number }).status !== 1) {
        throw error;
      }
    }
    result[name] = output
      .split("\n")
      .filter((line) => line !== "")
      .reduce((sum, line) => sum + Number(line.slice(line.lastIndexOf(":") + 1)), 0);
  }
  return result;
}
