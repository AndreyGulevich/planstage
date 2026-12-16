import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import {
  environment, installedCheckCommand, planningExecutable, probePlanningCli, rpc, trustedExecutable,
} from "./codex-rpc.mjs";

const exec = promisify(execFile);
async function run(path, args, cwd, signal) {
  const { stdout } = await exec(path, args, {
    cwd,
    signal,
    env: environment(),
    timeout: 15000,
    killSignal: "SIGKILL",
  });
  return stdout.trim();
}
const app = "/Applications/ChatGPT.app";
// Начальные ограничения thread/start не гарантируют права после открытия в Desktop.
export function systemMatrix() {
  return [
    { cli: "0.177.4", desktop: "26.1209.41427", permissions: "desktop-current",
      canOpen: true, canDiscuss: true, canImplement: true, canPlan: false },
  ];
}
const system = {
  executable: app + "/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex",
  async inspect(signal) {
    const handler = await run(
      "/usr/bin/osascript",
      [
        "-l",
        "JavaScript",
        "-e",
        'ObjC.import("AppKit"); $.NSWorkspace.sharedWorkspace.URLForApplicationToOpenURL($.NSURL.URLWithString("codex://threads/")).path.js',
      ],
      undefined,
      signal,
    );
    check(realpathSync(handler) === realpathSync(app), "CODEX_HANDLER");
    return run(
      "/usr/bin/plutil",
      ["-extract", "CFBundleShortVersionString", "raw", app + "/Contents/Info.plist"],
      undefined,
      signal,
    );
  },
  async open(url, signal) {
    await run("/usr/bin/open", [url], undefined, signal);
  },
  matrix: systemMatrix(),
};

