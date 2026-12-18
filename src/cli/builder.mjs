import { stageSections } from "./stages.mjs";
import { createInterface } from "node:readline/promises";
import { readFileSync } from "node:fs";
import { createPlanStage } from "../index.js";
import { usesCoreSetup } from "../application/init.js";
import { migrationReport } from "../application/builder.mjs";

function showPreview(result) {
  console.log(result.text,result.files.map(f => f.path));
  console.log("Исполнитель · " + result.actor);
  for (const warning of result.warnings)
    console.log("Нет источника подтверждения · " + warning.kind + " · " + warning.reason);
}

export async function runBuilder(root, args, json) {
  const [cmd, op] = args;
  if (cmd === "migration-report" && args.length === 1) return migrationReport(root);
  if (cmd === "create" && usesCoreSetup(root))
    throw Error("Мастер прежних форматов недоступен. Для Core выполните planstage create --help.");
  const { builder:b, workspace } = createPlanStage({ root });
  if (cmd === "catalog" && args.length === 1) return b.catalog();
  if (
    cmd === "builder" &&
    args.length === 2 &&
    ["preview", "create", "previewPreset", "savePreset"].includes(op)
  )
    return b[op](JSON.parse(readFileSync(0, "utf8")));
  if (cmd !== "create" || op !== "--interactive" || args.length !== 2)
    throw Error("Проверьте аргументы конструктора");
  if (json || !process.stdin.isTTY || !process.stdout.isTTY)
    throw Error("Мастеру нужен TTY. Используйте planstage builder preview --json < input.json");
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const abort = new AbortController();
  rl.on("close", () => abort.abort());
  rl.on("SIGINT", () => rl.close());
  async function ask(label, initial = "", options) {
    for (;;) {
      const answer =
        (
          await rl.question(
            label +
              (options ? " (" + options.join(", ") + ")" : "") +
              (initial ? " [" + initial + "]" : "") +
              " › ",
            { signal: abort.signal },
          )
        ).trim() || initial;
      if (!options || options.includes(answer)) return answer;
    }
  }
  try {
    const c = await b.catalog();
    const { actor, source } = await workspace.actorOptions();
    console.log(c.registry.action);
    console.log("Исполнитель · " + (actor ?? "недоступен") + " · " + source);
    for (const p of c.presets) {
      console.log(p.key + " · " + p.label);
      if (p.warnings.length) console.log("Нет источника подтверждения · " + p.warnings.map(w => w.kind).join(", "));
    }
    const k = await ask("Набор, Enter для настроек проекта");
    const preset = k ? c.presets.find((x) => x.key === k)?.composition : {};
    if (!preset) throw Error("Неизвестный набор");
    const p = structuredClone(c.defaults);
    for (const [field, value] of Object.entries(preset)) {
      p[field] = typeof value === "object" ? { ...p[field], ...value } : value;
    }
    const name = await ask("Название"),
      slug = await ask("Короткое имя"),
      issue = await ask("Задача");
    const scope = await ask("Область", c.scope, c.scopes),
      base = await ask("База Git", c.base);
    const schema = await ask("Схема", p.schema ?? c.schema, c.schemas);
    const enterprise = c.enterpriseSchemas.includes(schema);
    if (enterprise)
      console.log(
        "Enterprise · 24 раздела, тип feature. Для допуска нужны согласование и слияние плана в GitLab.",
      );
    const type = enterprise ? "feature" : await ask("Тип", p.type ?? "feature", c.types);
    const options = (enterprise ? ["commit", "mr"] : ["commit", "mr", "pr", "manual"]).filter((d) =>
      c.deliveryKinds.some((k) => k.endsWith("-" + d)),
    );
    if (!options.length) throw Error("Проверьте способы поставки проекта");
    const preferred = p.strategy?.delivery ?? c.delivery;
    const delivery = await ask("Поставка", options.includes(preferred) ? preferred : "", options);
    const strategy = { delivery, target: await ask("Целевая ветка", c.target) };
    const epic = await ask("Ветка эпика, Enter для прямой поставки");
    if (epic)
      Object.assign(strategy, {
        epic,
        epicMerge: await ask("Объединение", "git", enterprise ? ["git", "mr"] : ["git", "mr", "none"]),
      });
    const mode = await ask("Выполнение", p.execution?.mode ?? "sequential", ["sequential", "parallel"]);
    const maxParallel =
      mode === "parallel" ? Number(await ask("Лимит этапов", String(p.execution?.maxParallel ?? 2))) : 1;
    const count = await ask("Исполнители", p.actors?.count ?? "multiple", ["single", "multiple"]);
    const assignment = await ask("Назначение", p.actors?.assignment ?? "self", [
      "self",
      "coordinator",
      "planned",
    ]);
    const actors = { count, assignment };
    const composition = { schema, type, strategy, execution: { mode, maxParallel }, actors };
    for (const [group, keys] of [
      ["review", ["plan", "stage", "independent"]],
      ["acceptance", ["manual", "automated"]],
    ]) {
      composition[group] = {};
      for (const key of keys) {
        const flag = key === "independent";
        const value =
          c.required[group]?.[key] ??
          (await ask(
            group + "." + key,
            String(p[group]?.[key] ?? (flag ? false : "optional")),
            flag ? ["true", "false"] : ["required", "optional"],
          ));
        composition[group][key] = flag ? String(value) === "true" : value;
      }
    }
    const passport = enterprise
      ? {
          owner: await ask("Владелец плана"),
          participants: await ask("Автор и участники приёмки"),
          reviewDate: await ask("Следующий пересмотр YYYY-MM-DD"),
        }
      : undefined;
    const sections = {},
      stageFiles = {};
    for (const s of b.sections({ schema, type })) {
      if (s.id === "stages" || s.id === "checks") continue;
      const text = await ask(s.ru + (s.required ? " *" : ""));
      if (text) sections[s.id] = text.replaceAll("\\n", "\n");
    }
    const stages = [];
    let owner;
    do {
      const n = String(stages.length + 1).padStart(2, "0"),
        id = "ST-" + n;
      const title = await ask(id + " · Название");
      const deps = await ask(
        "Зависимости",
        stages.length && mode === "sequential" ? "ST-" + String(stages.length).padStart(2, "0") : "Нет",
      );
      stageFiles[id] = (await ask("Пути через запятую"))
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      if (assignment === "planned") {
        if (!owner || count === "multiple") owner = await ask("Исполнитель");
        (actors.owners ??= {})[id] = owner;
      }
      stages.push({ id, title, deps, size: "1", check: await ask("Проверка") });
    } while ((await ask("Ещё этап?", "нет")) === "да");
    Object.assign(sections, stageSections(stages, enterprise, delivery));
    const input = {
      name,
      slug,
      issue,
      scope,
      base,
      sections,
      stageFiles,
      composition,
      ...(passport && { passport }),
    };
    const result = await b.preview(input);
    if (result.status !== "READY") return result;
    showPreview(result);
    if (!result.canCreate && result.message) console.log(result.message);
    if (result.canCreate && (await ask("Сохранить набор?", "нет")) === "да") {
      const preset = { key: await ask("Имя набора"), composition };
      const review = await b.previewPreset(preset);
      if (review.status !== "READY") return review;
      console.log(JSON.stringify(review.preset, null, 2));
      if ((await ask("Подтвердить запись набора?", "нет")) === "да") {
        const saved = await b.savePreset({ ...preset, digest: review.digest });
        if (saved.status !== "READY") return saved;
        const refreshed = await b.preview(input);
        if (refreshed.status !== "READY" || !refreshed.canCreate) return refreshed;
        Object.assign(result, refreshed);
        showPreview(result);
      }
    }
    if (!result.canCreate || (await ask("Создать план?", "нет")) !== "да") return result;
    return b.create({ ...input, digest: result.digest });
  } catch (error) {
    if (error.name === "AbortError" && abort.signal.aborted) throw Error("Ввод прерван");
    throw error;
  } finally {
    rl.close();
  }
}
