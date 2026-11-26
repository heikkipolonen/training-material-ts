/**
 * Asenna lukittu salaisuustarkastin (Betterleaks) kansioon .tools/ ja tulosta sen polku.
 *
 *   npm run install-secret-scanner
 *       Lataa tools/secret-scanner.json-tiedoston osoitteesta (GitHub) ja tarkistaa tarkistussumman.
 *
 *   npm run install-secret-scanner -- --archive <tiedosto>
 *       Käyttää itse ladattua tiedostoa, esim. kun github.com on estetty. Tarkistussumma
 *       tarkistetaan silti: väärä tai muokattu tiedosto hylätään.
 *
 * Tarkastukset asentavat ohjelman tarvittaessa itse, joten tätä ei ole pakko ajaa.
 * Valmiiksi asennettu ohjelma säästää ensimmäisen ajon latauksen.
 */
import { readFile } from "node:fs/promises";
import { installSecretScanner } from "./lib/secret-scanner.ts";
import { parseArgs } from "./lib/report.ts";

const args = parseArgs(process.argv.slice(2));
const archive = args.options["archive"];
try {
  const binary = await installSecretScanner({
    toolsDir: args.options["tools-dir"] ?? ".tools",
    ...(archive === undefined ? {} : { download: () => readFile(archive) }),
  });
  console.log(binary);
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = 1;
}
