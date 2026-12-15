import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { ready } from "../helpers/managed.mjs";
import { planningFixture } from "../helpers/planning.mjs";
import { scenario } from "../helpers/scenario.mjs";

const skill = name => readFileSync(join(import.meta.dirname,"../../skills",name,"SKILL.md"),"utf8");

test("дизайн и редакция требуют разных ответов",async()=>{
  const text=skill("planning");
  assert.match(text,/^name: planstage-planning$/m);
  assert.match(skill("plan"),/planstage-planning/);
  const headings=[...text.matchAll(/^## (.+)$/gm)].map(([,title])=>title);
  assert.deepEqual(headings,["Inspect the project","Agree on the design","Prepare one draft","Preview and review",
    "Agree on the exact revision","Create once","Recover a lost reply","Check the result","Later checks"]);
  assert.match(text,/separate reply.*design/);
  assert.match(text,/explicit reply.*digest/);
  assert.match(text,/planning cancel "\$requestId" --json/);
  const recovery=text.split("## Recover a lost reply")[1].split("## Check the result")[0];
  assert.deepEqual([...recovery.matchAll(/^planstage (.+)$/gm)].map(([,args])=>args),
    ['planning status "$requestId" --json','planning reconcile "$requestId" --json']);
  assert.doesNotMatch(recovery,/--operation-id|planning create/);
  for (const action of ["preview","create"]) assert.ok(text.includes(`| planstage planning ${action} "$requestId" --json`));
  const payload=JSON.parse(text.match(/```json\n([\s\S]+?)\n```/)[1]);
  assert.deepEqual(payload.constraints,{version:1});
  assert.equal(payload.candidate.issue,"Без внешней задачи");
  assert.match(text,/Ask for a number only when required/);
  const {api,desktop,brief}=await planningFixture();
  const {planning}=api;
  brief.materials=[{kind:"text",value:"На паузе должно остаться 12 с"}];
  const {requestId,digest}=ready(await planning.preview({...brief,constraints:payload.constraints})).value;
  ready(await planning.send({requestId,digest,acceptDesktopPermissions:true}));
  desktop.match();
  const view=ready(await planning.previewCandidate(requestId,payload)).value;
  assert.equal(view.canCreate,true,JSON.stringify(view.restrictions));
  assert.ok(view.text.includes("Связь — "+payload.candidate.issue));
  const created=ready(await planning.create(requestId,{...payload,digest:view.digest})).value;
  assert.equal(created.revision,view.revision);
  assert.equal(api.locate(created.id).text,view.text);
});

test("ревью кандидата не запускает проверку реализации",()=>{
  const [before,later]=skill("planning").split("## Later checks");
  assert.doesNotMatch(before,/verify-change/);
  assert.match(before,/independent reviewer.*read-only/);
  assert.match(before,/all.*files/);
  assert.match(before,/canCreate=false/);
  for (const name of ["review.plan","review.stage","acceptance.automated","acceptance.manual","hooks.verifyChecks",
    "planstage-verify-change","CHECK_EVIDENCE_REQUIRED"]) assert.ok(later.includes(name),name);
  for (const name of ["implement","complete"]) {
    const instructions=skill(name);
    assert.ok(instructions.includes("planstage-verify-change"));
    assert.ok(instructions.includes("full plan ID"));
  }
  assert.match(skill("review"),/verified list of authors/);
  assert.match(skill("verify-change"),/read-only/);
});

test("сверка всего плана после двух исполняемых этапов и актуальность отчёта",async()=>{
  const {api,id,data,save,git}=await scenario(2);
  data.stages+="\n| ST-03 | Раздел | Нет | 0 | 0 | 0 | - | Group |\n| ST-04 | Снят | Нет | 0 | 0 | 0 | - | Retired |";
  save();
  assert.deepEqual(api.model(id).plan.stages.map(s=>s.status),["Committed","Pending","Group","Retired"]);
  const first=await api.verifyChange(id);
  assert.deepEqual(first.completeness,{completed:1,total:2});
  git("-c","user.name=Test","-c","user.email=t@example.invalid","commit","-qm","Second","--allow-empty");
  data.stages=data.stages.replace("- | Pending",git("rev-parse","HEAD")+" | Committed");
  data.checks=data.checks.replace("Pending","Passed");
  save();
  const last=await api.verifyChange(id);
  assert.deepEqual(last.completeness,{completed:2,total:2});
  assert.match(skill("implement"),/When all executable stages.*exclude Group and Retired.*recommend running.*planstage-verify-change.*full plan ID/);
  const instructions=skill("planning");
  for (const report of [first,last]) {
    assert.equal(report.id,id);
    const {completed,total}=report.completeness;
    const row=instructions.split("\n").find(line=>line.startsWith(`| ${completed}/${total} |`));
    if (report===first) assert.match(row,/continue.*no final review/);
    else assert.ok(row.replace("FULL_ID",id).includes(`planstage-verify-change ${id}`));
  }
  const complete=skill("complete");
  assert.match(complete,/remind.*current plan revision and implementation.*not yet been reviewed/);
  assert.match(complete,/current report.*unresolved findings and verification gaps.*optional/);
  assert.notEqual(first.revision,last.revision);
  assert.notEqual(first.head,last.head);
  assert.equal(last.revision,api.locate(id).revision);
  assert.equal(last.head,git("rev-parse","HEAD"));
  assert.match(instructions,/missing or stale.*remind/);
  assert.match(instructions,/current report.*findings.*gaps/);
});
