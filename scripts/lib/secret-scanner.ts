/**
 * Salaisuustarkastimen (Betterleaks) asennus ladattuna ohjelmana.
 *
 * Betterleaks on Go-ohjelma, ei npm-paketti, joten se ei kulje package-lock.jsonin
 * kautta. Versio ja jokaisen käyttöjärjestelmän tiedoston SHA-256-tarkistussumma on
 * lukittu tiedostoon tools/secret-scanner.json. Ladattu tiedosto hylätään, jos
 * tarkistussumma ei täsmää: sama periaate kuin lukitustiedoston hasheissa.
 */

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export interface InstallOptions {
  manifestPath?: string;
  toolsDir?: string;
  /** esim. "darwin-arm64", "linux-x64", "win32-x64" */
  platform?: string;
  download?: (url: string) => Promise<Buffer>;
}

interface Manifest {
  tool: string;
  version: string;
  assets: Record<string, { url: string; sha256: string }>;
}

const defaultDownload = async (url: string): Promise<Buffer> => {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Lataus epäonnistui (${response.status}): ${url}`);
  }
  return Buffer.from(await response.arrayBuffer());
};

/** Asenna salaisuustarkastin kansioon .tools/ ja palauta ohjelman polku. */
export async function installSecretScanner(options: InstallOptions = {}): Promise<string> {
  const manifestPath = options.manifestPath ?? "tools/secret-scanner.json";
  const toolsDir = options.toolsDir ?? ".tools";
  const platform = options.platform ?? `${process.platform}-${process.arch}`;
  const download = options.download ?? defaultDownload;

  const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as Manifest;
  const asset = manifest.assets[platform];
  if (asset === undefined) {
    throw new Error(
      `${manifest.tool} ${manifest.version}: alustalle ${platform} ei ole lukittua tiedostoa (${manifestPath}). ` +
        `Tuetut: ${Object.keys(manifest.assets).join(", ")}`,
    );
  }

  const installDir = join(toolsDir, `${manifest.tool}-${manifest.version}`);
  const binary = join(installDir, platform.startsWith("win32") ? `${manifest.tool}.exe` : manifest.tool);
  const marker = join(installDir, ".sha256");
  if (existsSync(binary) && existsSync(marker) && readFileSync(marker, "utf8") === asset.sha256) {
    return binary;
  }

  const data = await download(asset.url);
  const actual = createHash("sha256").update(data).digest("hex");
  if (actual !== asset.sha256) {
    throw new Error(
      `${manifest.tool} ${manifest.version}: tarkistussumma ei täsmää. ` +
        `Odotettu ${asset.sha256}, saatiin ${actual}. Tiedostoa ei asennettu.`,
    );
  }

  // Pura väliaikaiseen kansioon ja siirrä valmis kansio paikalleen vasta lopuksi.
  mkdirSync(toolsDir, { recursive: true });
  const staging = mkdtempSync(join(toolsDir, ".asennus-"));
  try {
    const archive = join(staging, asset.url.endsWith(".zip") ? "arkisto.zip" : "arkisto.tar.gz");
    writeFileSync(archive, data);
    // tar purkaa sekä .tar.gz- että (Windows 10:n tar.exe) .zip-tiedostot.
    execFileSync("tar", ["-xf", archive, "-C", staging]);
    rmSync(archive);
    writeFileSync(join(staging, ".sha256"), asset.sha256);
    rmSync(installDir, { recursive: true, force: true });
    renameSync(staging, installDir);
  } catch (error) {
    rmSync(staging, { recursive: true, force: true });
    throw error;
  }
  return binary;
}
