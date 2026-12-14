import { test } from "node:test";
import assert from "node:assert/strict";
import { sections } from "../helpers/sections.mjs";
import { setup, request as operation, connect, ready } from "../helpers/managed.mjs";
import { startUI } from "../../dist/cli/ui.mjs";
import { request } from "node:http";
test("локальная сессия ограничена источником и одноразовым ключом", async (t) => {
  const { root } = setup(),
    ui = await startUI(root);
  t.after(() => ui.close());
  const url = new URL(ui.url),
    origin = url.origin;
  const call = (method, body, headers = {}) =>
    fetch(origin + "/api/" + method, {
      method: "POST",
      headers: { origin, "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    });
  const key = url.hash.slice(1);
  assert.equal((await call("session", { key }, { origin: "https://example.org" })).status, 403);
  assert.equal(
    await new Promise((resolve) => {
      request(origin + "/", { headers: { host: "example.org" } }, (res) => {
        res.resume();
        resolve(res.statusCode);
      }).end();
    }),
    403,
  );
  const { token } = await (await call("session", { key })).json();
  assert.ok(token);
  assert.equal((await call("session", { key })).status, 403);
  const auth = { authorization: "Bearer " + token };
  assert.equal((await call("catalog", {})).status, 403);
  assert.equal((await call("catalog", {}, auth)).status, 200);
  assert.equal((await call("create", {}, { ...auth, origin: "https://example.org" })).status, 403);
  assert.equal((await call("other", {}, auth)).status, 404);
  assert.equal((await call("catalog", { data: "x".repeat(1100000) }, auth)).status, 413);
  assert.ok((await fetch(origin)).headers.get("content-security-policy").includes("frame-ancestors 'none'"));
});

test("браузер, API и CLI подтверждают один снимок только в выбранном корне", async (t) => {
  const { root, m, api, run } = setup();
  await connect(m);
  const upgrade = ready(await m.upgrade(operation({ dryRun: true })));
  ready(await m.upgrade(operation({ digest: upgrade.digest })));
  const ui = await startUI(root);
  t.after(() => ui.close());
  const { origin, hash } = new URL(ui.url);
  let token;
  const call = async (method, input) => {
    const res = await fetch(origin + "/api/" + method, {
      method: "POST",
      headers: { origin, "content-type": "application/json", authorization: "Bearer " + token },
      body: JSON.stringify(input),
    });
    assert.equal(res.status, 200);
    return res.json();
  };
  token = (await call("session", { key: hash.slice(1) })).token;
  const draft = { actor: "alice", name: "Shared", slug: "shared", issue: "TEST-1", sections: sections(1) };
  const preview = ready(await call("preview", draft));
  assert.equal(preview.digest, ready(await api.builder.preview(draft)).digest);
  assert.equal(preview.digest, run(["builder", "preview"], 0, JSON.stringify(draft)).digest);
  assert.notEqual((await call("preview", { ...draft, slug: "../../outside" })).status, "READY");
  assert.notEqual((await call("create", operation(draft))).status, "READY");
  assert.equal(api.list().length, 0);
  const confirm = operation({ ...draft, digest: preview.digest });
  const first = ready(await call("create", confirm));
  assert.equal(ready(await call("create", confirm)).id, first.id);
  assert.equal(api.locate(first.id).text, preview.text);
  assert.equal(api.list().length, 1);
  ui.close();
  await assert.rejects(fetch(origin));
});

test("мастера формируют сводку и открытые проверки enterprise из введённых этапов", async () => {
  const { stageSections } = await import("../../dist/cli/stages.mjs");
  const steps = [
    { id: "ST-01", title: "Первый", deps: "", size: "2", check: "Начало" },
    { id: "ST-02", title: "Второй", deps: "ST-01", size: "3", check: "Окончание" },
  ];
  const result = stageSections(steps, true, "commit");
  assert.match(result.stages, /Коммиты реализации \| 2/);
  assert.match(result.stages, /Общий объём логики \| 5/);
  assert.match(result.stages, /ST-02 \| Второй \| ST-01 \| 3 \| 0 \| 3 \| Нет \| Pending/);
  assert.match(result.checks, /- \[ \] CHECK-02: Окончание/);
  assert.match(stageSections(steps, true, "mr").stages, /MR реализации \| 2/);
  assert.doesNotMatch(stageSections(steps, false, "commit").stages, /Коммиты реализации/);
});
