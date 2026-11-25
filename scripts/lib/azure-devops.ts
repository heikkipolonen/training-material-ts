/**
 * Azure DevOpsin logging-komennot tarkastusskripteille.
 *
 * `task.logissue`-rivit näkyvät pipeline-ajon ja PR:n tarkastuksen yhteenvedossa.
 * Jos virheellä on tiedosto ja rivi, Azure DevOps näyttää sen kyseisen rivin
 * kohdalla. `task.complete result=Failed` merkitsee taskin epäonnistuneeksi ilman
 * geneeristä "exited with code 1" -viestiä.
 *
 * https://learn.microsoft.com/azure/devops/pipelines/scripts/logging-commands
 */

/** Virhe on joko pelkkä viesti tai viesti, tiedosto ja rivi. */
export type AzureError = string | { message: string; sourcepath: string; linenumber: number };

/** Koodaa merkit, joilla on erityismerkitys logging-komennoissa. */
function escape(message: string): string {
  return message.replaceAll("%", "%AZP25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");
}

function issue(error: AzureError): string {
  if (typeof error === "string") {
    return `##vso[task.logissue type=error]${escape(error)}`;
  }
  return (
    `##vso[task.logissue type=error;sourcepath=${escape(error.sourcepath)};` +
    `linenumber=${error.linenumber}]${escape(error.message)}`
  );
}

/** Palauta virheriveistä logging-komennot, jotka hylkäävät taskin. */
export function failureCommands(errors: AzureError[], summary: string): string[] {
  return [...errors.map(issue), `##vso[task.complete result=Failed;]${escape(summary)}`];
}
