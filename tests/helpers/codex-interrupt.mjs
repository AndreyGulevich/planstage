// Runs only as a worker of codex-run in a fresh temporary Git project.
import { randomUUID } from "node:crypto";
import { appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createPlanStage } from "../../dist/index.js";

const [root, plan, point] = process.argv.slice(2);
const file = (name) => join(root, ".git", name);
function stop(at) {
  if (point === at) process.exit(77);
}
const effect = (name) => appendFileSync(file("events"), name + "\n");
const desktop = {
  checkCommand: "planstage",
  async probe() {
    return { profileHash: "a".repeat(64), canOpen: true, canDiscuss: true, canImplement: true, reasons: [] };
  },
  async create() {
    stop("before-create");
    effect("create");
    stop("after-create");
    return { id: randomUUID(), cwd: root };
  },
  async read(id) {
    stop("thread-saved");
    return { id, cwd: root, status: { type: "idle" } };
  },
  async open() {
    stop("before-open");
    effect("open");
    stop("after-open");
  },
  async turns() {
    return { data: [], nextCursor: null };
  },
  async enqueue() {
    stop("before-enqueue");
    effect("enqueue");
    stop("after-enqueue");
    return { queueId: randomUUID() };
  },
};
const { codex, managed } = createPlanStage({ root, desktop });
const claim = managed.claim;
managed.claim = async (input) => {
  stop("before-claim");
  const result = await claim(input);
  if (result.status !== "READY") throw Error(JSON.stringify(result));
  effect("claim");
  stop("after-claim");
  return result;
};
const preview = await codex.preview({ plan, mode: "split", actor: "alice", stage: "ST-01", intent: "implement" });
if (point === "race" && preview.status !== "READY") process.exit(2);
const { requestId, digest } = preview.value;
if (point !== "race") writeFileSync(file("events"), "");
writeFileSync(file("confirmation"), JSON.stringify({ requestId, digest }));
const result = await codex.send({ requestId, digest });
if (point === "race") process.exit(result.value?.phase === "queued" ? 0 : 2);
if (result.value?.phase === "queued") stop("queue-saved");
throw Error(JSON.stringify(result));
