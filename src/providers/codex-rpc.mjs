import { spawn } from "node:child_process";
import { accessSync, constants, realpathSync, statSync } from "node:fs";
import { delimiter, isAbsolute, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ownBin = fileURLToPath(new URL("../../bin/planstage.mjs", import.meta.url));
function executable(path) {
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile() ? realpathSync(path) : undefined;
  } catch {
    return undefined;
  }
}

export function installedCheckCommand(root) {
  const local = "./node_modules/planstage/bin/planstage.mjs";
  if (executable(join(root, local)) === ownBin) return local;
  // Первая исполняемая команда определяет результат поиска. Чужую не пропускаем.
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    if (!isAbsolute(dir)) return;
    const path = executable(join(dir, "planstage"));
    if (path) return path === ownBin ? "planstage" : undefined;
  }
}

export function trustedExecutable(executable, cwd) {
  if (!isAbsolute(executable)) throw Error("CODEX_EXECUTABLE");
  const path = realpathSync(executable);
  const local = relative(realpathSync(cwd), path);
  if (!local.startsWith(".." + sep)) throw Error("CODEX_EXECUTABLE");
  return path;
}

// Keep the user's Codex credentials and preferences, never search the project for tools.
export function environment() {
  const { HOME, USER, CODEX_HOME, LANG, TMPDIR } = process.env;
  return { HOME, USER, CODEX_HOME, LANG, TMPDIR, PATH: "/usr/bin:/bin:/usr/sbin:/sbin" };
}

export function rpc(executable, cwd) {
  const child = spawn(trustedExecutable(executable, cwd), ["app-server"], {
    cwd,
    env: environment(),
    stdio: ["pipe", "pipe", "ignore"],
  });
  const pending = new Map();
  let nextId = 0,
    stopped = false;
  const exited = new Promise((resolve) => child.once("close", resolve));

  function stop() {
    stopped = true;
    for (const entry of pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(Error("CODEX_RPC"));
    }
    pending.clear();
  }
  function abort() {
    stop();
    child.stdin.destroy();
    child.stdout.destroy();
    child.kill("SIGKILL");
  }
  async function close() {
    stop();
    child.stdin.end();
    // A descendant can inherit stdout and delay "close" past the server's exit.
    let timer;
    const deadline = new Promise((_, reject) => {
      timer = setTimeout(() => {
        abort();
        reject(Error("CODEX_RPC"));
      }, 1000);
    });
    try {
      await Promise.race([exited, deadline]);
    } finally {
      clearTimeout(timer);
    }
  }
  child.on("error", abort);
  child.stdin.on("error", abort);
  child.stdout.on("error", abort);
  child.stdout.on("end", () => {
    if (!stopped) abort();
  });
  child.on("close", stop);

  function receive(message) {
    if (typeof message?.method === "string" && !("id" in message)) return;
    const entry = pending.get(message?.id);
    if (!entry || "method" in message || Object.hasOwn(message, "error") === Object.hasOwn(message, "result")) throw Error();
    clearTimeout(entry.timer);
    pending.delete(message.id);
    if ("error" in message) entry.reject(Error("CODEX_REJECTED"));
    else entry.resolve(message.result);
  }
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let chunks = [],
    size = 0;
  child.stdout.on("data", (buffer) => {
    try {
      while (buffer.length && !stopped) {
        const end = buffer.indexOf(10);
        const part = end === -1 ? buffer : buffer.subarray(0, end);
        size += part.length;
        if (size > 4 * 1024 * 1024) throw Error();
        chunks.push(part);
        if (end === -1) return;
        receive(JSON.parse(decoder.decode(Buffer.concat(chunks, size))));
        chunks = [];
        size = 0;
        buffer = buffer.subarray(end + 1);
      }
    } catch {
      abort();
    }
  });

  function send(method, params) {
    return new Promise((resolve, reject) => {
      if (stopped) throw Error("CODEX_RPC");
      const id = ++nextId;
      const line = JSON.stringify({ id, method, params }) + "\n";
      pending.set(id, { resolve, reject, timer: setTimeout(abort, 15000) });
      child.stdin.write(line);
    });
  }
  const ready = send("initialize", {
    clientInfo: { name: "planstage", version: "1" },
    capabilities: { experimentalApi: true },
  }).then((info) => {
    if (stopped) throw Error("CODEX_RPC");
    child.stdin.write('{"method":"initialized"}\n');
    return info;
  });
  ready.catch(abort);
  return {
    ready,
    call: async (method, params) => {
      await ready;
      return send(method, params);
    },
    close,
    abort,
  };
}
