# DevSecOps Workshop Examples: TypeScript

> **ℹ️ Workshop template**
>
> This public repository contains examples for DevSecOps workshops aimed at trainers and Esri developers. It is the TypeScript counterpart of the Python workshop repository.
>
> **Policy → validation rule → pipeline → PR control → audit evidence**
>
> This code is intended for training, prototyping, and discussion. It is not a production-ready solution or an official Esri or Esri Finland security standard.

---

# ArcGIS TypeScript: hyväksyttyjen kirjastojen koulutustemplate

Tämä repository näyttää Python-koulutuksen oppitunnit 1–5 TypeScript- ja npm-projektissa. Kaikki tarkastukset ovat valmiiksi päällä `main`-haarassa, joten repositorion voi kopioida oman projektin pohjaksi.

**Opas:** [docs/opas.md](docs/opas.md). Jokainen luku vastaa yhtä Python-oppituntia ja kertoo, miten TypeScript-versio eroaa siitä.

**Linjaus:** [docs/linjaus.md](docs/linjaus.md).

## Käyttöönotto

Vaatii Node.js 26:n (`.nvmrc`).

```sh
nvm install
nvm use
npm ci
npm run setup-hooks
npm run install-secret-scanner
```

`npm ci` asentaa paketit lukitustiedostosta ja tarkistaa niiden hashit. `.npmrc` estää pakettien asennusskriptit. `npm run setup-hooks` ottaa käyttöön git-hookit kansiosta `.githooks/`.

`npm run install-secret-scanner` lataa salaisuustarkastimen (Betterleaks) GitHubista kansioon `.tools/` ja tarkistaa sen tarkistussumman. Tarkastukset tekevät tämän itse ensimmäisellä kerralla, mutta erillinen asennus näyttää heti, toimiiko lataus. Jos github.com on estetty, katso [opas, luku 5](docs/opas.md#betterleaksin-asennus).

Esimerkkiskripti lukee tunnistetiedot ympäristömuuttujista:

```sh
export ARCGIS_URL="https://organisaatio.maps.arcgis.com"
export ARCGIS_API_KEY="<avain>"
npm start
```

## Tarkastukset

| Komento | Tarkastus |
| --- | --- |
| `npm run check:approved` | Suorat riippuvuudet ovat hyväksyttyjä ja lukittu tarkkaan versioon |
| `npm run check:lock` | Lukitustiedosto vastaa `package.json`ia ja npm-rekisteriä |
| `npm run check:vulns` | Lukitustiedostossa ei ole tunnettuja haavoittuvuuksia |
| `npm run check:secrets` | Versionhallinnassa ei ole salaisuuksia |
| `npm run lint` | Oman koodin tarkastus (SAST) |
| `npm run typecheck` | TypeScript-tyypit |
| `npm run sbom` | SBOM (CycloneDX) tiedostoon `artifacts/sbom.json` |
| `npm run install-secret-scanner` | Asenna salaisuustarkastin (Betterleaks) kansioon `.tools/` |
| `npm test` | Tarkastussääntöjen testit |
| `npm run risk-report` | Kuukausittainen riskiraportti (`artifacts/risk-report-VVVV-KK.md`) |
| `npm run release-evidence -- --tag vX.Y.Z` | Julkaisun näyttöpaketti (`artifacts/julkaisu/`, ks. [opas, luku 7](docs/opas.md#7-julkaisu)) |

## Repositorion rakenne

| Tiedosto | Tarkoitus |
| --- | --- |
| `policy/approved-libraries.yml` | Hyväksytyt kirjastot, versiot ja määräaikaiset poikkeukset |
| `policy/vulnerability-exceptions.yml` | Määräaikaisesti hyväksytyt tunnetut haavoittuvuudet |
| `package.json`, `package-lock.json` | Suorat riippuvuudet ja koko riippuvuuspuu hasheineen |
| `.npmrc` | Vain npm-rekisteri, tarkat versiot, ei asennusskriptejä |
| `.nvmrc` | Node.js-versio |
| `scripts/check-approved-libraries.ts` | Sääntö: jokainen riippuvuus on lukittu hyväksyttyyn versioon |
| `scripts/check-lock-file.ts` | Sääntö: lukitustiedosto on aito |
| `scripts/check-vulnerabilities.ts` | Sääntö: ei tunnettuja haavoittuvuuksia (`npm audit`) |
| `scripts/check-secrets.ts` | Sääntö: ei salaisuuksia (Betterleaks) |
| `.secrets-scanner.toml` | Salaisuustarkastuksen asetukset ja ArcGIS-avaimen sääntö |
| `tools/secret-scanner.json` | Betterleaksin lukittu versio ja tarkistussummat |
| `eslint.config.js` | Oman koodin tarkastus (SAST) |
| `.githooks/` | Git-hookit: tarkastukset commitissa, testit ja haavoittuvuudet pushissa |
| `src/` | Esimerkki-ArcGIS-skripti |
| `tests/` | Tarkastussääntöjen testit (`node --test`) |
| `azure-pipelines.yml` | Pipeline: tarkastukset → SBOM → testit → haavoittuvuudet → auditointievidenssi. Ajetaan myös yöllä. |
| `azure-pipelines-monthly.yml` | Kuukausittainen riskiraportti (oma ajastettu pipeline) |
| `scripts/risk-report.ts` | Riskiraportin kokoaminen tarkastuksista ja git-historiasta |
| `azure-pipelines-release.yml` | Julkaisupipeline: versiotagi → tarkastukset ja näyttöpaketti → hyväksyntä → Azure Artifacts |
| `scripts/release-evidence.ts` | Julkaisun tarkistus ja näyttöpaketin kokoaminen |

## Oman projektin pohjaksi

1. Kopioi repository (tai sen tiedostot) uuteen projektiin.
2. Vaihda `package.json`in nimi ja riippuvuudet, ja päivitä hyväksynnät tiedostoon `policy/approved-libraries.yml`.
3. Aja `npm install` ja tarkastukset.
4. Luo Azure DevOpsissa pipeline tiedostosta `azure-pipelines.yml` ja aseta PR-kontrolli (ks. [opas](docs/opas.md#azure-devops)).
