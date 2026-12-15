import { createPlanStage } from "../index.js";
import { actorContext } from "../application/actor.mjs";
import { readBinding } from "../storage/git-registry.js";
import { actorId as validActor } from "../core/composition.js";
import { resolveProject } from "../config/resolve.js";
import { desktop as systemDesktop } from "../providers/codex-desktop.mjs";

const matches = (pattern) => (value) => typeof value === "string" && pattern.test(value);
const uuid = matches(/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i);
const planId = matches(/^PLAN-\d{8}-[A-Z0-9-]+$/);
const stageId = matches(/^ST-\d+(?:\.\d+)?$/);
const digest = matches(/^[a-f0-9]{64}$/);
const fields = (data, ...keys) => Object.keys(data).every((key) => keys.includes(key));
const subject = (data) => planId(data.plan) && (data.actor === undefined || validActor(data.actor));
const confirm = (data) => fields(data, "requestId", "digest") && uuid(data.requestId) && digest(data.digest);
const valid = new Map([
  ["codexCapabilities", (data) => fields(data)],
  ["codexHistory", (data) => fields(data, "plan", "actor") && subject(data)],
  ["codexOpen", (data) => fields(data, "linkId") && uuid(data.linkId)],
  ["codexSend", ({ acceptDesktopPermissions, ...input }) =>
    (acceptDesktopPermissions === undefined || acceptDesktopPermissions === true) && confirm(input)],
  ["codexDismiss", confirm],
  ["codexReconcile", (data) => fields(data, "plan", "actor", "requestId") && subject(data) && uuid(data.requestId)],
  [
    "codexPreview",
    (data) =>
      fields(data, "plan", "actor", "mode", "intent", "stage", "linkId", "newChat") &&
      subject(data) &&
      ["split", "single"].includes(data.mode) &&
      (data.intent === "discuss"
        ? data.stage === undefined
        : data.intent === "implement" && stageId(data.stage)) &&
      (data.newChat === undefined || typeof data.newChat === "boolean") &&
      (data.linkId === undefined || (uuid(data.linkId) && !data.newChat)),
  ],
  [
    "codexRefresh",
    ({ requestIds: ids, includeExcerpt, ...rest }) =>
      fields(rest) &&
      Array.isArray(ids) &&
      ids.length > 0 &&
      ids.length <= 20 &&
      ids.every(uuid) &&
      new Set(ids).size === ids.length &&
      (includeExcerpt === undefined || typeof includeExcerpt === "boolean") &&
      (!includeExcerpt || ids.length === 1),
  ],
]);
const unavailable = () => ({ status: "UNKNOWN", reasons: ["CODEX_UNAVAILABLE"] });

// У адаптера один активный профиль между probe и операцией.
// В одной сессии выполняем вызовы по очереди, во всём процессе — не более двух.
let free = 2;
const waiting = [];
async function limited(run) {
  if (free) free--;
  else await new Promise((resolve) => waiting.push(resolve));
  try {
    return await run();
  } finally {
    if (waiting.length) waiting.shift()();
    else free++;
  }
}

export function codexRoutes(root, desktop) {
  async function withBinding(run, watchActor = false) {
    try {
      const binding = JSON.stringify(readBinding(root));
      const selection = watchActor && actorContext({root,check() {
        if (settings !== JSON.stringify(resolveProject(root))) throw Error("INPUT_CHANGED");
      }});
      const current = () => {
        if (selection) selection.guardActor();
        return !closed && binding === JSON.stringify(readBinding(root));
      };
      const value = await run(current);
      return current() ? value : unavailable();
    } catch {
      return unavailable();
    }
  }
  function refresh(api, { requestIds, includeExcerpt }) {
    return withBinding(async (current) => {
      const value = [];
      for (const id of requestIds) {
        value.push(await api.refresh(id, includeExcerpt));
        if (!current()) return unavailable();
      }
      return value;
    }, true);
  }
  let service,
    settings,
    closed = false,
    tail = Promise.resolve();
  function invoke(run) {
    tail = tail.then(() =>
      limited(async () => {
        if (closed) return unavailable();
        try {
          const current = JSON.stringify(resolveProject(root));
          if (settings !== current) {
            service = createPlanStage({ root, desktop }).codex;
            settings = current;
          }
          return await run(service);
        } catch {
          service = settings = undefined;
          return unavailable();
        }
      }),
    );
    return tail;
  }

  return {
    close() {
      if (closed) return;
      closed = true;
      desktop.close?.();
    },
    async route(action, input, send) {
      if (!valid.has(action)) return send(404, {});
      if (!valid.get(action)(input)) return send(400, {});
      const handlers = {
        codexCapabilities: (api) => api.capabilities(),
        codexHistory: (api) => api.history(input.plan, input.actor),
        codexOpen: (api) => api.open(input.linkId),
        codexPreview: (api) => api.preview(input),
        // UNKNOWN оставляет клиенту возможность сверки уже поставленного поручения.
        codexSend: (api) => withBinding(() => api.send(input)),
        codexDismiss: (api) => api.dismiss(input),
        codexReconcile: (api) => api.reconcile(input),
      };
      if (action !== "codexRefresh") return send(200, await invoke(handlers[action]));
      const value = await invoke((api) => refresh(api, input));
      return send(200, { status: "READY", value: Array.isArray(value) ? value : input.requestIds.map(unavailable) });
    },
  };
}

export async function checkCodex(root, args, json) {
  if (!json || args.length !== 2 || args[0] !== "check" || !uuid(args[1]))
    throw Error("planstage codex check REQUEST_ID --json");
  let desktop;
  try {
    desktop = systemDesktop(root);
    return await limited(() => createPlanStage({ root, desktop }).codex.check(args[1]));
  } catch {
    return unavailable();
  } finally {
    desktop?.close?.();
  }
}
