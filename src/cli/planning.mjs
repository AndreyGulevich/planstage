import { createPlanStage } from "../index.js";
import { desktop as systemDesktop } from "../providers/codex-desktop.mjs";

const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const actions = ["preview", "create", "status", "reconcile", "cancel"];

async function readInput() {
  const chunks = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > 1048576) throw Error();
    chunks.push(chunk);
  }
  const input = JSON.parse(new TextDecoder("utf-8", {fatal:true}).decode(Buffer.concat(chunks)));
  if (!input || typeof input !== "object" || Array.isArray(input)) throw Error();
  return input;
}

/**
 * @param {string} root
 * @param {string[]} args
 * @param {boolean} json
 * @param {Pick<import("../index.js").PlanStageOptions, "desktop"|"registry"|"config"|"trusted"|"provider"|"hooks">} [options]
 */
export async function runPlanning(root, args, json, options = {}) {
  const [action, id] = args;
  const capabilities = action === "capabilities";
  if (!json || (capabilities ? args.length !== 1 : args.length !== 2 || !actions.includes(action) || !uuid.test(id)))
    throw Error("planstage planning capabilities --json | planning preview|create|status|reconcile|cancel REQUEST_ID --json");
  if ("authority" in options) throw Error("Параметр authority удалён");
  const {registry, config, trusted, provider, hooks} = options;
  let desktop;
  try {
    if (!capabilities) desktop = options.desktop ?? systemDesktop(root);
    let input;
    if (action === "preview" || action === "create") {
      try { input = await readInput(); }
      catch {
        if (action === "create") return {status:"BLOCKED", reasons:["INVALID_INPUT"]};
        // При ошибке чтения передаём отсутствие входа для отзыва предыдущего просмотра.
        input = undefined;
      }
    }
    const {planning} = createPlanStage({root, desktop, registry, config, trusted, provider, hooks});
    if (capabilities) return await planning.cliCapabilities();
    // Проверка полей кандидата принадлежит сервису. Даже отклонённый просмотр отзывает прежний digest.
    if (action === "preview") return await planning.previewCandidate(id, input);
    if (action === "create") return await planning.create(id, input);
    if (action === "reconcile") return await planning.reconcileCreation(id);
    return await planning[action](id);
  } catch {
    return {status:"UNKNOWN", reasons:["PLANNING_UNCERTAIN"]};
  } finally {
    desktop?.close?.();
  }
}
