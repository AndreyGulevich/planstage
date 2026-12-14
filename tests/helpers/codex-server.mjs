import { mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { randomUUID } from "node:crypto";

export function server(temp, cwd, fault = "") {
  const dir = mkdtempSync(join(temp, "codex-"));
  const executable = join(dir, "server.mjs");
  writeFileSync(executable, "#!" + process.execPath + "\n" + readFileSync(import.meta.filename, "utf8"), {
    mode: 0o700,
  });
  const opened = [],
    root = realpathSync(cwd);
  const id = randomUUID();
  writeFileSync(join(dir, "options"), JSON.stringify({ fault, id, root }));
  return {
    root,
    id,
    opened,
    installation: {
      executable,
      inspect: async () => (fault === "version" ? "future" : "1"),
      open: async (url) => {
        opened.push(url);
      },
      matrix: [{ cli: "1.0.0", desktop: "1", canOpen: true, canDiscuss: true, canImplement: true }],
    },
    calls: () =>
      readFileSync(join(dir, "calls"), "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line)),
  };
}

if (process.argv[1]?.endsWith("/server.mjs")) {
  const { appendFileSync, mkdirSync, existsSync } = await import("node:fs");
  const file = (name) => join(import.meta.dirname, name);
  const { id, fault, root } = JSON.parse(readFileSync(file("options")));
  if (process.argv[2] === "--version") {
    console.log("codex-cli 1.0.0");
  } else if (process.argv[3] === "generate-ts" && process.argv.includes("--experimental")) {
    const out = process.argv[process.argv.indexOf("--out") + 1];
    mkdirSync(join(out, "v2"));
    writeFileSync(
      join(out, "ClientRequest.ts"),
      [
        "account/read",
        "thread/start",
        "thread/name/set",
        "thread/read",
        "thread/queue/add",
        "thread/turns/list",
        "thread/items/list",
        fault === "schema" ? "" : "thread/queue/list",
      ]
        .map((x) => JSON.stringify(x))
        .join(" "),
    );
    for (const [type, fields] of Object.entries({
      Thread: "cwd ephemeral status name",
      ThreadStartResponse: "sandbox approvalPolicy approvalsReviewer runtimeWorkspaceRoots",
      ThreadQueueAddParams: "clientUserMessageId input",
      ThreadQueueAddResponse: "queuedSubmission",
      QueuedSubmission: fault === "missing-input" ? "id clientUserMessageId" : "id clientUserMessageId input",
      ThreadItemEntry: "turnId item",
      ThreadItem: "userMessage clientId agentMessage phase text",
      Turn: "completedAt status id",
      GetAccountResponse: "userId",
      ThreadItemsListParams: "turnId cursor",
      ThreadQueueListResponse: "data nextCursor",
      ThreadTurnsListResponse: "data nextCursor",
      ThreadItemsListResponse: "data nextCursor",
    }))
      writeFileSync(join(out, "v2", type + ".ts"), fields);
  } else {
    const thread = () => ({
      id,
      ephemeral: false,
      cwd: fault === "cwd" ? "/" : root,
      status: { type: "idle" },
      name: existsSync(file("name")) ? readFileSync(file("name"), "utf8") : null,
    });
    for await (const line of createInterface({ input: process.stdin })) {
      const request = JSON.parse(line);
      const { method, params } = request;
      appendFileSync(
        file("calls"),
        JSON.stringify({ ...request, pid: process.pid, args: process.argv.slice(2) }) + "\n",
      );
      if (method === "account/read") {
        if (fault === "permission") {
          console.log('{"id":123,"method":"requestApproval"}');
          continue;
        }
        if (fault === "oversize") {
          console.log(" ".repeat(4 * 1024 * 1024));
          continue;
        }
        if (fault === "inherited") {
          const { spawn } = await import("node:child_process");
          spawn(process.execPath, ["-e", "setTimeout(() => {}, 4000)"], {
            stdio: ["ignore", "inherit", "ignore"],
          }).unref();
          console.log("broken");
          continue;
        }
        if (fault === "invalid") {
          console.log("broken");
          continue;
        }
      }
      let result = {};
      switch (method) {
        case "initialize":
          result = { codexHome: import.meta.dirname };
          break;
        case "initialized":
          continue;
        case "account/read":
          result = { userId: fault === "profile" ? null : "alice" };
          break;
        case "thread/start":
          result = {
            thread: thread(),
            cwd: root,
            runtimeWorkspaceRoots: [root],
            approvalPolicy: "on-request",
            approvalsReviewer: "user",
            sandbox: {
              type:
                fault === "wide"
                  ? "dangerFullAccess"
                  : params.sandbox === "read-only"
                    ? "readOnly"
                    : "workspaceWrite",
              networkAccess: false,
              writableRoots: [root],
              excludeSlashTmp: true,
              excludeTmpdirEnvVar: true,
            },
          };
          break;
        case "thread/name/set":
          writeFileSync(file("name"), params.name);
          break;
        case "thread/read":
          result = { thread: thread() };
          if (fault === "late" && !existsSync(file("first"))) {
            writeFileSync(file("first"), "1");
            result.thread.name = null;
          }
          break;
        case "thread/queue/add":
          if (fault === "lost") process.exit(0);
          result = {
            queuedSubmission: {
              ...params,
              id: "q",
              clientUserMessageId: fault === "mismatch" ? "other" : params.clientUserMessageId,
            },
          };
          break;
        case "thread/queue/list":
          result = { data: [{ id: "q", clientUserMessageId: "x" }], nextCursor: "next" };
          break;
        case "thread/turns/list":
          result = { data: [{ id, status: "completed", completedAt: 1 }], nextCursor: null };
          break;
        case "thread/items/list":
          result = {
            data: [
              {
                turnId: fault === "turn" ? "wrong" : params.turnId,
                item: { type: "agentMessage", phase: "final_answer", text: "Ответ" },
              },
            ],
            nextCursor: null,
          };
          break;
        default:
          process.exit(1);
      }
      const message = Buffer.from(JSON.stringify({ id: request.id, result }) + "\n");
      const split = Math.max(1, message.indexOf("Ответ") + 1);
      process.stdout.write(message.subarray(0, split));
      await new Promise((resolve) => setImmediate(resolve));
      process.stdout.write(
        Buffer.concat([message.subarray(split), Buffer.from('{"method":"event","params":{}}\n')]),
      );
    }
  }
}
