/** Tarkastusskriptien yhteiset apufunktiot: raporttien kirjoitus ja argumentit. */

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const APPROVED = "HYVAKSYTTY";
export const REJECTED = "HYLATTY";
export type Result = typeof APPROVED | typeof REJECTED;

/** Kirjoita sama raportti ihmisen luettavana (.txt) ja koneluettavana (.json). */
export function writeReports(outputDir: string, basename: string, text: string, data: object): void {
  mkdirSync(outputDir, { recursive: true });
  writeFileSync(join(outputDir, `${basename}.txt`), text, "utf8");
  writeFileSync(join(outputDir, `${basename}.json`), `${JSON.stringify(data, null, 2)}\n`, "utf8");
}

export interface CommonArgs {
  azureDevops: boolean;
  outputDir: string;
  /** Muut `--nimi arvo` -parit. */
  options: Record<string, string>;
  /** Argumentit ilman `--`-alkua (esim. tiedostopolut). */
  positional: string[];
}

/** Valitsimet, joilla ei ole arvoa. */
const BOOLEAN_FLAGS = new Set(["--staged"]);

/** Lue yhteiset argumentit: `--azure-devops`, `--output-dir <kansio>` ja muut `--nimi arvo` -parit. */
export function parseArgs(argv: string[]): CommonArgs {
  const args: CommonArgs = { azureDevops: false, outputDir: "artifacts", options: {}, positional: [] };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? "";
    if (arg === "--azure-devops") {
      args.azureDevops = true;
    } else if (BOOLEAN_FLAGS.has(arg)) {
      args.options[arg.slice(2)] = "true";
    } else if (arg.startsWith("--")) {
      const value = argv[++i];
      if (value === undefined) {
        throw new Error(`Argumentilta ${arg} puuttuu arvo`);
      }
      if (arg === "--output-dir") {
        args.outputDir = value;
      } else {
        args.options[arg.slice(2)] = value;
      }
    } else {
      args.positional.push(arg);
    }
  }
  return args;
}

/** Päivämäärä muodossa YYYY-MM-DD (UTC). */
export function isoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/** YAML-kentän arvo tekstinä. Hyväksyy vain merkkijonon tai numeron, ei listaa tai objektia. */
export function scalarText(value: unknown): string | null {
  if (typeof value === "string") {
    return value.trim() || null;
  }
  if (typeof value === "number") {
    return String(value);
  }
  return null;
}
