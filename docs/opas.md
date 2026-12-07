# Opas: DevSecOps-tarkastukset TypeScript-projektissa

Tämä opas näyttää, miten Python-koulutuksen oppitunnit 1–5 toteutuvat TypeScript- ja npm-projektissa. Jokainen luku vastaa yhtä oppituntia: mitä tarkastus tekee tässä repositoriossa, miten sen ajaa ja miten se eroaa Python-versiosta.

Kaikki tarkastukset ovat valmiiksi päällä `main`-haarassa. Repositorion voi kopioida oman projektin pohjaksi (ks. [README](../README.md)).

| Luku | Python-oppitunti | Tässä repositoriossa |
| --- | --- | --- |
| [1](#1-hyväksytyt-kirjastot) | 1. Hyväksytyt kirjastot | `scripts/check-approved-libraries.ts` |
| [2](#2-git-hookit) | 2. Git-hookit | `.githooks/` |
| [3](#3-versioiden-lukitus) | 3. Versioiden lukitus | `package-lock.json`, `.npmrc`, `scripts/check-lock-file.ts` |
| [4](#4-tunnetut-haavoittuvuudet-ja-sbom) | 4. Haavoittuvuudet ja SBOM | `scripts/check-vulnerabilities.ts`, `npm run sbom` |
| [5](#5-oma-koodi-sast-ja-salaisuudet) | 5. SAST ja salaisuudet | `eslint.config.js`, `scripts/check-secrets.ts` |
| [6](#6-kuukausittainen-riskiraportti) | Kuukausikatselmointi | `scripts/risk-report.ts`, `azure-pipelines-monthly.yml` |
| [7](#7-julkaisu) | Julkaisuprosessi | `scripts/release-evidence.ts`, `azure-pipelines-release.yml` |

## Lähtötilanne

Tarvitset Node.js 26:n (versio on tiedostossa `.nvmrc`). nvm:llä:

```sh
nvm install
nvm use
npm ci
npm run setup-hooks
npm run install-secret-scanner
```

Tarkastukset ovat npm-skriptejä:

| Komento | Tarkastus |
| --- | --- |
| `npm run check:approved` | Suorat riippuvuudet ovat hyväksyttyjä |
| `npm run check:lock` | Lukitustiedosto on aito (vaatii verkkoyhteyden) |
| `npm run check:vulns` | Ei tunnettuja haavoittuvuuksia (vaatii verkkoyhteyden) |
| `npm run check:secrets` | Ei salaisuuksia |
| `npm run lint` | Oman koodin tarkastus (SAST) |
| `npm run sbom` | SBOM tiedostoon `artifacts/sbom.json` |
| `npm test` | Tarkastussääntöjen omat testit |
| `npm run risk-report` | Kuukausittainen riskiraportti (luku 6) |

Jokainen tarkastus kirjoittaa raportin kahdesti, ihmisen luettavana ja koneluettavana: `artifacts/<tarkastus>-report.txt` ja `.json`. Exit-koodi 0 tarkoittaa hyväksyttyä ja 1 hylättyä, kuten Python-versiossa.

Tarkastusskriptit ovat TypeScriptiä, ja Node ajaa ne suoraan ilman käännösvaihetta. TypeScript- tai C#-kehittäjä ei tarvitse Pythonia.

## 1. Hyväksytyt kirjastot

Rekisteri on samassa muodossa kuin Python-versiossa: `policy/approved-libraries.yml`, jossa on hyväksytyt kirjastot versioineen ja määräaikaiset poikkeukset. Tarkastus lukee `package.json`ista kentät `dependencies`, `devDependencies`, `optionalDependencies`, `peerDependencies` ja `overrides`.

```sh
npm run check:approved
```

Kun `package.json`iin lisätään hyväksymätön kirjasto (`left-pad`) ja hyväksytyn kirjaston versioksi annetaan versioalue (`^4.11.1`), tarkastus hylkää muutoksen:

```text
TARKASTUS: ArcGIS TypeScript -projektin hyväksytyt kirjastot
SUORAT_RIIPPUVUUDET (package.json): @esri/arcgis-rest-portal@4.11.1, @esri/arcgis-rest-request@?, left-pad@1.3.0, ...
TULOS: HYLATTY
TUNTEMATTOMAT_KIRJASTOT: left-pad
LUKITSEMATTOMAT_VERSIOT: @esri/arcgis-rest-request
HYVAKSYMATTOMAT_VERSIOT: ei ole
KAYTETYT_POIKKEUKSET: ei ole
VANHENTUNEET_POIKKEUKSET: ei ole
KORJAUSOHJE: Poista riippuvuus tai dokumentoi ja hyväksytä poikkeus (policy/approved-libraries.yml) ennen mergeä. Lukitse versio tarkkaan versioon (X.Y.Z) npm-rekisteristä, ilman ^ tai ~.
```

Pipelinessa (`--azure-devops`) samat syyt näkyvät PR:n tarkastusnäkymässä:

```text
##vso[task.logissue type=error]Hyväksymätön kirjasto: left-pad (package.json)
##vso[task.logissue type=error]Versiota ei ole lukittu: @esri/arcgis-rest-request (package.json). Käytä tarkkaa versiota X.Y.Z
```

**Ero Python-versioon**

- npm lisää oletuksena versioalueen (`"^4.11.1"`), joka sallii uudemmat versiot. `.npmrc`:n `save-exact=true` saa `npm install <paketti>` -komennon tallentamaan tarkan version, ja tarkastus hylkää versioalueet.
- npm sallii riippuvuuden myös git-osoitteesta, paikallisesta polusta (`file:`) tai toisella nimellä (`npm:`-alias). Tarkastus hylkää ne kaikki, kuten Python-versio hylkää URL-rivit.
- Scoped-paketit (`@esri/arcgis-rest-request`) kirjoitetaan rekisteriin koko nimellä.
- npm asentaa myös juuriprojektin `peerDependencies`-paketit, ja `overrides` voi vaihtaa minkä tahansa transitiivisen paketin version tai jopa toiseksi paketiksi (`"mitt": "npm:left-pad@1.3.0"`). Siksi tarkastus käsittelee molempia kuin tavallisia riippuvuuksia: override hyväksytään vain tarkalla, hyväksytyllä versiolla.
- Python-repositoriossa on yksi ArcGIS-kirjasto (`arcgis`). Tässä esimerkkiskripti tarvitsee kaksi ArcGIS REST JS -pakettia: `@esri/arcgis-rest-request` ja `@esri/arcgis-rest-portal`.

## 2. Git-hookit

Hookit ovat kansiossa `.githooks/`, ja ne otetaan käyttöön kerran:

```sh
npm run setup-hooks
```

| Hook | Tarkastukset |
| --- | --- |
| `pre-commit` | hyväksytyt kirjastot, lukitustiedosto (vain jos `package.json` tai `package-lock.json` muuttui), ESLint, salaisuudet commitoitavasta sisällöstä |
| `pre-push` | testit, tunnetut haavoittuvuudet |

Kun hyväksymätön kirjasto lisätään `package.json`iin ja tiedosto commitoidaan, commit pysähtyy:

```text
== Tarkasta hyväksytyt kirjastot
TULOS: HYLATTY
TUNTEMATTOMAT_KIRJASTOT: left-pad
KORJAUSOHJE: Poista riippuvuus tai dokumentoi ja hyväksytä poikkeus (policy/approved-libraries.yml) ennen mergeä.
```

Kuten Python-versiossa, hookit ovat kehittäjän apuväline, eivät tietoturvakontrolli: ne voi ohittaa (`git commit --no-verify`). Pipeline ajaa samat tarkastukset uudelleen.

**Ero Python-versioon**

- Python-versio käyttää pre-commit-työkalua, joka on Python-paketti. Tässä hookit ovat tavallisia shell-skriptejä, ja Git löytää ne asetuksella `core.hooksPath`. Erillistä työkalua (esim. Husky) ei tarvita, joten riippuvuuksia on yksi vähemmän.
- Hookeja ei voi ottaa käyttöön automaattisesti `npm ci`:n yhteydessä (`prepare`-skripti), koska `ignore-scripts=true` estää kaikki asennusskriptit (ks. luku 3). Siksi `npm run setup-hooks` ajetaan käsin.
- Jos Node on asennettu nvm:llä, Gitin pitää löytää `npm` hookin ympäristössä. Jos hook ilmoittaa `npm: command not found`, avaa uusi pääte tai lisää Noden polku `PATH`iin.

## 3. Versioiden lukitus

npm:ssä lukitus on valmiina: `package-lock.json` sisältää koko riippuvuuspuun tarkkoine versioineen, latausosoitteineen ja hasheineen (`integrity`). Python-versiossa sama piti rakentaa uv:llä.

| Python | npm |
| --- | --- |
| `requirements.txt` | `package.json` |
| `requirements.lock.txt` | `package-lock.json` |
| `--hash=sha256:...` | `"integrity": "sha512-..."` |
| `pip install --require-hashes -r requirements.lock.txt` | `npm ci` |
| `python scripts/lock_files.py check` | `npm run check:lock` |

Tässä repositoriossa `arcgis`-kirjaston sijaan kaksi ArcGIS-pakettia tuo mukanaan 14 pakettia, ja kehitystyökalujen kanssa lukitustiedostossa on 277 pakettia.

### Asennusskriptit: ignore-scripts

npm-paketti voi määritellä skriptin, joka ajetaan asennuksen aikana (`preinstall`, `install`, `postinstall`). Se on npm-hyökkäysten yleisin reitti: haitallinen koodi ajetaan jo `npm install`issa, ennen kuin paketin koodia on edes käytetty. Tämän repositorion `.npmrc` estää ne:

```ini
ignore-scripts=true
```

Pythonissa vastaava riski on paketin build-koodi, jonka Python-versio estää valitsimella `--only-binary :all:`.

### Lukitustiedoston tarkastus

```sh
npm run check:lock
```

```text
TARKASTUS: npm-lukitustiedosto
LUKITUSTIEDOSTO: package-lock.json
TARKASTETUT_PAKETIT: 277
TULOS: HYVAKSYTTY
LISATYT_PAKETIT: ei ole
POISTETUT_PAKETIT: ei ole
MUUTTUNEET_PAKETIT: ei ole
VIERAS_REKISTERI: ei ole
VAARA_INTEGRITY: ei ole
KORJAUSOHJE: Ei korjaustarvetta.
```

Tarkastuksessa on kolme osaa:

1. **Ajan tasalla:** lukitustiedosto luodaan uudelleen väliaikaisessa kansiossa (`npm install --package-lock-only`) ja sitä verrataan versionhallinnassa olevaan. Käsin lisätty, poistettu tai muutettu paketti näkyy erona (`LISATYT_PAKETIT`, `POISTETUT_PAKETIT`, `MUUTTUNEET_PAKETIT`).
2. **Rekisteri:** jokainen paketti ladataan osoitteesta `https://registry.npmjs.org/` (`VIERAS_REKISTERI`).
3. **Integrity:** jokaisen paketin hash ja latausosoite verrataan npm-rekisterin ilmoittamaan (`VAARA_INTEGRITY`).

Kohta 3 on tarpeen samasta syystä kuin Python-versiossa: lukitustiedoston uudelleenluonti säilyttää olemassa olevan hashin, joten muokattu hash ei näkyisi kohdassa 1. `npm ci` hylkäisi muokatun hashin asennuksessa joka tapauksessa, mutta tarkastuksen pitää huomata se jo PR:ssä.

### Harjoitus: muokattu hash

Muuta lukitustiedostossa yhden paketin `integrity`-arvoa (esim. `node_modules/yaml`) ja aja:

```sh
npm run check:lock
```

Tarkastus hylkää ja nimeää paketin kohdassa `VAARA_INTEGRITY`. Kokeile myös asennusta:

```sh
npm ci
```

npm kieltäytyy asentamasta pakettia (`EINTEGRITY`). Palauta lopuksi:

```sh
git checkout package-lock.json
npm ci
```

### Harjoitus: paketti suoraan lukitustiedostoon

Lisää lukitustiedoston `packages`-kohtaan käsin uusi merkintä (esim. kopioi olemassa olevan paketin merkintä ja vaihda avaimeksi `node_modules/left-pad`) ja aja `npm run check:lock`. Paketti näkyy kohdassa `LISATYT_PAKETIT`, koska npm ei tuottaisi sitä `package.json`ista. Palauta lopuksi `git checkout package-lock.json`.

Tämä on oppitunnin tärkein kohta: lukitustiedosto on hyökkäyspinta, jos sitä ei tarkasteta. Harva katselmoija lukee satojen rivien lukitustiedostomuutosta rivi riviltä.

**Ero Python-versioon**

- Lukitustiedosto on npm:n oma, joten erillistä työkalua (uv) ei tarvita.
- npm:n hash on SHA-512, ja paketilla on yksi hash. Pythonissa paketilla voi olla useita tiedostoja (wheel eri alustoille ja lähdekoodi), joten hasheja on useita.
- Uusi riski: asennusskriptit, ks. `ignore-scripts`.
- Lukitustiedostossa voi olla npm-aliaksia (esim. `string-width-cjs` on oikeasti `string-width`). Tarkastus käyttää paketin oikeaa nimeä.

## 4. Tunnetut haavoittuvuudet ja SBOM

```sh
npm run check:vulns
```

Tarkastus käyttää `npm audit`ia, joka tarkastaa lukitustiedoston kaikki paketit, myös transitiiviset ja kehitystyökalut. Poikkeukset luetaan tiedostosta `policy/vulnerability-exceptions.yml`.

Tämän repositorion rakennushetkellä (25.11.2026) kehitystyökaluista löytyi kaksi tunnettua haavoittuvuutta (glob ja minimatch). Korjaus olisi vaatinut uuden pääversion, joka oli julkaistu alle kolme viikkoa aiemmin (ks. oppitunnin 3 periaate odotusajasta), joten ne hyväksyttiin määräaikaisesti. 7.12.2026 työkalut päivitettiin: cyclonedx-npm 7 ei enää tarvitse koko pakettiketjua, jossa glob oli. Samalla ESLintin riippuvuuksista oli löytynyt uusia haavoittuvuuksia:

```text
TARKASTUS: Tunnetut haavoittuvuudet
TULOS: HYLATTY
HAAVOITTUVUUS: cross-spawn GHSA-ghv9-86vm-4v8m (critical, versiot >=7.0.0 <7.1.0): cross-spawn: Command injection on Windows when spawning batch files
HAAVOITTUVUUS: cross-spawn GHSA-m6qr-m48x-3xhh (high, versiot >=7.0.4 <7.1.0): cross-spawn: Argument injection on Windows via backslashes before a double quote
HAAVOITTUVUUS: cross-spawn GHSA-w3gc-668g-rf8f (high, versiot >=7.0.0 <7.1.1): cross-spawn: Command injection on Windows when the command is not a plain program name or path
HAAVOITTUVUUS: minimatch GHSA-3924-r96c-gp9w (low, versiot >=11.0.6 <=11.0.9): minimatch: Proto Key Bypasses Cache-Key Weighting in minimatch's Shared Matcher Cache
KORJAUSOHJE: Päivitä haavoittuva paketti korjattuun versioon tai kirjaa määräaikainen poikkeus (policy/vulnerability-exceptions.yml).
```

Korjatut versiot (cross-spawn 7.1.1 ja minimatch 11.0.10) oli julkaistu alle kolme viikkoa aiemmin. Paketit ovat vain ESLintin riippuvuuksia eivätkä päädy tuotteeseen, ja cross-spawnin aukot koskevat vain Windowsia. Siksi ne on hyväksytty määräaikaisesti siihen asti, kun korjatut versiot ovat kolme viikkoa vanhoja:

```yaml
vulnerability_exceptions:
  - id: GHSA-ghv9-86vm-4v8m
    ticket: SEC-103
    approved_by: training-security-team
    expires: 2026-12-21
    reason: cross-spawn on vain ESLintin riippuvuus eikä päädy tuotteeseen; koskee vain Windowsia
```

```text
TULOS: HYVAKSYTTY
HAAVOITTUVUUDET: ei ole
HYVAKSYTTY_POIKKEUKSELLA: cross-spawn GHSA-ghv9-86vm-4v8m (SEC-103, 2026-12-21)
HYVAKSYTTY_POIKKEUKSELLA: cross-spawn GHSA-m6qr-m48x-3xhh (SEC-103, 2026-12-21)
HYVAKSYTTY_POIKKEUKSELLA: cross-spawn GHSA-w3gc-668g-rf8f (SEC-103, 2026-12-21)
HYVAKSYTTY_POIKKEUKSELLA: minimatch GHSA-3924-r96c-gp9w (SEC-104, 2026-12-21)
```

Päivityksessä odotusaika koskee myös epäsuoria riippuvuuksia: `npm install --before=<päivä>` valitsee vain ennen annettua päivää julkaistuja versioita.

Poikkeus koskee vain yhtä haavoittuvuutta, ei koko pakettia. Kun päättymispäivä ohitetaan, tarkastus hylkää haavoittuvuuden uudelleen (`VANHENTUNUT_POIKKEUS`), ja yöajo muistuttaa asiasta.

Tarkastus ajetaan pre-push-hookina, jokaisessa PR:ssä ja joka yö (`azure-pipelines.yml`, `schedules`).

### SBOM

```sh
npm run sbom
```

SBOM luodaan työkalulla `@cyclonedx/cyclonedx-npm` muodossa CycloneDX 1.6 tiedostoon `artifacts/sbom.json`. Valitsin `--omit dev` jättää kehitystyökalut pois, koska ne eivät ole osa toimitettavaa tuotetta. Tämän repositorion SBOM:ssa on 14 komponenttia, sama määrä kuin lukitustiedoston tuotepaketteja.

Jokaisella komponentilla on `purl`-tunniste (esim. `pkg:npm/%40esri/arcgis-rest-request@4.11.1`), ja hash on kohdassa `externalReferences` → `hashes` (SHA-512), kuten Python-version SBOM:ssa.

**Ero Python-versioon**

- `npm audit` on npm:ssä valmiina. Pythonissa tarvittiin pip-audit ja oma skripti, koska pip-audit ohitti muiden käyttöjärjestelmien paketit. `npm audit` lukee riippuvuuspuun suoraan lukitustiedostosta.
- `npm audit` raportoi GitHub Advisory -tunnisteet (`GHSA-...`), ei CVE- tai PYSEC-tunnisteita. Poikkeus kirjataan GHSA-tunnisteella.
- `npm audit` ei kerro asennettua versiota, vaan haavoittuvat versiot (`versiot >=7.0.0 <11.0.1`).

## 5. Oma koodi: SAST ja salaisuudet

### SAST: ESLint

```sh
npm run lint
```

ESLint tarkastaa koodin TypeScript-säännöillä (`typescript-eslint`) ja tietoturvasäännöillä (`eslint-plugin-security`). Jokainen löydös hylkää (`--max-warnings 0`).

Kun esimerkkikoodiin lisätään riskialttiita kohtia, ESLint löytää osan:

```ts
exec(`ls ${hakemisto}`);                                  // löytyy
new RegExp(hakusana);                                     // löytyy
eval(lauseke);                                            // löytyy
process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";           // EI löydy
request(url, { params: { username: "admin", password: "<salasana>" } });  // EI löydy (salaisuustarkastus löytää oikean salasanan)
```

```text
   5:3   warning  Found child_process.exec() with non Literal first argument  security/detect-child-process
   9:10  warning  Found non-literal argument to RegExp Constructor            security/detect-non-literal-regexp
  13:10  warning  eval with argument of type Identifier                       security/detect-eval-with-expression
```

Varmenteen tarkistuksen ohittaminen jää huomaamatta, kuten Python-versiossa ArcGISin `verify_cert=False`.

#### Väärät hälytykset ja perusteltu poikkeus

`eslint-plugin-security` hälyttää paljon. Esimerkiksi `security/detect-non-literal-fs-filename` hälyttää jokaisesta tiedoston lukemisesta, jonka polku on muuttujassa. Tarkastusskriptit lukevat juuri sellaisia tiedostoja, joten kaksi sääntöä on kytketty pois kansioista `scripts/` ja `tests/` (`eslint.config.js`, perustelu kommentissa). Tuotteen koodissa (`src/`) kaikki säännöt ovat päällä.

Yksittäinen poikkeus merkitään riville, ja perustelu kirjoitetaan samaan kommenttiin:

```ts
// eslint-disable-next-line security/detect-object-injection -- name on aina koodissa kiinteä merkkijono.
const value = process.env[name];
```

`reportUnusedDisableDirectives` hylkää turhat poikkeusmerkinnät, joten niitä ei jää roikkumaan.

### Salaisuudet: Betterleaks

```sh
npm run check:secrets
```

```text
TARKASTUS: Salaisuudet
TARKASTETUT_TIEDOSTOT: 29
TULOS: HYVAKSYTTY
SALAISUUDET: ei ole
KORJAUSOHJE: Ei korjaustarvetta.
```

Tarkastus käyttää [Betterleaksia](https://github.com/betterleaks/betterleaks) asetuksilla `.secrets-scanner.toml`: oletussäännöt (yleiset avainmuodot) ja oma sääntö ArcGIS-avaimille (`AAPK`/`AAPT` ja vähintään 60 merkkiä, sama kuin Python-versiossa). Ilman argumentteja se tarkastaa kaikki versionhallinnassa olevat tiedostot. Commit-hookissa (`--staged`) se tarkastaa commitoitavan sisällön eli sen, mitä `git add` lisäsi, ei työkopiota. Muuten `git add -p` voisi viedä commitiin salaisuuden, jota tarkastus ei näe.

Raportissa ei ole itse salaisuutta, vain sääntö, tiedosto ja rivi.

#### Betterleaksin asennus

Betterleaks on Go-ohjelma, ei npm-paketti, joten `npm ci` ei asenna sitä. Sen versio ja jokaisen käyttöjärjestelmän tiedoston SHA-256-tarkistussumma on lukittu tiedostoon `tools/secret-scanner.json`.

```sh
npm run install-secret-scanner
```

- Komento lataa käyttöjärjestelmän mukaisen tiedoston GitHubista (`github.com/betterleaks/betterleaks/releases`), tarkistaa tarkistussumman ja purkaa ohjelman kansioon `.tools/betterleaks-1.10.0/`. Kansio on `.gitignore`-tiedostossa.
- Jos tarkistussumma ei täsmää, ohjelmaa ei asenneta.
- Komentoa ei ole pakko ajaa: `npm run check:secrets`, `npm test` ja commit-hook asentavat ohjelman itse ensimmäisellä kerralla. Erillinen asennus näyttää heti, toimiiko lataus.
- Kun ohjelma on asennettu, tarkastus ei tarvitse verkkoyhteyttä.

Jos github.com on estetty (esim. yrityksen välityspalvelin), lataa oikea tiedosto toisella koneella. Osoitteet ovat tiedostossa `tools/secret-scanner.json` (esim. `darwin-arm64`, `linux-x64`, `win32-x64`). Asenna se sitten paikallisesta tiedostosta:

```sh
npm run install-secret-scanner -- --archive ~/Downloads/betterleaks_1.10.0_darwin_arm64.tar.gz
```

Tarkistussumma tarkistetaan silti, joten väärä tai muokattu tiedosto hylätään. Älä pura ohjelmaa kansioon `.tools/` käsin: silloin tarkistussummaa ei tarkisteta.

Pipeline-agentti lataa ohjelman jokaisessa ajossa, joten agentilla pitää olla pääsy github.comiin.

Uusi versio otetaan käyttöön päivittämällä `tools/secret-scanner.json` (versio, osoitteet ja tarkistussummat julkaisun `checksums.txt`-tiedostosta) ja hyväksyntä rekisteriin `policy/approved-libraries.yml`. Muutos katselmoidaan PR:ssä kuten muutkin riippuvuudet.

#### Harjoitus: API-avain koodissa

Luo avaimen näköinen merkkijono (ei oikeaa avainta):

```sh
node -e 'console.log("AAPT" + require("node:crypto").randomBytes(54).toString("base64url"))'
```

Lisää se esimerkkiskriptiin esim. muodossa `ApiKeyManager.fromKey("AAPT...")`, ja yritä commitoida. Commit pysähtyy, ja hook näyttää tiedoston ja rivin sekä säännön `arcgis-api-key`. Palauta tiedosto lopuksi (`git checkout src/paivita-kohteet.ts`).

#### Mitä Betterleaks löytää

Betterleaksin oletussääntö `generic-password` löytää koodiin kirjoitetun salasanan sekä muuttujasta (`const password = "..."`) että kutsun parametreista (`params: { password: "..." }`). Python-versiossa nimetön salasana (`GIS(url, "admin", "...")`) meni läpi molemmista työkaluista. Tässä esimerkkikoodissa salasanalla on aina nimi, joten vastaavaa tapausta ei ole. Kumpikaan työkalu ei silti korvaa koodikatselmointia.

Väärän hälytyksen voi merkitä rivin loppuun kommentilla `betterleaks:allow`, ja katselmoija hyväksyy sen PR:ssä.

**Ero Python-versioon**

- SAST-työkalu on ESLint eikä Bandit. ESLintiä käytetään TypeScript-projekteissa muutenkin, joten tietoturvasäännöt tulevat samaan työkaluun.
- Salaisuustarkastus on Betterleaks eikä detect-secrets. detect-secrets on Python-paketti, ja sen ylläpito on hidastunut. Betterleaks on Go-ohjelma, joka toimii mille tahansa kielelle.
- Betterleaks ei ole npm-paketti, joten se ei kulje lukitustiedoston kautta. Versio ja tarkistussummat on lukittu tiedostoon `tools/secret-scanner.json`, ja `scripts/lib/secret-scanner.ts` hylkää latauksen, jos tarkistussumma ei täsmää. Hyväksyntä on kirjattu samaan rekisteriin kuin npm-paketit.
- Betterleaks ei kokeile löydettyjä avaimia verkossa, ellei sitä erikseen pyydetä (`--validation`). detect-secretsille piti antaa `--no-verify`.

## 6. Kuukausittainen riskiraportti

Tarkastukset hylkäävät muutoksen heti, kun jokin on vialla. Kuukausikatselmointia varten tarvitaan lisäksi kokonaiskuva: mikä on muuttunut, mitkä poikkeukset ovat päättymässä ja mitä pitää päättää. Sen tekee riskiraportti:

```sh
npm run risk-report
```

Raportti kirjoitetaan tiedostoihin `artifacts/risk-report-VVVV-KK.md` (luettava) ja `.json` (sama data koneluettavana). Siinä on:

| Osio | Sisältö |
| --- | --- |
| Yhteenveto | Jokaisen alueen määrä ja tila yhdessä taulukossa |
| Tunnetut haavoittuvuudet | Avoimet haavoittuvuudet (`npm audit`) |
| Poikkeukset | Kirjasto- ja haavoittuvuuspoikkeukset: vanhentunut, päättyy 30 päivän sisällä tai voimassa |
| Hyväksytyt kirjastot | Jokaisen hyväksynnän ikä. Yli vuoden vanha tai päivämäärätön hyväksyntä kannattaa arvioida uudelleen. |
| Muutokset edelliseen kuukauteen | Uudet, poistuneet ja versiota vaihtaneet paketit (myös transitiiviset) |
| Ohitusmerkinnät | `eslint-disable`- ja `betterleaks:allow`-merkintöjen määrä nyt ja kuukausi sitten |
| Tarkastusten tila | Hyväksytyt kirjastot, lukitustiedosto, haavoittuvuudet ja salaisuudet |
| Päätökset | Tyhjä taulukko, joka täytetään katselmoinnissa: riski, päätös, omistaja, määräpäivä |

Raportti ei hylkää mitään, koska se on päätöksenteon pohja. Se epäonnistuu (exit-koodi 1) vain, jos jokin tarkastus ei onnistunut, esimerkiksi verkkovirheen takia. Silloin virhe näkyy raportin alussa ja osiossa Tarkastusten tila.

### Vertailu edelliseen kuukauteen

Mitään ei tarvitse tallentaa ajojen välillä: vertailukohta haetaan git-historiasta. Se on viimeisin commit ennen edellisen kuukauden ensimmäistä päivää. Esimerkiksi 1.12. ajettu raportti vertaa tilannetta commitiin, joka oli voimassa 1.11. alkaessa.

Jos repositorio on nuorempi, raportissa lukee `ei vertailukohtaa`. Vertailukohdan voi antaa itse:

```sh
npm run risk-report -- --baseline <commit>
```

Esimerkki tästä repositoriosta, kun vertailukohtana on ensimmäinen commit:

#### Yhteenveto

| Alue | Määrä | Tila |
| --- | --- | --- |
| Tunnetut haavoittuvuudet | 0 | kunnossa |
| Vanhentuneet poikkeukset | 0 | kunnossa |
| Poikkeukset, jotka päättyvät 30 päivän sisällä | 0 | kunnossa |
| Hyväksynnät, jotka pitää arvioida uudelleen | 0 | kunnossa |
| Uudet paketit edelliseen kuukauteen | 0 | kunnossa |
| Ohitusmerkinnät | 2 | lisääntynyt (+2) |
| Hylätyt tai epäonnistuneet tarkastukset | 0 | kunnossa |

### Ajastettu pipeline

`azure-pipelines-monthly.yml` ajaa raportin kuun ensimmäisenä päivänä klo 6 UTC ja julkaisee sen artifactina `monthly-risk-report`. Se on oma pipelinensa:

1. **Pipelines → New pipeline → Azure Repos Git** → tämä repositorio.
2. **Existing Azure Pipelines YAML file** → `/azure-pipelines-monthly.yml`.
3. Tallenna. Ajastus näkyy kohdassa **⋯ → Scheduled runs**.

Pipeline hakee koko git-historian (`fetchDepth: 0`), koska vertailu tarvitsee sitä. Matalassa kloonissa (shallow clone) raportti epäonnistuu selvällä virheellä eikä näytä virheellisesti "ei vertailukohtaa". Vertailukohta haetaan vain päähaaran historiasta (`--first-parent`), joten PR:n kautta yhdistetyt muutokset näkyvät sinä kuukautena, jona ne yhdistettiin.

Pipeline-artifactit poistuvat projektin säilytysasetusten mukaan (Project settings → Pipelines → Settings). Liitä raportti katselmoinnin muistioon, jos se pitää säilyttää pidempään.

## 7. Julkaisu

Julkaisu kokoaa yhteen kaiken edellä: samat tarkastukset ajetaan julkaistavalle commitille, ja tulokset tallennetaan näyttöpakettina, joka säilyy pidempään kuin pipeline-ajo. Julkaisu alkaa versiotagista:

```sh
git tag v1.0.0
git push origin v1.0.0
```

Tagi käynnistää julkaisupipelinen `azure-pipelines-release.yml`. Tavallinen push ei käynnistä sitä.

| Vaihe | Mitä tapahtuu |
| --- | --- |
| Tarkastukset | Hyväksytyt kirjastot, lukitustiedosto, salaisuudet, haavoittuvuudet, ESLint, tyypit ja testit. Hylätty tarkastus pysäyttää julkaisun. |
| SBOM ja ohjelma | Versio otetaan tagista (`v1.0.0` → `1.0.0`). SBOM ja `npm pack` -paketti saavat saman version. |
| Näyttöpaketti | `npm run release-evidence` tarkistaa tagin ja kokoaa paketin (alla). |
| Säilytys | Ajo merkitään säilytettäväksi kahdeksi vuodeksi (retention lease). |
| Hyväksyntä | Julkaisuvaihe odottaa hyväksyntää ympäristössä `julkaisu`. |
| Julkaisu | Tarkistussummat tarkistetaan, ja paketti tallennetaan Azure Artifactsiin versiona `1.0.0`. |

### Näyttöpaketti

`npm run release-evidence` hylkää julkaisun, jos tagi ei ole muotoa `vX.Y.Z`, tagi ei osoita tarkastettuun committiin, commit ei ole `main`-haarassa tai jokin tarkastus puuttuu tai on hylätty. Muuten se täydentää kansion `artifacts/julkaisu`:

| Tiedosto | Sisältö |
| --- | --- |
| `julkaisu.json` | Versio, tagi, commit, edellinen tagi, pipeline-ajo ja käynnistäjä, tarkastusten tulokset |
| `sbom.json` | Ohjelman komponentit (CycloneDX) |
| `tarkastukset/` | Jokaisen tarkastuksen raportti, ESLintin tulos ja testitulokset |
| `politiikka/` | Hyväksytyt kirjastot ja poikkeukset julkaisuhetkellä |
| `muutokset.md` | Päähaaran commitit edellisestä julkaisusta |
| `ohjelma/` | Jaeltava ohjelma (`npm pack`) |
| `SHA256SUMS` | Kaikkien tiedostojen tarkistussummat |

Paketin eheyden voi tarkistaa myöhemmin: `sha256sum -c SHA256SUMS` (macOS: `shasum -a 256 -c SHA256SUMS`).

Hyväksyjä ei ole paketissa, koska paketti kootaan ennen hyväksyntää. Hyväksyntä ja julkaisuhistoria jäävät Azure DevOpsiin, ja siksi myös ajo säilytetään.

### Asetukset Azure DevOpsissa

Nämä tehdään kerran käsin:

1. **Pipeline:** Pipelines → New pipeline → Existing Azure Pipelines YAML file → `/azure-pipelines-release.yml`.
2. **Ympäristö ja hyväksyntä:** Pipelines → Environments → New environment, nimi `julkaisu`, ei resursseja. Ympäristön **⋯ → Approvals and checks → Approvals**: lisää hyväksyjät ja estä hyväksyjiä hyväksymästä omaa ajoaan. Ilman hyväksyntää julkaisu etenee suoraan.
3. **Syöte:** Artifacts → Create Feed. Nimi muuttujaan `JULKAISU_FEED` (projektitason syöte: `Projekti/syöte`). Syötteen asetuksissa **Permissions**: anna rooli **Feed Publisher (Contributor)** identiteetille *[Projekti] Build Service ([organisaatio])*. Identiteetille *Project Collection Build Service ([organisaatio])* roolia tarvitaan vain, jos projektin asetus *Limit job authorization scope to current project* on pois päältä; silloin julkaisuoikeus koskisi jokaisen projektin pipelineja.
4. **Tagioikeus:** Project settings → Repositories → repositorio → **Security**: oletuksena kaikilla kehittäjillä (Contributors) on oikeus **Create tag**. Rajaa se julkaisijoille. Azure Reposissa ei ole suojattuja tageja.
5. **Säilytys:** jos syötteeseen asetetaan automaattinen siivous (Feed settings → retention), julkaistut versiot säilyvät, kun ne lisätään näkymään (view), esimerkiksi `@Release`.
6. **Katselmointi:** lisää `/azure-pipelines-release.yml` pakollisen katselmoijan polkuihin (ks. Azure DevOps alla).

### Rajoitukset

Tämä on koulutuksen esimerkki, ei aukoton kontrolli:

- **Syötteeseen voi julkaista muukin pipeline.** Build Service -identiteetti on projektin kaikilla pipelineilla, joten esimerkiksi PR:n muuttama `azure-pipelines.yml` voisi julkaista paketin syötteeseen. Paketti syötteessä ei siis yksin todista, että julkaisu on tarkastettu ja hyväksytty: todiste on julkaisupipelinen ajo, ympäristön historia ja näyttöpaketti. Tiukempi malli: julkaisupipeline omassa projektissaan tai julkaisu palveluyhteyden kautta, jonka käyttö on rajattu julkaisupipelineen.
- **Tagin ajossa käytetään tagatun commitin pipeline-tiedostoa ja skriptejä.** Päähaaratarkistus estää vahingossa tehdyn julkaisun sivuhaarasta, mutta tagioikeuden haltija voisi tagata commitin, jossa tarkistus on poistettu. Siksi tagioikeus rajataan, ja hyväksyjä tarkistaa ennen hyväksyntää, että julkaistava commit on päähaarassa. Tiukempi malli: ympäristön `julkaisu` *Required template* -tarkistus, jolloin julkaisuvaihe on pakko tehdä suojatussa repossa olevalla templatella.

Julkaisut löytyvät julkaisupipelinen ajoista ja ympäristön `julkaisu` historiasta (Pipelines → Environments). **Pipelines → Releases** on klassisten julkaisuputkien näkymä, joita uusissa organisaatioissa ei oletuksena voi enää luoda.

## Azure DevOps

`azure-pipelines.yml` ajaa samat tarkastukset samassa järjestyksessä kuin Python-version pipeline:

1. `npm ci --ignore-scripts` (lukitustiedostosta, ilman asennusskriptejä)
2. hyväksytyt kirjastot → lukitustiedosto → salaisuudet → ESLint → tyypit
3. SBOM
4. tarkastussääntöjen testit (JUnit-raportti)
5. tunnetut haavoittuvuudet
6. auditointievidenssi (`approved-libraries-audit-evidence`): raportit, SBOM ja lukitustiedosto

Pipeline ajetaan myös joka yö kello 3 UTC (`schedules`). Python-versio asentaa ennen tarkastuksia vain tarkastusten tarvitsemat paketit. Tässä kaikki paketit asennetaan ensin, koska `--ignore-scripts` estää asennusskriptit: `npm ci` ei aja yhdenkään paketin koodia, ja se tarkistaa jokaisen paketin hashin. Valitsin on pipelinessa komennossa eikä vain `.npmrc`:ssä, koska PR voi muuttaa `.npmrc`:tä.

PR-kontrolli asetetaan kuten Python-versiossa:

1. **Repos → Branches** → `main` → **Branch policies**.
2. Lisää pipeline pakolliseksi **Build validation** -kontrolliksi.
3. Vaadi vähintään yksi ihmiskatselmoija.
4. Lisää **Automatically included reviewers** -sääntö poluille `/policy/*`, `/scripts/*`, `/.githooks/*`, `/azure-pipelines.yml`, `/azure-pipelines-release.yml`, `/.npmrc` ja `/tools/*`, ja aseta katselmoija pakolliseksi.

## Mitä tämä ei ratkaise

- Ihminen hyväksyy vain suorat riippuvuudet. Transitiiviset riippuvuudet ovat lukittuja ja tarkastettuja, mutta niitä ei hyväksytä yksitellen.
- Haavoittuvuustarkastus löytää vain julkisesti raportoidut haavoittuvuudet, ei uutta haitallista koodia.
- SAST ja salaisuustarkastus löytävät vain tunnettuja malleja.
- Salaisuustarkastus ei katso git-historiaa.
- Lisenssejä ei tarkasteta.
