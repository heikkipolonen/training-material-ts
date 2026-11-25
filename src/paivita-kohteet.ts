/**
 * Esimerkki: ArcGIS-skripti, joka listaa käyttäjän sisältökohteet.
 *
 * Tunnistetiedot luetaan ympäristömuuttujista, ei koskaan koodista:
 *
 *     ARCGIS_URL       esim. https://organisaatio.maps.arcgis.com
 *     ARCGIS_API_KEY   API-avain (AAPT...)
 *
 * PowerShell:
 *
 *     $env:ARCGIS_URL = "https://organisaatio.maps.arcgis.com"
 *     $env:ARCGIS_API_KEY = "<avain>"
 *     npm start
 *
 * Avainta ei tallenneta mihinkään tiedostoon, joka voi päätyä versionhallintaan.
 */

import { searchItems } from "@esri/arcgis-rest-portal";
import { ApiKeyManager } from "@esri/arcgis-rest-request";

function requireEnv(name: string): string {
  // eslint-disable-next-line security/detect-object-injection -- name on aina koodissa kiinteä merkkijono.
  const value = process.env[name];
  if (!value) {
    throw new Error(`Ympäristömuuttuja ${name} puuttuu`);
  }
  return value;
}

async function main(): Promise<void> {
  const portal = `${requireEnv("ARCGIS_URL").replace(/\/$/, "")}/sharing/rest`;
  const authentication = ApiKeyManager.fromKey(requireEnv("ARCGIS_API_KEY"));
  const result = await searchItems({ q: "owner:me", num: 10, portal, authentication });
  for (const item of result.results) {
    console.log(`${item.type}: ${item.title}`);
  }
}

await main();
