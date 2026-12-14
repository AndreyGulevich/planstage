import { test } from "node:test";
import assert from "node:assert/strict";
import { prepareEdit } from "../../dist/application/stage-edit.js";

test("Изменения в пределах этапа", () => {
  const text = "Заголовок\r\n| ST-01 | A | Нет | 1 | 0 | 1 | - | Pending |\r\n| ST-02 | B | ST-01 | 1 | 0 | 1 | - | Pending |\r\nCHECK";
  const stage = {id:"ST-01",start:text.indexOf("|"),end:text.indexOf("\r\n| ST-02"),status:"Pending"};
  const change = text.replace("Pending","In progress");
  const edit = after => prepareEdit({before:text,after,stage,delivery:"commit"});
  assert.equal(edit(change).status,"In progress");
  for (const v of [change.replace("B","X"),change.replace("CHECK","x"),change.replace("Нет","ST-02"),
    change.replace("Заголовок","x"),change.replace("In progress","Committed"),change.replace("- | In progress","abc | In progress")])
    assert.throws(()=>edit(v));
  assert.equal(prepareEdit({before:change,after:change.replace("In progress","Review"),
    stage:{...stage,status:"In progress",end:stage.end+4},delivery:"commit"}).status,"Review");
});
