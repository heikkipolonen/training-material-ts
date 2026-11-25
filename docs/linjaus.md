# Linjaus ja minimiprototyypin rajaukset

## Linjaus

Uuden suoran riippuvuuden (myös kehitystyökalun) pitää löytyä hyväksyttyjen kirjastojen rekisteristä hyväksytyssä versiossa tai sillä pitää olla dokumentoitu ja hyväksytty poikkeus.

Jokainen asennus tehdään lukitustiedostosta (`npm ci`) hash-tarkistuksella, ilman pakettien asennusskriptejä, ja lukitustiedoston pitää vastata hyväksyttyjä riippuvuuksia.

## Tarkastussääntö

Linjaus koskee `package.json`in kenttiä `dependencies`, `devDependencies`, `optionalDependencies`, `peerDependencies` ja `overrides`. npm asentaa juuriprojektin peer-riippuvuudet, ja override voi vaihtaa transitiivisen paketin, joten molemmat ovat riippuvuuksia. Kehitystyökalut ajetaan kehittäjän koneella ja pipeline-agentilla, joilla on pääsy lähdekoodiin, joten niiden riski on samaa luokkaa.

Jokaista riippuvuutta verrataan hyväksyttyjen kirjastojen rekisteriin (`policy/approved-libraries.yml`). Nimet verrataan kirjainkoosta riippumatta, ja scoped-paketit (`@esri/...`) kirjoitetaan koko nimellä. Tarkastus (`scripts/check-approved-libraries.ts`) hylkää, jos:

- kirjasto ei ole rekisterissä eikä sillä ole voimassa olevaa poikkeusta
- versiota ei ole lukittu tarkkaan versioon (`X.Y.Z`, ei `^`, `~`, `*` tai `latest`)
- versio viittaa muualle kuin npm-rekisteriin (git-osoite, `file:`, `link:`, `npm:`-alias)
- override ei ole tarkka versio (esim. sisäkkäinen override tai `npm:`-alias)
- lukittua versiota ei ole hyväksytty rekisterissä
- kirjaston poikkeus on vanhentunut
- rekisteri tai `package.json` puuttuu tai on virheellinen.

## Lukitustiedosto ja asennus

`package-lock.json` sisältää koko riippuvuuspuun, myös transitiiviset riippuvuudet, tarkkoine versioineen, latausosoitteineen ja hasheineen (`integrity`).

- Asennukset tehdään lukitustiedostosta: `npm ci`. Se hylkää paketin, jonka hash ei vastaa lukitustiedostoa. Pipelinessa `--ignore-scripts` on komennossa, jotta PR ei voi ottaa asennusskriptejä käyttöön muuttamalla `.npmrc`:tä.
- `.npmrc`: `ignore-scripts=true` estää pakettien asennusskriptit (`preinstall`, `install`, `postinstall`). Asennus ei aja yhdenkään paketin koodia.
- `.npmrc`: `save-exact=true` tallentaa uudet riippuvuudet tarkalla versiolla, `registry=https://registry.npmjs.org/` rajaa lähteen npm-rekisteriin.
- Pipeline tarkastaa lukitustiedoston (`scripts/check-lock-file.ts`): se on sama, jonka npm itse tuottaisi `package.json`ista, jokainen paketti ladataan npm-rekisteristä ja jokaisen paketin hash ja latausosoite vastaavat npm-rekisterin ilmoittamaa. Muuten PR voisi lisätä tai muuttaa paketin suoraan lukitustiedostossa ohi hyväksyntätarkastuksen.
- Lukitustiedosto tallennetaan auditointievidenssiin: se kertoo tarkalleen, mitä asennettiin.

## Haavoittuvuudet

Lukitustiedostossa ei saa olla paketteja, joissa on tunnettu haavoittuvuus.

- Tarkastus (`scripts/check-vulnerabilities.ts`, `npm audit`) koskee lukitustiedoston kaikkia paketteja, myös transitiivisia ja kehitystyökaluja.
- Tarkastus ajetaan pre-push-hookina, jokaisessa PR:ssä ja joka yö `main`-haarasta.
- Kun `main`-haarassa on tunnettu haavoittuvuus, myös siihen liittymättömät pushit ja PR:t hylätään, kunnes se on korjattu tai hyväksytty poikkeuksella.
- Ensisijainen korjaus on päivittää paketti korjattuun versioon.
- Jos korjattua versiota ei voi ottaa käyttöön, haavoittuvuuden voi hyväksyä määräaikaisesti tiedostossa `policy/vulnerability-exceptions.yml` (GHSA-tunniste, tiketti ja päättymispäivä).

