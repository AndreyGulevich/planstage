import { createPlanStage } from "../index.js";
import { readBinding } from "../storage/git-registry.js";
import { uiAuthority, validActor } from "../application/authority.js";
import { resolveProject } from "../config/resolve.js";
import { desktop as systemDesktop } from "../providers/codex-desktop.mjs";

const matches = (pattern) => (value) => typeof value === "string" && pattern.test(value);
const uuid = matches(/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i);
const planId = matches(/^PLAN-\d{8}-[A-Z0-9-]+$/);
const stageId = matches(/^ST-\d+(?:\.\d+)?$/);
const digest = matches(/^[a-f0-9]{64}$/);
const fields = (data, ...keys) => Object.keys(data).every((key) => keys.includes(key));
const subject = (data) => planId(data.plan) && validActor(data.actor);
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

export function codexRoutes(root, desktop, provider) {
  // invoke сериализует вызовы в одной сессии. После смены личности скрываем
  // результат всей операции, даже если исходный пользователь уже вернулся.
  let identity;
  const authority = uiAuthority(provider && {
    verify: (request) => provider.verify(request),
    async currentActor(request) {
      let actor;
      try {
        actor = await provider.currentActor?.(request);
      } finally {
        if (identity && (!actor || identity.project !== request.project || identity.actor !== actor))
          identity.changed = true;
      }
      return identity?.changed ? null : actor;
    },
  });
  async function withIdentity(run) {
    try {
      const binding = readBinding(root);
      if (binding?.mode === "verified") {
        const { project } = binding;
        const actor = await authority?.currentActor({ project });
        if (!validActor(actor)) return unavailable();
        identity = { project, actor, changed: false };
      }
      const current = () => !closed && !identity?.changed &&
        JSON.stringify(binding) === JSON.stringify(readBinding(root));
      const value = await run(current);
      if (identity && identity.actor !== await authority.currentActor({ project: identity.project }))
        return unavailable();
      return current() ? value : unavailable();
    } catch {
      return unavailable();
    } finally {
      identity = undefined;
    }
  }
  function refresh(api, { requestIds, includeExcerpt }) {
    return withIdentity(async (current) => {
      const value = [];
      for (const id of requestIds) {
        value.push(await api.refresh(id, includeExcerpt));
        if (!current()) return unavailable();
      }
      return value;
    });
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
            service = createPlanStage({ root, desktop, authority }).codex;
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
        codexSend: (api) => withIdentity(() => api.send(input)),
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
