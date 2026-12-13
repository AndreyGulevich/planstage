import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPlanStage, initProject, revision as sha } from "../../dist/index.js";

export function fixture(t, type = "local") {
  const root = mkdtempSync(join(tmpdir(), "accept-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", args, { cwd: root, encoding:"utf8" }).trim();
  git("init", "-q", "-b", "main");
  const commit = () => git("-c", "user.name=Test", "-c", "user.email=t@example.invalid", "commit", "-qm", "test", "--allow-empty");
  commit();
  commit();
  const project = "https://git.example.test/team/project";
  git("remote", "add", "origin", project);
  const init = { schema:"lightweight", agents:[], provider:type };
  initProject(root, { ...init, revision:initProject(root, { ...init, dryRun:true }).revision });
  const put = (p,b) => writeFileSync(join(root,p), b);
  const get = p => existsSync(join(root,p)) ? readFileSync(join(root,p),"utf8") : null;
  const provider = { type, project, run:1, async inspect(request) {
    if (get(".git/agent-plan.lock")) throw Error("Lock held");
    return { ...request, projectId:1, title:"test", start:request.base, source:"stage",
      approver:1, run:this.run, token:"NEVER" };
  }};
  const remote = ["gitlab","github"].includes(type);
  const api = createPlanStage({ root, provider:remote ? provider : undefined });
  const {id,path} = api.create({ name:"Test", issue:"TEST-1", slug:"test", base:"main" });
  const input = git("rev-parse","HEAD");
  const cell = { local:input, manual:"-", github:"#7", gitlab:"!7" }[type];
  const status = remote ? "Merged" : type === "manual" ? "Accepted" : "Committed";
  const stage = "| ST-01 | test | Нет | 1 | 0 | 1 | " + cell + " | " + status + " |";
  const sections = ["goal", "scope", stage, "| CHECK-01 | test | Passed |"];
  const body = get(path).replace(/^## .*$/gm,h => h + "\n\n" + sections.shift());
  put(path,body);
  put("test.log","LOG_SECRET");
  put("link.md","[Test](" + path + ")");
  const revision = sha(body);
  const record = { plan:id, stage:"ST-01", check:"CHECK-01", author:"Test", limitations:[], name:"Test", reason:"checked",
    source:type === "local" ? "commit" : type, revision, input:type === "manual" ? revision : input,
    result:"passed", log:"test.log", digest:sha("LOG_SECRET") };
  const request = { number:7, target:"main", head:"a".repeat(40), base:input, merged:input };
  const evidence = { records:[record], ...(remote && { [type === "github" ? "pullRequests" : "mergeRequests"]:{"ST-01":request} }) };
  put("proof.json",JSON.stringify(evidence));
  const options = { reason:"Проверено", revision, evidence:"proof.json", dryRun:true };
  return { root, git, commit, id, path, get, put, body, stage, api, provider, record, evidence, options };
}
