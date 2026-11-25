import { test } from "node:test";
import assert from "node:assert/strict";
import { failureCommands } from "../scripts/lib/azure-devops.ts";

test("plain error becomes logissue and task is failed", () => {
  const commands = failureCommands(["Hyväksymätön kirjasto: x"], "Tarkastus hylkäsi");
  assert.deepEqual(commands, [
    "##vso[task.logissue type=error]Hyväksymätön kirjasto: x",
    "##vso[task.complete result=Failed;]Tarkastus hylkäsi",
  ]);
});

test("error with file and line includes sourcepath and linenumber", () => {
  const [first] = failureCommands(
    [{ message: "Salaisuus", sourcepath: "src/a.ts", linenumber: 7 }],
    "x",
  );
  assert.equal(first, "##vso[task.logissue type=error;sourcepath=src/a.ts;linenumber=7]Salaisuus");
});

test("special characters are escaped", () => {
  const [first] = failureCommands(["100% \r\nvarma"], "x");
  assert.equal(first, "##vso[task.logissue type=error]100%AZP25 %0D%0Avarma");
});
