import { test } from "node:test";
import assert from "node:assert/strict";
import { setup } from "../helpers/managed.mjs";
import { sections } from "../helpers/sections.mjs";
test("v4 разбирается вместе с v3 и запрещает фильтры категорий", () => {
  const { api } = setup();
  const render = (composition) =>
    api.render({ id: "PLAN-20261214-CLOCK", title: "Clock", sections: sections(1), composition });
  const actors = { count: "single", assignment: "planned", owners: { "ST-01": "alex" } };
  const source = render({ schemaVersion: 4, actors });
  assert.equal(api.parse(source).plan.schemaVersion, 4);
  assert.deepEqual(api.parse(source).diagnostics, []);
  assert.equal(api.parse(render({})).plan.schemaVersion, 3);
  assert.throws(() => render({ schemaVersion: 4, actors: { mode: "human" } }));
  assert.throws(() => render({ actors }));
  assert.ok(api.parse(source.replace("ST-01: alex", "ST-99: alex")).diagnostics.length);
});

test("Готовая композиция v4 повторно отрисовывается без ручной установки версии",()=>{
  const {api}=setup();
  const {composition}=api.resolveComposition({schemaVersion:4,actors:{count:"single"}});
  const text=api.render({id:"PLAN-20261214-CLOCK",title:"Clock",sections:sections(1),composition});
  const {plan,diagnostics}=api.parse(text);
  assert.deepEqual(diagnostics,[]);
  assert.equal(plan.schemaVersion,4);
  assert.deepEqual(plan.composition,composition);
});
