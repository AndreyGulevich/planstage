import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmdirSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { emptyProject, temp } from "../helpers/packed.mjs";

const moduleUrl = new URL("../../dist/storage/codex-links.mjs", import.meta.url).href;
const profile = "a".repeat(64), other = "b".repeat(64);
const target = { plan: "P", actor: "alice", mode: "split", intent: "implement", stage: "ST-01" };
const details = () => ({
  requestId: randomUUID(), revision: profile, digest: other, eligibilityDigest: profile, contentDigest: other,
});
const record = (api, store, input = target, phase = "completed") =>
  store.change(store.read().version, journal => {
    const { request, link } = api.reserve(journal, store.scope, input, details());
    link.threadId ??= randomUUID();
    request.phase = phase;
  });

test("Одна рабочая копия — один резерв даже после перезапуска и смены профиля", async () => {
  const api = await import(moduleUrl);
  const { cwd, git } = emptyProject();
  const a = api.links(cwd, profile);
  assert.equal(a.read().version, 0);
  assert.ok(!existsSync(join(cwd, ".git/planstage-codex")));
  const pending = record(api, a, target, "unknown");
  const b = api.links(cwd, other);
  assert.deepEqual(b.read(), pending);
  assert.throws(() => b.change(0, () => {}), /CONFLICT/);
  assert.throws(() => record(api, b), /CONFLICT/);
  assert.throws(() => record(api, a, { ...target, mode: "single", intent: "discuss", stage: undefined }), /CONFLICT/);
  assert.throws(() => record(api, a, { ...target, newChat: true }), /CONFLICT/);
  assert.equal(pending.requests[0].ownerPid, process.pid);
  assert.equal(git("status", "--porcelain"), "");
  assert.ok(!existsSync(join(cwd, ".git/planstage")));
  assert.equal(statSync(join(cwd, ".git/planstage-codex/v1.json")).mode & 0o777, 0o600);
});

test("Две копии одного Git не делят резерв и linkId", async () => {
  const api = await import(moduleUrl);
  const { cwd, git } = emptyProject();
  const copy = join(temp, "other");
  git("worktree", "add", "--detach", copy);
  const a = api.links(cwd, profile), b = api.links(copy, profile);
  assert.notEqual(a.scope, b.scope);
  const j = record(api, a, target, "sending");
  assert.equal(b.read().version, 0);
  const spoof = { ...target, linkId: j.links[0].linkId };
  assert.equal(api.resolveLink(j, b.scope, spoof), null);
  assert.throws(() => record(api, b, spoof), /CONFLICT/);
  record(api, b);
});

test("Редакция сохраняет чат, смена actor, источника и поколения исключает чужую связь", async () => {
  const api = await import(moduleUrl);
  const { cwd } = emptyProject();
  const a = api.links(cwd, profile);
  const j = record(api, a);
  const input = { ...target, linkId: j.links[0].linkId };
  for (const scope of [api.links(cwd, other).scope, api.links(cwd, profile, { project: "P", source: "R" }).scope])
    assert.equal(api.resolveLink(j, scope, input), null);
  assert.equal(api.resolveLink(j, a.scope, { ...input, actor: "bob" }), null);
  assert.equal(api.resolveLink(j, a.scope, { ...input, stage: "ST-02" }), null);
  const second = a.change(1, draft => {
    const { request } = api.reserve(draft, a.scope, input, { ...details(), revision: other });
    request.phase = "answered";
  });
  assert.equal(second.links.length, 1);
  assert.notEqual(second.requests[0].clientUserMessageId, second.requests[1].clientUserMessageId);
  const discussion = { ...target, intent: "discuss", stage: undefined };
  const main = record(api, a, discussion).links[1];
  const replaced = record(api, a, { ...target, newChat: true });
  assert.equal(api.resolveLink(replaced, a.scope, input), null);
  assert.equal(api.resolveLink(replaced, a.scope, discussion).linkId, main.linkId);
  const single = { ...target, mode: "single" };
  const changed = record(api, a, single);
  assert.equal(api.resolveLink(changed, a.scope, target), null);
  const unified = api.resolveLink(changed, a.scope, { ...single, stage: "ST-02" });
  assert.equal(unified.role, "main");
  assert.equal(api.resolveLink(changed, a.scope, { ...discussion, mode: "single" }).linkId, unified.linkId);
  assert.equal(record(api, a, { ...single, newChat: true }).groups.length, 3);
});

test("Повреждение, неопределённый владелец, лишние поля и символическая ссылка блокируют запись", async () => {
  const api = await import(moduleUrl);
  const { cwd } = emptyProject();
  const a = api.links(cwd, profile);
  const folder = join(cwd, ".git/planstage-codex"), file = join(folder, "v1.json");
  record(api, a);
  assert.throws(() => a.change(1, j => { j.requests[0].text = "secret"; }), /UNKNOWN/);
  mkdirSync(join(folder, "lock"));
  writeFileSync(join(folder, "lock", "unknown"), "");
  assert.throws(() => record(api, a), /UNKNOWN/);
  writeFileSync(file, readFileSync(file, "utf8").replace("alice", "bob"));
  assert.throws(() => a.read(), /UNKNOWN/);
  for (const leaf of [false, true]) {
    const { cwd } = emptyProject(), path = join(cwd, ".git/planstage-codex");
    if (leaf) mkdirSync(path, { mode: 0o700 });
    symlinkSync(temp, leaf ? join(path, "v1.json") : path);
    const store = api.links(cwd, profile);
    assert.throws(() => store.read(), /UNKNOWN/);
    assert.throws(() => store.change(0, () => {}), /UNKNOWN/);
  }
});