function check(ok, code = "CODEX_PROTOCOL") {
  if (!ok) throw Error(code);
}
function string(value) {
  check(typeof value === "string" && value.trim().length > 0);
  return value;
}
function uuid(value) {
  check(/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(string(value)));
  return value;
}
const fields = {
  Thread: "cwd ephemeral status name",
  ThreadStartResponse: "sandbox approvalPolicy approvalsReviewer runtimeWorkspaceRoots",
  ThreadQueueAddParams: "clientUserMessageId input",
  ThreadQueueAddResponse: "queuedSubmission",
  QueuedSubmission: "id clientUserMessageId input",
  ThreadItemEntry: "turnId item",
  ThreadItem: "userMessage clientId agentMessage phase text",
  Turn: "completedAt status id",
  GetAccountResponse: "userId",
  ThreadItemsListParams: "turnId cursor",
  ThreadQueueListResponse: "data nextCursor",
  ThreadTurnsListResponse: "data nextCursor",
  ThreadItemsListResponse: "data nextCursor",
};
async function schema(path, signal) {
  const dir = await mkdtemp(join(tmpdir(), "planstage-schema-"));
  try {
    await run(path, ["app-server", "generate-ts", "--experimental", "--out", dir], dir, signal);
    const methods = await readFile(join(dir, "ClientRequest.ts"), "utf8");
    for (const method of [
      "account/read",
      "thread/start",
      "thread/name/set",
      "thread/read",
      "thread/queue/add",
      "thread/queue/list",
      "thread/turns/list",
      "thread/items/list",
    ])
      check(methods.includes(JSON.stringify(method)), "CODEX_SCHEMA");
    for (const [type, required] of Object.entries(fields)) {
      const file = await readFile(join(dir, "v2", type + ".ts"), "utf8");
      for (const field of required.split(" "))
        check(new RegExp("\\b" + field + "\\b").test(file), "CODEX_SCHEMA");
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function submission(q) {
  return { id: string(q.id), clientUserMessageId: string(q.clientUserMessageId) };
}
function turn({ id, status, completedAt }) {
  check(["completed", "interrupted", "failed", "inProgress"].includes(status));
  check(completedAt === null || (Number.isSafeInteger(completedAt) && completedAt > 0));
  return { id: uuid(id), status, completedAt };
}
function item({ type, clientId, text, phase }) {
  if (type === "userMessage") return { type, clientId: clientId === null ? null : string(clientId) };
  if (type === "agentMessage") {
    check(typeof text === "string" && [null, "commentary", "partial_answer", "final_answer"].includes(phase));
    return { type, phase, text };
  }
  string(type);
  return { type: "other" };
}
function permissions(result, root, write) {
  const policy = result.sandbox;
  check(
    result.cwd === root &&
      result.approvalPolicy === "on-request" &&
      result.approvalsReviewer === "user" &&
      result.runtimeWorkspaceRoots.every((path) => path === root) &&
      policy.networkAccess === false &&
      policy.type === (write ? "workspaceWrite" : "readOnly") &&
      (!write ||
        (policy.writableRoots.every((path) => path === root) &&
          policy.excludeTmpdirEnvVar === true &&
          policy.excludeSlashTmp === true)),
    "CODEX_PERMISSIONS",
  );
}

// Проверяем доступность нашей установки в этой копии. Точный снимок и политику
// сверяет planningAccess перед просмотром и каждым последующим действием.
async function planningAvailable(root) {
  try {
    const path = planningExecutable(root, installedCheckCommand(root));
    if (!path) return false;
    const reply = await probePlanningCli(path, root);
    return reply?.status === "READY" && reply.value?.protocol === 1 && reply.value.registryFormat === 3;
  } catch {
    return false;
  }
}

/** @returns {import("../application/codex-types.js").Desktop} */
export function desktop(root, installation = system) {
  root = realpathSync(root);
  const sessions = new Set();
  const controller = new AbortController();
  let active,
    closed = false;
  async function session(path, fn) {
    check(!closed, "CODEX_CLOSED");
    const client = rpc(path, root);
    sessions.add(client);
    try {
      const { codexHome } = await client.ready;
      const { userId } = await client.call("account/read", { refreshToken: false });
      check(typeof userId === "string" && userId.trim(), "CODEX_PROFILE");
      const hash = createHash("sha256")
        .update(JSON.stringify([realpathSync(codexHome), userId]))
        .digest("hex");
      return await fn(client.call, hash);
    } finally {
      try {
        await client.close();
      } finally {
        sessions.delete(client);
      }
    }
  }
  async function probe() {
    active = undefined;
    try {
      const path = trustedExecutable(installation.executable, root);
      const version = await run(path, ["--version"], root, controller.signal);
      const desktopVersion = await installation.inspect(controller.signal);
      const entry = installation.matrix.find(
        (x) => version === "codex-cli " + x.cli && desktopVersion === x.desktop,
      );
      check(entry, "CODEX_VERSION");
      await schema(path, controller.signal);
      const profileHash = await session(path, (_, hash) => hash);
      const canOpen = entry.canOpen === true;
      const canDiscuss = canOpen && entry.canDiscuss === true;
      const canImplement = canOpen && entry.canImplement === true;
      const reasons = canImplement && canDiscuss ? [] : ["CODEX_UNQUALIFIED"];
      active = { path, profileHash, canOpen, canDiscuss, canImplement };
      return { profileHash, canOpen, canDiscuss, canImplement, reasons,
        canPlan: entry.canPlan === true && canImplement && canDiscuss &&
          entry.permissions === "desktop-current" && await planningAvailable(root),
        ...(entry.permissions && { permissions: entry.permissions }) };
    } catch (error) {
      const reason = /^CODEX_[A-Z_]+$/.test(error.message) ? error.message : "CODEX_UNAVAILABLE";
      return { profileHash: "", canOpen: false, canDiscuss: false, canImplement: false, canPlan: false, reasons: [reason] };
    }
  }
  async function connected(fn) {
    const current = active;
    check(current, "CODEX_UNAVAILABLE");
    return session(current.path, (call, hash) => {
      check(current.profileHash === hash && active?.profileHash === hash, "CODEX_PROFILE");
      return fn(call, current);
    });
  }
  function thread(t, id) {
    check(uuid(t.id) === id && t.ephemeral === false);
    check(t.cwd === root, "CODEX_CWD");
    const type = t.status.type;
    check(["idle", "notLoaded", "active", "systemError"].includes(type));
    return { id, cwd: root, status: { type } };
  }
  async function metadata(call, id, name) {
    const { thread: t } = await call("thread/read", { threadId: uuid(id), includeTurns: false });
    const result = thread(t, id);
    if (name !== undefined) check(t.name === name, "CODEX_METADATA");
    return result;
  }
  async function persisted(call, id, name) {
    for (const wait of [0, 100, 250, 500, 1000]) {
      if (wait) await delay(wait);
      try {
        return await metadata(call, id, name);
      } catch (error) {
        if (wait === 1000 || !["CODEX_REJECTED", "CODEX_METADATA"].includes(error.message)) throw error;
      }
    }
  }
  async function create(name, intent) {
    const write = intent === "implement";
    check(write || intent === "discuss");
    check(string(name).length <= 256 && !/[\r\n]/.test(name));
    const saved = await connected(async (call, cap) => {
      check(write ? cap.canImplement : cap.canDiscuss, "CODEX_UNQUALIFIED");
      const result = await call("thread/start", {
        cwd: root,
        ephemeral: false,
        approvalPolicy: "on-request",
        approvalsReviewer: "user",
        sandbox: write ? "workspace-write" : "read-only",
        ...(write
          ? {
              config: {
                sandbox_workspace_write: {
                  exclude_slash_tmp: true,
                  exclude_tmpdir_env_var: true,
                  network_access: false,
                  writable_roots: [],
                },
              },
            }
          : {}),
      });
      const { id } = thread(result.thread, result.thread.id);
      permissions(result, root, write);
      await call("thread/name/set", { threadId: id, name });
      return persisted(call, id, name);
    });
    return connected((call) => persisted(call, saved.id, name));
  }
  function page(method, threadId, cursor, extra, parse) {
    return connected(async (call) => {
      if (cursor != null) string(cursor);
      const { data, nextCursor } = await call(method, {
        threadId: uuid(threadId),
        cursor,
        limit: 50,
        ...extra,
      });
      check(Array.isArray(data) && data.length <= 50);
      return { data: data.map(parse), nextCursor: nextCursor === null ? null : string(nextCursor) };
    });
  }
  return {
    get planningCommand() { return installedCheckCommand(root); },
    get checkCommand() { return installedCheckCommand(root); },
    probe,
    create,
    read: (id) => connected((call) => metadata(call, id)),
    async open(id) {
      check(active?.canOpen, "CODEX_UNQUALIFIED");
      await connected((call) => metadata(call, id));
      await installation.open("codex://threads/" + uuid(id), controller.signal);
    },
    async enqueue(threadId, clientUserMessageId, text) {
      uuid(clientUserMessageId);
      check(Buffer.byteLength(string(text)) <= 32768);
      return connected(async (call, cap) => {
        check(cap.canDiscuss || cap.canImplement, "CODEX_UNQUALIFIED");
        check((await metadata(call, threadId)).status.type === "idle", "CODEX_BUSY");
        const input = [{ type: "text", text, text_elements: [] }];
        const { queuedSubmission: q } = await call("thread/queue/add", {
          threadId,
          clientUserMessageId,
          input,
        });
        check(
          q.clientUserMessageId === clientUserMessageId &&
            q.input.length === 1 &&
            q.input[0].type === "text" &&
            q.input[0].text === text,
        );
        return { queueId: string(q.id) };
      });
    },
    async lookup(threadId, operationId) {
      const { observation } = await import("../application/codex-observe.mjs");
      const { view, queueId, turnId } = await observation(this,
        { phase: "sending", clientUserMessageId: operationId, linkId: threadId }, { linkId: threadId, threadId });
      // Неполное наблюдение может содержать частичный ID. Он не подтверждает доставку.
      if (view.reason || (!queueId && !turnId) || (queueId && turnId)) return { status: "UNKNOWN" };
      return queueId ? { status: "READY", queueId } : { status: "READY", turnId };
    },
    queue: (id, cursor) => page("thread/queue/list", id, cursor, {}, submission),
    turns: (id, cursor) =>
      page("thread/turns/list", id, cursor, { itemsView: "notLoaded", sortDirection: "desc" }, turn),
    async items(id, turnId, cursor) {
      return page("thread/items/list", id, cursor, { turnId: uuid(turnId) }, (entry) => {
        check(entry.turnId === turnId);
        return { turnId, item: item(entry.item) };
      });
    },
    close() {
      closed = true;
      controller.abort();
      for (const client of sessions) client.abort();
    },
  };
}
