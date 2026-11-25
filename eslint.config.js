// Oman koodin tarkastus (SAST): TypeScript-säännöt ja tietoturvasäännöt.
// Jokainen löydös hylkää (`eslint --max-warnings 0`).
//
// Tuotteen koodissa (src/) kaikki säännöt ovat päällä. Yksittäinen poikkeus
// merkitään riville kommentilla `eslint-disable-next-line <sääntö> -- <perustelu>`,
// ja PR:n katselmoija hyväksyy perustelun.
import security from "eslint-plugin-security";
import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["node_modules/", "artifacts/", "test-results/", ".tools/", "eslint.config.js"] },
  tseslint.configs.recommendedTypeChecked,
  security.configs.recommended,
  {
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    linterOptions: {
      // Turha eslint-disable-kommentti on virhe, jotta poikkeuksia ei jää roikkumaan.
      reportUnusedDisableDirectives: "error",
    },
  },
  {
    // Tarkastusskriptit ja testit ovat kehitystyökaluja. Ne lukevat tiedostoja,
    // joiden polut kehittäjä tai pipeline antaa, ja käsittelevät JSON-/YAML-dataa
    // avain kerrallaan. Nämä kaksi sääntöä hälyttäisivät lähes joka rivillä
    // (vääriä hälytyksiä), joten ne on kytketty pois vain näistä kansioista.
    files: ["scripts/**", "tests/**"],
    rules: {
      "security/detect-non-literal-fs-filename": "off",
      "security/detect-object-injection": "off",
    },
  },
  {
    // node:testin test()-kutsuja ei odoteta (await): testiajuri hoitaa sen.
    // Testien tynkäfunktiot ovat async ilman awaitia, koska rajapinta vaatii Promisen.
    files: ["tests/**"],
    rules: {
      "@typescript-eslint/no-floating-promises": "off",
      "@typescript-eslint/require-await": "off",
    },
  },
);
