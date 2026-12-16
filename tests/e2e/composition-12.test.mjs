import { test } from "node:test";
import assert from "node:assert/strict";
import { revision } from "../../dist/markdown/entities.mjs";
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

test("Смена статуса обновляет контрольную сумму реестра без правок соседнего этапа", () => {
  function plan(status, other="Pending") {
    const table="| ST-01 | A | Нет | 1 | 0 | 1 | - | "+status+" |\n"+
      "| ST-02 | B | ST-01 | 1 | 0 | 1 | - | "+other+" |";
    return "## 17. Этапы\n\n<!-- plan:17 "+revision(table)+" -->\n"+table+"\n<!-- /plan -->\n\n"+
      "## 18. Карточки\n\n### ST-01 A\n\n#### 18.1. Паспорт\n\nВетка `first`, "+status+".\n\n#### 18.2. Цель\n";
  }
  const before=plan("Pending"), after=plan("In progress");
  const stage={id:"ST-01",start:before.indexOf("| ST-01"),end:before.indexOf("\n| ST-02"),status:"Pending"};
  const edit=text=>prepareEdit({before,after:text,stage,delivery:"mr",single:true});
  assert.equal(edit(after).status,"In progress");
  assert.throws(()=>edit(after.replace(/[a-f0-9]{64}/,"0".repeat(64))));
  assert.throws(()=>edit(plan("In progress","Blocked")));
});