test("Гонка двух процессов оставляет одну запись", async () => {
  const api = await import(moduleUrl);
  const { cwd } = emptyProject();
  const script = `
    import { links, reserve } from "${moduleUrl}";
    const store = links(process.cwd(), "${profile}");
    try {
      store.change(0, draft => reserve(draft, store.scope, ${JSON.stringify(target)}, ${JSON.stringify(details())}));
      console.log("saved");
    } catch (e) { console.log(e.message) }`;
  const run = async () => (await promisify(execFile)(process.execPath, ["--input-type=module", "-e", script], { cwd })).stdout.trim();
  const results = await Promise.all([run(), run()]);
  assert.equal(results.filter(x => x === "saved").length, 1);
  const store = api.links(cwd, profile);
  const { requests } = store.read();
  assert.equal(requests.length, 1);
  assert.equal(api.ownerAlive(requests[0]), false);
  assert.equal(api.ownerAlive({ ...requests[0], ownerHost: other }), true);
  assert.equal(api.ownerAlive({ ...requests[0], ownerPid: process.pid }), true);
  assert.equal(api.ownerAlive({}), false);
  unlinkSync(join(cwd, ".git/planstage-codex/v1.json"));
  assert.throws(() => store.change(0, () => {}), /UNKNOWN/);
});

test("Утрата каталога журнала не снимает резерв после перезапуска", async () => {
  const api = await import(moduleUrl);
  const { cwd } = emptyProject();
  record(api, api.links(cwd, profile), target, "sending");
  renameSync(join(cwd, ".git/planstage-codex"), join(cwd, ".git/lost"));
  const restarted = api.links(cwd, profile);
  assert.throws(() => restarted.read(), /UNKNOWN/);
  assert.throws(() => restarted.change(0, j => api.reserve(j, restarted.scope, target, details())), /UNKNOWN/);
});

test("Пустая блокировка запрещает запись, завершившийся владелец допускает восстановление", async () => {
  const api = await import(moduleUrl);
  const { cwd } = emptyProject();
  const store = api.links(cwd, profile);
  record(api, store);
  const lock = join(cwd, ".git/planstage-codex/lock");
  mkdirSync(lock);
  assert.throws(() => record(api, store), /UNKNOWN/);
  rmdirSync(lock);
  const script = `
    import { links } from "${moduleUrl}";
    links(process.cwd(), "${profile}").change(1, () => process.exit(0));`;
  await promisify(execFile)(process.execPath, ["--input-type=module", "-e", script], { cwd });
  assert.ok(existsSync(lock));
  assert.equal(record(api, store).version, 2);
  assert.ok(!existsSync(lock));
});

test("SIGKILL между удалением имени владельца и каталога не оставляет пустую блокировку", async () => {
  const api = await import(moduleUrl);
  const { cwd } = emptyProject();
  const script = `
    import fs from "node:fs";
    import { syncBuiltinESMExports } from "node:module";
    import { links } from "${moduleUrl}";
    const unlink = fs.unlinkSync;
    fs.unlinkSync = path => {
      unlink(path);
      if (path.includes("/planstage-codex/") && !path.includes(".tmp-")) process.kill(process.pid, "SIGKILL");
    };
    syncBuiltinESMExports();
    links(process.cwd(), "${profile}").change(0, () => {});`;
  await assert.rejects(promisify(execFile)(process.execPath, ["--input-type=module", "-e", script], { cwd }),
    e => e.signal === "SIGKILL");
  const store = api.links(cwd, profile);
  assert.equal(record(api, store).version, 2);
});

test("Запоздавшее восстановление не забирает блокировку нового владельца", async () => {
  const api = await import(moduleUrl);
  const { cwd } = emptyProject();
  const die = `
    import { links } from "${moduleUrl}";
    links(process.cwd(), "${profile}").change(0, () => process.exit(0));`;
  const run = script => promisify(execFile)(process.execPath, ["--input-type=module", "-e", script], { cwd });
  await run(die);
  const script = `
    import fs from "node:fs";
    import { execFileSync } from "node:child_process";
    import { syncBuiltinESMExports } from "node:module";
    import { links } from "${moduleUrl}";
    import assert from "node:assert/strict";
    const rename = fs.renameSync;
    let second;
    fs.renameSync = (src, dst) => {
      if (src.endsWith("/lock") && !second) {
        execFileSync(process.execPath, ["--input-type=module", "-e", ${JSON.stringify(die)}]);
        second = fs.readdirSync(src);
      }
      return rename(src, dst);
    };
    syncBuiltinESMExports();
    const store = links(process.cwd(), "${profile}");
    assert.throws(() => store.change(0, () => {}), /UNKNOWN/);
    assert.ok(second);
    assert.deepEqual(fs.readdirSync(".git/planstage-codex/lock"), second);`;
  await run(script);
  assert.equal(record(api, api.links(cwd, profile)).version, 1);
});
