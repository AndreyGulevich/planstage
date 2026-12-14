import { createInterface } from "node:readline";
import { createPlanStage, version } from "planstage";

// Корень выбирает запускающий процесс. Клиент передаёт только идентификаторы.
const root = process.cwd();
const protocolVersion = "2025-06-18";
const id = { type: "string", pattern: "^PLAN-[0-9]{8}-[A-Z0-9-]+$" };
const stage = { type: "string", pattern: "^ST-[0-9]+(\\.[0-9]+)?$" };
const revision = { type: "string", pattern: "^[a-f0-9]{64}$" };
function tool(name, description, properties, required) {
  return { name, description, annotations: { readOnlyHint: true },
    inputSchema: { type: "object", properties, required, additionalProperties: false } };
}
const tools = [
  tool("list", "Активные планы проекта", {}, []),
  tool("status", "Состояние плана", { id }, ["id"]),
  tool("context", "Контекст этапа", { id, stage, revision }, ["id", "stage"]),
  tool("next", "Следующее действие по плану", { id }, ["id"]),
];

function read(name, { id, stage, revision }) {
  const api = createPlanStage({ root });
  if (name === "list") return { plans: api.list() };
  if (name === "status") return api.status(id);
  if (name === "next") return api.next(id);
  if (api.profile.family === "enterprise") return api.context(id, stage, { revision });
  const doc = api.locate(id);
  if (revision && revision !== doc.revision) throw Error();
  const result = api.stage(id, stage);
  if (api.locate(id).revision !== doc.revision) throw Error();
  return result;
}

const object = value => value !== null && typeof value === "object" && !Array.isArray(value);
const error = (code, message) => ({ error: { code, message } });
const invalid = () => error(-32602, "Проверьте параметры запроса");
let state = "start";
async function handle({ method, params = {} }) {
  if (!object(params)) return invalid();
  if (method === "ping") return { result: {} };
  if (method === "initialize" && state === "start") {
    if (typeof params.protocolVersion !== "string" || !object(params.clientInfo) || !object(params.capabilities)) return invalid();
    state = "initializing";
    return { result: { protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "planstage-read", version } } };
  }
  if (state !== "ready") return error(-32002, "Завершите инициализацию");
  if (method === "tools/list") return { result: { tools } };
  if (method !== "tools/call") return error(-32601, "Неизвестный метод");
  const schema = tools.find(t => t.name === params.name)?.inputSchema;
  const args = params.arguments ?? {};
  if (!schema || !object(args) || schema.required.some(k => !Object.hasOwn(args, k))) return invalid();
  for (const [k, v] of Object.entries(args)) {
    if (!Object.hasOwn(schema.properties, k) || typeof v !== "string" ||
        !new RegExp(schema.properties[k].pattern).test(v)) return invalid();
  }
  try {
    const data = await read(params.name, args);
    return { result: { content: [{ type: "text", text: JSON.stringify(data) }], structuredContent: data } };
  } catch {
    return { result: { isError: true, content: [{ type: "text", text: "Не удалось прочитать данные проекта. Повторите чтение." }] } };
  }
}

async function rpc(line) {
  let request;
  try { request = JSON.parse(line); } catch { return { id: null, ...error(-32700, "Некорректный JSON") }; }
  if (request?.jsonrpc !== "2.0" || typeof request.method !== "string")
    return { id: null, ...error(-32600, "Некорректный запрос") };
  if (!Object.hasOwn(request, "id")) {
    if (request.method === "notifications/initialized" && state === "initializing") state = "ready";
    return;
  }
  if (!["string", "number"].includes(typeof request.id)) return { id: null, ...invalid() };
  return { id: request.id, ...await handle(request) };
}
for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
  const reply = await rpc(line);
  if (reply) console.log(JSON.stringify({ jsonrpc: "2.0", ...reply }));
}