## Oma koodi: salaisuudet ja SAST

Versionhallinnassa ei saa olla salaisuuksia (salasanoja, API-avaimia, tokeneita), eikä omassa koodissa saa olla tunnettuja riskialttiita koodimalleja.

- Salaisuudet tarkastetaan kaikista versionhallinnan tiedostoista Betterleaksilla (`scripts/check-secrets.ts`, asetukset `.secrets-scanner.toml`): oletussäännöt ja oma sääntö ArcGIS-avaimille. Löydettyjä avaimia ei koskaan kokeilla palveluntarjoajan rajapintaa vasten.
- Betterleaks on ladattava ohjelma. Sen versio ja tarkistussummat on lukittu tiedostoon `tools/secret-scanner.json`, ja lataus hylätään, jos tarkistussumma ei täsmää.
- Koodi tarkastetaan ESLintillä (`eslint.config.js`: TypeScript-säännöt ja `eslint-plugin-security`). Jokainen löydös hylkää tarkastuksen.
- Molemmat ajetaan commit-hookeina ja jokaisessa PR:ssä. Commit-hook tarkastaa salaisuudet commitoitavasta sisällöstä (`git add`), ei työkopiosta.
- Perusteltu poikkeus merkitään riville: `// eslint-disable-next-line <sääntö> -- <perustelu>` tai salaisuuden väärälle hälytykselle `betterleaks:allow`. Poikkeukset katselmoidaan kuten muukin koodi.
- Pushattu salaisuus katsotaan vuotaneeksi: se mitätöidään ja korvataan uudella.

## SBOM

Jokaisesta pipeline-ajosta tallennetaan tuotteen SBOM (CycloneDX JSON, `sbom.json`) auditointievidenssiin. SBOM luodaan lukitustiedostosta ilman kehitystyökaluja (`--omit dev`), koska ne eivät ole osa toimitettavaa tuotetta.

## Poikkeukset

Kirjaston poikkeus kirjataan rekisterin `exceptions`-listaan. Jokaisella poikkeuksella on pakollinen tikettiviite (`ticket`), päättymispäivä (`expires`) ja versiot (`versions`), joita se koskee. Poikkeus on voimassa päättymispäivään asti.

## Git-hookit

Git-hookit ovat kehittäjän apuväline, eivät tietoturvakontrolli: ne voi jättää käyttöön ottamatta tai ohittaa (`--no-verify`). Jokainen hookina ajettava pakollinen sääntö tarkastetaan siksi myös pipelinessa.

- Hookit ovat repositoriossa (`.githooks/`), ja ne otetaan käyttöön komennolla `npm run setup-hooks`. Erillistä hook-työkalua ei tarvita.
- Hook-skriptien muutoksilla on pakollinen katselmoija, koska ne ajautuvat jokaisen kehittäjän koneella.

## Rajaukset

- Ihminen hyväksyy vain suorat riippuvuudet. Transitiiviset riippuvuudet on lukittu, ne näkyvät lukitustiedostossa ja niiden tunnetut haavoittuvuudet tarkastetaan, mutta niitä ei hyväksytä yksitellen.
- Haavoittuvuustarkastus löytää vain julkisesti raportoidut haavoittuvuudet. Se ei tunnista haitallista koodia, jolle ei ole vielä julkaistu ilmoitusta.
- `npm audit` raportoi GitHub Advisory -tunnisteet (GHSA-...), ei CVE-tunnisteita.
- Tarkastus ei arvioi lisenssejä.
- SAST ja salaisuuksien tunnistus löytävät vain tunnettuja malleja. Esimerkiksi varmenteen tarkistuksen ohittaminen (`NODE_TLS_REJECT_UNAUTHORIZED = "0"`) ei jää ESLintin kiinni.
- Salaisuuksien tarkastus katsoo vain nykyisiä tiedostoja, ei git-historiaa.
- Versioita verrataan merkkijonoina.
- Pull requestin muutokset tiedostoihin `azure-pipelines.yml`, `.npmrc` ja `tools/secret-scanner.json` vaikuttavat pipelinen toimintaan. Niille kannattaa asettaa pakollinen katselmoija.
- Lista on vain koulutusprototyyppi, ei virallinen hyväksyntälista.
