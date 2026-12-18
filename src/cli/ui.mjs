import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { once } from "node:events";
import { createPlanStage } from "../index.js";
import { createCoreClient } from "../application/core-client.mjs";
import { client } from "./core.mjs";
import { readBinding } from "../storage/git-registry.js";
import { sensitive } from "../application/codex-access.mjs";
import { marker } from "../storage/git-files.mjs";
import { resolveProject } from "../config/resolve.js";
import { normalizeBrief, renderPrompt } from "../application/planning-input.mjs";
import { migrationReport } from "../application/builder.mjs";

const secret = () => randomBytes(32).toString("hex");
const assets = new Map([
  ["/", "text/html"],
  ["/stages.mjs", "text/javascript"],
  ["/codex.js", "text/javascript"],
  ["/planning.js", "text/javascript"],
  ["/workspace.js", "text/javascript"],
  ["/app.js", "text/javascript"],
  ["/style.css", "text/css"],
]);
const coreAssets = new Map([["/core.html","text/html"],["/core.css","text/css"],["/core.js","text/javascript"]]);
const actions = new Set(["catalog", "sections", "preview", "create", "previewPreset", "savePreset"]);
/**
 * @param {string} root
 * @param {Pick<import("../index.js").PlanStageOptions, "desktop"|"registry"|"config"|"trusted"|"provider"|"hooks"> & {core?:object}} [options]
 */
export async function startUI(root, options = {}) {
  const { desktop, registry, config, trusted, provider, hooks } = options;
  const core=options.core && createCoreClient(client(root,{desktop,...options.core}));
  const files=core?coreAssets:assets;
  const settings = { root, desktop, registry, config, trusted, provider, hooks };
  if ("authority" in options) throw Error("Параметр authority удалён");
  const codex = !core && desktop && (await import("./codex.mjs")).codexRoutes(settings);
  let key = secret(),
    localChoice,
    token,
    host;
  const server = createServer({ requestTimeout: 15000, headersTimeout: 10000 }, async (req, res) => {
    const send = (status, value) => {
      res.writeHead(status);
      res.end(JSON.stringify(value));
    };
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
    );
    try {
      if (req.headers.host !== host) return send(403, {});
      if (req.method === "GET" && files.has(req.url)) {
        const asset = req.url === "/" ? "/index.html" : req.url;
        const file = readFileSync(
          new URL(asset === "/stages.mjs" ? "./stages.mjs" : "../../ui" + asset, import.meta.url),
        );
        res.setHeader("Content-Type", files.get(req.url) + "; charset=utf-8");
        return res.end(file);
      }
      if (req.method !== "POST" || !req.url.startsWith("/api/")) return send(404, {});
      if (req.headers.origin !== "http://" + host || req.headers["content-type"] !== "application/json")
        return send(403, {});
      const action = req.url.slice(5);
      if (action !== "session" && (!token || req.headers.authorization !== "Bearer " + token))
        return send(403, {});
      let size = 0;
      const chunks = [];
      for await (const part of req) {
        size += part.length;
        if (size > 1048576) return send(413, {});
        chunks.push(part);
      }
      const input = JSON.parse(new TextDecoder("utf-8", {fatal:true}).decode(Buffer.concat(chunks)));
      if (!input || typeof input !== "object" || Array.isArray(input)) return send(400, {});
      if (action === "session") {
        if (!key || input.key !== key) return send(403, {});
        key = null;
        token = secret();
        return send(200, codex ? { token, codex: true } : { token });
      }
      if (core) {
        if (action!=="core") return send(404,{});
        const {method,input:request}=input;
        if (!["read","preview","apply","recover","tools","recoverDesktop","resumeLease"].includes(method) || !request ||
            typeof request!=="object" || Array.isArray(request)) return send(400,{});
        return send(200,await core[method](request));
      }
      if (action === "planningText") {
        // Для копирования достаточно локальных правил. Не опрашиваем Desktop или внешний реестр.
        const { builder } = createPlanStage({root, config, trusted, provider, hooks});
        try {
          const brief = normalizeBrief(root, await builder.catalog(), input);
          return send(200, {text:renderPrompt(brief)});
        } catch (error) {
          const codes = ["PROMPT_TOO_LARGE","INVALID_CONSTRAINTS","INVALID_MATERIALS","SENSITIVE_CONTEXT"];
          return send(400, {code:codes.includes(error.message) ? error.message : "INVALID_BRIEF"});
        }
      }
      if (codex && (action.startsWith("codex") || action.startsWith("planning")))
        return await codex.route(action, input, send);
      if (action === "migration") return send(200, await migrationReport(root));
      if (["overview", "detail", "work", "actorOptions", "selectActor"].includes(action)) {
        const fields = {
          overview: [],
          detail: ["id"],
          work: ["actor"],
          actorOptions: [],
          selectActor: ["actor"],
        }[action];
        if (Object.keys(input).some((key) => !fields.includes(key))) return send(400, {});
        const { workspace } = createPlanStage(settings);
        const local = !marker(root);
        const scope = local && JSON.stringify(resolveProject(root,config,trusted));
        if (!local || localChoice?.scope !== scope) localChoice = undefined;
        const actor = action === "work" && input.actor === undefined ? localChoice?.actor : input[fields[0]];
        const result = await workspace[action](actor);
        if (local && action === "selectActor") localChoice = { scope, actor: result.actor };
        if (localChoice && action === "actorOptions" && result.source === "local")
          Object.assign(result,{actor:localChoice.actor,source:"explicit"});
        return send(200, result);
      }
      if (!actions.has(action)) return send(404, {});
      const api = createPlanStage(settings);
      if (action === "catalog") {
        const catalog = await api.builder.catalog();
        const project = catalog.registry.state === "connected" && readBinding(root)?.project;
        return send(200, project && !sensitive(project) ? {...catalog, project} : catalog);
      }
      return send(200, await api.builder[action](input));
    } catch (error) {
      return send(400, {
        message: error.field
          ? "Проверьте поле " + error.field
          : "Проверьте настройки проекта и входные данные",
      });
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  host = "127.0.0.1:" + server.address().port;
  return {
    url: "http://" + host + (core?"/core.html#":"/#") + key,
    close: () => {
      key = null;
      token = null;
      server.close();
      server.closeAllConnections();
      codex?.close?.();
      core?.close();
    },
  };
}
