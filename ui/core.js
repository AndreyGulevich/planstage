const $ = selector => document.querySelector(selector);
const dialog = $("dialog"), section = $("section"), notice = $("#notice");
let token = sessionStorage.getItem("coreSession"), en = sessionStorage.getItem("lang") === "en";
let page = "overview", view = "list", filter = "", busy = false;
let index, catalog, detail, plan, comparison, selectedId, preferences;
const t = (ru, english) => en ? english : ru;
const sections = {
  overview: ["Обзор","Overview","M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z"],
  mine: ["Моя работа","My work","M5 21v-2a7 5 0 0 1 14 0v2 M8 7a4 4 0 1 0 8 0a4 4 0 1 0-8 0"],
  plans: ["Планы","Plans","M5 3h10l4 4v14H5z M14 3v5h5 M9 12h6 M9 16h6"],
  work: ["Исполнение","Execution","M3 4h18v16H3z M8 8v7 M12 8v4 M16 8v9"],
  checks: ["Проверки","Checks","M3 6l2 2 4-5 M12 6h9 M3 17l2 2 4-5 M12 17h9"],
  acceptance: ["Приёмка","Acceptance","M3 12a9 9 0 1 0 18 0a9 9 0 1 0-18 0 M8 12l3 3 5-6"],
  history: ["История","History","M3 5v5h5 M3 10a9 9 0 1 1 1 7 M12 7v5l3 2"],
  requirements: ["Требования","Requirements","M5 5h14v16H5z M9 3h6v4H9z M9 12h6 M9 16h4"],
  review: ["Ревью","Review","M3 4h18v13H9l-6 4z M7 9h10 M7 13h7"],
  delivery: ["Поставка","Delivery","M3 7l9-4 9 4v10l-9 4-9-4z M3 7l9 4 9-4 M12 11v10"],
  catalog: ["Каталог","Catalog","M4 4h4v16H4z M11 4v16 M15 5l5 14"],
  settings: ["Настройки","Settings","M3 7h6m4 0h8M3 17h10m4 0h4 M9 5h4v4H9z M13 15h4v4h-4z"],
  diagnostics: ["Диагностика","Diagnostics","M2 12h5l3-9 4 18 3-9h5"],
};
const views = {
  list:["Список","List"], table:["Таблица","Table"], board:["Доска","Kanban"], graph:["Граф","Graph"],
  tree:["Дерево","Tree"], timeline:["Сроки","Timeline"], matrix:["Матрица","Matrix"],
  compare:["Сравнение","Compare"], markdown:["Markdown","Markdown"],
};
const labels = {
  create:["Создать план","Create plan"], propose:["Создать черновик","Create draft"], activate:["Активировать","Activate"],
  begin:["Начать","Start"],accept:["Приёмка","Acceptance"],complete:["Закрыть план","Complete plan"],
  verify:["Запустить проверки","Run checks"],archive:["В архив","Archive"],cancel:["Отменить план","Cancel plan"],
  release:["Освободить","Release"],revise:["Изменить план","Edit plan"],supersede:["Заменить","Supersede"],
  READY:["Разрешено","Ready"], BLOCKED:["Заблокировано","Blocked"], UNKNOWN:["Нет подтверждения","Unknown"],
  pending:["В очереди","Pending"], in_progress:["В работе","In progress"], partial:["Частично","Partial"], done:["Готово","Done"],
  delivered:["Поставлено","Delivered"], reverted:["Отменено","Reverted"],
  active:["Активен","Active"], blocked:["Приостановлен","Paused"], completed:["Закрыт","Completed"],
  draft:["Черновик","Draft"], cancelled:["Отменён","Cancelled"], archived:["В архиве","Archived"],
  task:["Задача","Task"], stage:["Этап","Stage"], group:["Группа","Group"],

};
const label = key => Object.hasOwn(labels,key) ? t(...labels[key]) : String(key);
const text = data => typeof data === "string" ? data : JSON.stringify(data,null,2);
function el(tag,css,...children) {
  const node = document.createElement(tag);
  if (css) node.className = css;
  for (const child of children.flat()) {
    if (child != null && child !== false) node.append(child instanceof Node ? child : text(child));
  }
  return node;
}
const row = (...items) => el("div","row",...items);
const between = (...items) => el("div","row between",...items);
const stack = (...items) => el("div","stack",...items);
const card = (...items) => el("div","stack card",...items);
const panel = (...items) => el("div","stack panel",...items);
const muted = (...items) => el("p","muted",...items);
const title = value => el("h2","",value);
const pre = value => el("pre","",text(value));
const code = value => el("code","",value);
const eyebrow = value => el("span","eyebrow",value);
const fold = (name,...body) => el("details","",el("summary","",name),...body);
const raw = data => fold(t("Данные API","API data"),pre(data));
function button(name,run,css="") {
  const b = el("button",css,name);
  b.type = "button";
  b.onclick = () => { if (!busy) run(); };
  return b;
}
function select(name,choices,value,change) {
  const node = el("select");
  node.setAttribute("aria-label",name);
  for (const [id,label] of choices) node.add(new Option(label,id,false,id === value));
  if (change) node.onchange = () => change(node.value);
  return node;
}
function field(name,value="",multi=false,required=true) {
  const input = el(multi?"textarea":"input");
  input.value = value;
  input.required = required;
  return el("label","",name,input);
}
function badge(status) {
  const style = ["done","completed","READY"].includes(status) ? "positive" :
    ["BLOCKED","blocked"].includes(status) ? "negative" : status === "UNKNOWN" ? "warning" :
    ["active","in_progress"].includes(status) ? "live" : "";
  return el("span","badge "+style,label(status));
}
const reasonTranslations={
  DEPENDENCY_PENDING:"The predecessor is unfinished.",DEPENDENCY_CONDITION:"The required result is unconfirmed.",
  DEPENDENCY_UNKNOWN:"A required dependency is unavailable.",CLAIM_REQUIRED:"A current assignment is required.",
  PERMISSION_DENIED:"Access denied.",STALE_CHANGE:"The OpenSpec change was edited. Review the current version."
};
const explanations={
  PERMISSION_DENIED:"Недостаточно прав для действия.",ACTION_DENIED:"Действие запрещено для этого участника.",
  CLAIM_REQUIRED:"Нужен резерв этого сеанса.",LEASE_REQUIRED:"Нет действующего резерва для этого сеанса.",
  PUBLICATION_PENDING:"Ожидается подтверждение публикации.",NO_WORK:"Нет доступных задач.",
  STALE_CHANGE:"Изменились материалы OpenSpec. Сверьте текущие файлы.",STALE_REVISION:"Нужен просмотр текущей редакции.",
  STALE_PREVIEW:"Просмотр устарел. Повторите его и проверьте разницу.",
  CRITERION_REQUIRED:"Нет подтверждения критерия.",APPROVAL_REQUIRED:"Требуется независимое согласование.",
  INPUT_CHANGED:"Входы проверки изменились. Выполните проверку повторно."
};
function verdict(result) {
  if (!result) return null;
  return el("div","stack compact",row(badge(result.status)),
    [...(result.reasons??[]),...(result.warnings??[])].map(r =>
      row(code(r.code),r.target && code(r.target),en&&Object.hasOwn(reasonTranslations,r.code)?reasonTranslations[r.code]:r.message!==r.code?r.message:!en&&Object.hasOwn(explanations,r.code)&&explanations[r.code],r.fix)));
}
function message(value,css="positive") {
  notice.className = css;
  notice.replaceChildren(value);
}
async function post(route,body) {
  const headers = {"Content-Type":"application/json"};
  if (token) headers.Authorization = "Bearer "+token;
  const response = await fetch("/api/"+route,{method:"POST",headers,body:JSON.stringify(body)});
  if (!response.ok) throw Error(response.status === 403 ?
    t("Нет доступа. Откройте новую ссылку из CLI.","Access denied. Open a new link from the CLI.") :
    t("Ошибка запроса ","Request failed ")+response.status);
  return response.json();
}
const api = (method,input) => post("core",{method,input});
const read = (action,params={}) => api("read",{action,...params});
async function run(work,operationId) {
  if (busy) return;
  busy = true;
  document.body.setAttribute("aria-busy","true");
  dialog.inert = true;
  $(".workspace").inert = $("aside").inert = true;
  try { await work(); }
  catch (error) {
    const hint = operationId ? t("Проверьте исход в диагностике. ","Check the outcome in Diagnostics. ")+operationId : "";
    const problem = stack(error.message,hint);
    if (dialog.open) dialog.querySelector("[role=alert]").replaceChildren(problem);
    else message(problem,"negative");
  } finally {
    busy = false;
    document.body.removeAttribute("aria-busy");
    dialog.inert = $(".workspace").inert = $("aside").inert = false;
    if (dialog.open) dialog.querySelector("h2")?.focus({preventScroll:true});
    else if (document.activeElement===document.body) $("main").focus({preventScroll:true});
  }
}
function navEntry(key) {
  const [ru,english,d] = sections[key];
  const icon = document.createElementNS("http://www.w3.org/2000/svg","svg");
  const path = document.createElementNS(icon.namespaceURI,"path");
  for (const [k,v] of Object.entries({width:18,height:18,viewBox:"0 0 24 24",stroke:"currentColor",
    fill:"none","stroke-width":1.7,"stroke-linejoin":"round","stroke-linecap":"round","aria-hidden":true})) icon.setAttribute(k,v);
  path.setAttribute("d",d);
  icon.append(path);
  const item = button(t(ru,english),()=>navigate(key));
  item.prepend(icon);
  if (key===page) item.setAttribute("aria-current","page");
  return item;
}
function modal(name,...body) {
  const heading=title(name);
  heading.id="modal-heading";
  heading.tabIndex=-1;
  const alert=el("div","negative");
  alert.setAttribute("role","alert");
  dialog.replaceChildren(between(heading,button(t("Закрыть","Close"),()=>dialog.close(),"flat")),stack(...body),alert);
  if (!dialog.open) dialog.showModal();
  dialog.scrollTop=0;
}
dialog.oncancel=event=>{ if (busy) event.preventDefault(); };
function formFor(submit,...fields) {
  const confirm=button(t("Просмотреть изменения","Preview changes"),()=>{},"primary");
  confirm.type="submit";
  const form=el("form","",...fields,el("div","row end actions",confirm));
  form.onsubmit=event=>{
    event.preventDefault();
    if (busy) return;
    try { submit(); }
    catch (error) { dialog.querySelector("[role=alert]").textContent=error.message; }
  };
  return form;
}

Object.assign(labels,{
  attach:["Подключить","Attach"],finish:["Завершить задачу","Finish task"],claim:["Зарезервировать","Claim"],
  renew:["Продлить","Renew"],progress:["Подтвердить прогресс","Confirm progress"],recover:["Сверить исход","Recover"],
  "prepare-graph":["Подготовить граф","Prepare graph"],continue:["Подготовка","Preparation"],history:sections.history,
  next:["Следующая задача","Next task"],checks:sections.checks,delivery:sections.delivery,compare:["Сравнить","Compare"],
  withdraw:["Отозвать публикацию","Withdraw publication"],policy:["Утвердить правила","Approve policy"],
  open:["Открыть чат","Open chat"],discuss:["Обсудить","Discuss"],execute:["Поручить задачу","Assign task"],
  plan:["Создать из чата","Propose from chat"],"bind-planning":["Связать чат","Bind chat"],
  apply:["Повторить запрос","Replay request"],unmanaged:["Не подключено","Unmanaged"],superseded:["Заменён","Superseded"]
});
let extra={},entries=[],unit;
const params=()=>({id:selectedId});
const current=()=>extra.context?.choice?.id;
const statusOf=id=>detail.progress?.[id]??"pending";
// Хеш всего файла меняется и после штатного finish. Сверяем полный
// состав, координаты и текст, включая ID в разметке. При расхождении
// ни одна текущая отметка не переносится на прежний граф.
function bindSourceTasks({materials,tasks}) {
  if(!materials?.length||!tasks) return tasks??materials??[];
  if(tasks.length!==materials.length) return null;
  const rows=new Map(tasks.map(task=>[JSON.stringify([task.sourcePath,task.line]),task]));
  const bound=[];
  for(const item of materials) {
    const key=JSON.stringify([item.sourcePath,item.line]);
    const row=rows.get(key);
    if(!row||row.taskFormat!==item.taskFormat||row.group!==item.group||row.description!==item.description) return null;
    rows.delete(key);
    bound.push({...row,unitId:item.unitId});
  }
  return bound;
}
const sourceTasks=()=>extra.boundTasks??[];
function changedTasks() {
  const box=panel(title(t("Требуется пересмотр","Revision required")),
    muted(t("Список OpenSpec изменился. Проверьте соответствие задач перед продолжением.",
      "The OpenSpec task list changed. Review the mapping before continuing.")),
    action("revise"),eyebrow(t("Текущий список OpenSpec","Current OpenSpec tasks")),
    ...detail.tasks.map(task=>card(pre(markdown(task)),muted(task.sourcePath+" · "+task.line))));
  box.dataset.currentTasks="";
  box.setAttribute("role","alert");
  return box;
}
const markdown=task=>"- ["+(task.done?"x":" ")+"] "+task.description;
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const stale=()=>({status:"UNKNOWN",reasons:[{code:"STALE_REVISION",
  message:t("Редакция изменилась. Обновите данные.","Revision changed. Refresh first.")}]});
async function load(id=selectedId) {
  notice.replaceChildren();
  const [list,config,settings]=await Promise.all([read("list"),read("catalog"),read("settings")]);
  index=list;catalog=config;preferences=settings;
  entries=[...list.plans??[],...list.changes??[],...list.history??[]];
  const selected=entries.find(p=>p.id===id)??entries.find(p=>p.status==="active")??entries[0];
  if(selected?.id!==selectedId) {unit=undefined;filter="";}
  selectedId=selected?.id;
  en=(sessionStorage.getItem("lang")??settings.config?.language)==="en";
  detail=selected&&await read("status",params());
  plan=detail?.plan;
  extra={boundTasks:detail&&bindSourceTasks(detail)};
  if(detail?.status==="READY"&&detail.managed) {
    const active=plan?.status==="active"&&!detail.pending.length&&extra.boundTasks!==null;
    const actions=["history","compare",...active?["context","registry","checks","delivery",...unit?["next"]:[]]:[],
      ...plan?.status==="draft"&&!detail.pending.length?["continue"]:[]];
    const rows=await Promise.all(actions.map(action=>read(action,{...params(),...action==="context"&&unit?{unit}:{}})));
    for(const [i,result] of rows.entries()) {
      extra[actions[i]]=result.stamp&&!same(result.stamp,detail.stamp)?stale():result;
    }
    const target=extra.context?.choice;
    // Начало новой попытки и завершение действующей имеют разные
    // основания. Просмотр finish не изменяет план и не запускает проверок.
    if(target&&!target.canClaim&&target.action!=="release"&&statusOf(target.id)==="in_progress")
      extra.finish=await api("preview",{action:"finish",id:selectedId,unit:target.id,expected:detail.stamp});
    const latest=await read("status",params());
    if(!same(detail,latest)) {extra={};detail=latest.status==="READY"?stale():latest;plan=undefined;}
  }
  comparison=extra.compare;
  if(page==="diagnostics") await diagnostics();
  render();
}
function navigate(key) {
  page=key;
  notice.replaceChildren();
  if(page==="diagnostics") return run(async()=>{await diagnostics();render();});
  render();
}
function render() {
  document.documentElement.lang=en?"en":"ru";
  $(".skip").textContent=t("К содержанию","Skip to content");
  const name=t(...sections[page]);
  document.title=name+" · PlanStage Core";
  $("nav").replaceChildren(...Object.keys(sections).map(navEntry));
  $("footer").replaceChildren(eyebrow("OpenSpec"),muted(preferences?.config?.project??"PlanStage"));
  $("header").replaceChildren(...entries.length?[select(t("Изменение","Change"),entries.map(p=>[p.id,p.id]),selectedId,
    id=>run(()=>load(id)))]:[],el("div","grow"),button(t("Обновить","Refresh"),()=>run(()=>load())),
    button(en?"RU":"EN",()=>{en=!en;sessionStorage.setItem("lang",en?"en":"ru");render();}),
    button(t("+ Новый план","+ New plan"),()=>edit("create"),"primary"));
  section.replaceChildren(between(el("h1","",name),detail&&row(code(selectedId),badge(plan?.status??detail.planStatus??
    (detail.managed===false?"unmanaged":detail.status)))));
  $("h1").id="page-heading";
  if(!index) return;
  if(index.status!=="READY") section.append(panel(verdict(index),raw(index)));
  if(page==="diagnostics") return renderDiagnostics();
  if(page==="settings") return section.append(panel(title(t("Правила проекта","Project rules")),code(".planstage/core.yaml"),
    verdict(preferences),pre(preferences.config),pre(preferences.policy),action("policy")),rules());
  if(page==="catalog") return operations();
  if(page==="plans") return changeList();
  if(!detail) return section.append(panel(title(t("Нет доступных изменений","No available changes")),action("propose")));
  if(detail.status!=="READY") return section.append(panel(verdict(detail),raw(detail),
    detail.stamp&&detail.nextActions.includes("revise")&&action("revise")));
  if(detail.pending?.length) section.append(recovery());
  if(extra.boundTasks===null) {
    section.append(changedTasks());
    if(["mine","overview","work"].includes(page)) {
      section.append(fold(t("Сохранённая редакция","Saved revision"),pre(detail.materials)));
      return;
    }
  }
  if(page==="overview") section.append(summary());
  if(["mine","overview","work"].includes(page)) {
    if(extra.context) section.append(nextAction());
    section.append(workspace());
    if(page==="overview") section.append(rules());
    return;
  }
  const cover=extra.checks;
  const actions={
    checks:()=>[cover&&verdict(cover.decision??cover),cover?.selection&&pre(cover.selection),cover?.coverage&&pre(cover.coverage),
      action("verify"),action("progress",current())],
    delivery:()=>[verdict(extra.delivery),pre(extra.delivery?.parts??detail.parts),pre(extra.delivery?.proof),recovery()],
    history:()=>[verdict(extra.history),...events().slice().reverse().map(e=>card(row(code(e.type),e.unit&&code(e.unit),e.actor),raw(e)))],
    acceptance:()=>[pre(detail.effective?.settings.acceptance),pre(detail.effective?.obligations.acceptance),
      ...events().filter(e=>e.type==="accept").map(e=>pre(e)),row(action("accept"),action("complete"))],
    requirements:()=>[pre(plan?.requirements??[]),pre(detail.deltas),pre(detail.waits),pre(cover?.coverage)],
    review:()=>[verdict(detail.scope?.admission),pre(detail.scope),compare(),action("revise")],
  };
  section.append(panel(title(name),...actions[page]()));
}
function events() {return extra.history?.events??[];}
function action(name,target,disabled=false,primary=false) {
  const b=button(label(name),()=>edit(name,target),primary?"primary":"");
  b.disabled=disabled||extra.boundTasks===null&&["activate","claim","begin","finish","progress","verify","accept","complete"].includes(name)||
    Boolean(detail?.pending?.length&&!detail.nextActions.includes(name)&&!["create","propose","policy"].includes(name));
  return b;
}
function rules() {
  const effective=detail?.effective;
  if(!effective) return muted(t("Правила не определены","No rules yet"));
  return panel(title(t("Источники правил","Rule sources")),verdict(detail.rules),
    ...Object.entries(effective.sources).filter(([key])=>key.startsWith("settings.")).map(([key,source])=>
      between(code(key),row(key.split(".").reduce((o,k)=>o?.[k],effective),badge(source)))),
    fold(t("Обязательные требования","Obligations"),pre(effective.obligations)));
}
function nextLinks() {
  return row(...detail.nextActions.map(key=>{
    const change=catalog.operations?.some(o=>o.id===key&&o.kind==="change");
    const link=change?action(key):button(label(key),()=>{
      if(key==="recover") return recover(detail.pending[0]);
      if(key==="apply") return retry();
      if(key==="continue") return modal(label(key),verdict(extra.continue),pre(extra.continue?.preparation));
      navigate(key==="next"?"mine":key);
    },"flat");
    link.dataset.next=key;
    return link;
  }));
}
function schemaLabel({source="",schema}) {
  const name=source.includes("node_modules/@fission-ai/openspec/")?t("Пакет OpenSpec","OpenSpec package"):
    source.includes("openspec/schemas/")?t("Проект","Project"):t("Источник схемы","Schema source");
  return name+" · "+schema+"/schema.yaml";
}
function summary() {
  const binding=detail.binding??detail.proof;
  const prep=extra.continue?.preparation??detail.preparation;
  const tasks=sourceTasks();
  const done=tasks.filter(x=>statusOf(x.unitId)==="done").length;
  const marked=detail.tasks?.filter(x=>x.done).length;
  const started=done||tasks.some(x=>statusOf(x.unitId)==="in_progress");
  const progress=el("progress");progress.max=tasks.length||1;progress.value=done;
  const axis=(key,value)=>stack(eyebrow(t(...sections[key])),badge(value??"UNKNOWN"));
  const checks=extra.checks?.decision;
  const receipt=detail.receipt;
  const currentAcceptance=events().filter(e=>e.type==="accept").at(-1);
  return stack(el("div","hero",panel(eyebrow("OpenSpec · "+(binding?.schema??"—")),title(plan?.title??selectedId),
    plan?.goal&&muted(plan.goal),binding&&fold(schemaLabel(binding),code(binding.source)),detail.stamp&&row(code("r"+detail.stamp.revision),
      code("v"+detail.stamp.stateVersion),code(detail.stamp.intent.slice(0,12))),
    between(t("Выполнено","Completed"),code(done+" / "+tasks.length)),progress,
    detail.tasks&&between(t("Отмечено в OpenSpec","Marked in OpenSpec"),code(marked+" / "+detail.tasks.length))),
    el("div","stack panel next",eyebrow(t("Дальше","Next")),nextLinks(),
      !detail.managed&&muted(t("Проверьте разницу перед подключением. Файл задач остаётся в OpenSpec.",
        "Review changes before attaching. OpenSpec keeps the task list.")),
      plan?.status==="draft"&&row(action("prepare-graph"),action("revise")),
      plan?.status==="active"&&row(action("revise"),action("verify"),action("complete")),
      receipt&&pre(receipt))),
    plan&&el("div","axes panel",stack(eyebrow(label("continue")),badge(prep?.complete?"READY":prep?"pending":"UNKNOWN")),
      axis("review",detail.scope?.admission?.status),axis("work",tasks.length&&done===tasks.length?"done":started?"in_progress":"pending"),
      axis("delivery",extra.delivery?.parts?.length?extra.delivery.status:extra.delivery?.status==="READY"?t("Не задана","None"):undefined),
      axis("checks",checks?.value?.total===0?t("Нет проверок","No checks"):checks?.status),
      axis("acceptance",receipt?"completed":currentAcceptance?t("Есть запись","Recorded"):undefined)),
    plan&&fold(t("Материалы и управление","Materials and controls"),pre(prep),raw(detail),
      row(action("cancel"),action("supersede"))));
}
function nextAction() {
  const q=extra.context;
  if(q.status!=="READY") return card(verdict(q),q.retry&&code(new Date(q.retry).toISOString()),unit&&
    button(t("Вернуться к очереди","Back to queue"),()=>run(async()=>{unit=undefined;await load();})));
  const {choice,context}=q,id=choice.id;
  const resume=context?.resume;
  const ready=resume?.status==="READY"&&context.action==="begin";
  const finishing=extra.finish?.status==="READY";
  const blocked=resume&&!ready&&!finishing;
  const finishDisabled=extra.finish?!finishing:!!blocked||choice.canClaim||!!choice.lease&&statusOf(id)!=="in_progress";
  const buttons=row(choice.canClaim&&action("claim",id,false,true),
    action("begin",id,!ready,ready),choice.lease&&action("renew",id),choice.lease&&action("release",id),
    action("finish",id,finishDisabled,finishing),
    button(t("Контекст","Context"),()=>modal(t("Контекст","Context"),pre(q))),
    button("Desktop",()=>desktop(id)));
  return panel(between(row(eyebrow(t("Моя работа","My work")),code(id),badge(statusOf(id))),unit&&
    button(t("Вернуться к очереди","Back to queue"),()=>run(async()=>{unit=undefined;await load();}))),
    context?.task?.description??detail.materials?.find(task=>task.unitId===id)?.description,
    choice.canClaim&&muted(t("Для начала нужен резерв текущего сеанса.","Claim this task before starting.")),blocked&&stack(title(t("Нужна сверка","Inspection required")),verdict(resume),
      button(t("Зафиксировать отказ и проверить освобождение","Record refusal and check release"),()=>edit("begin",id))),
    buttons,extra.finish&&finishDisabled&&verdict(extra.finish),fold(t("Причины выбора","Selection reasons"),pre(choice.reasons),pre(choice.excluded),pre(context?.attempts)));
}
function compare(match) {
  if(!comparison||comparison.status!=="READY")
    return comparison?verdict(comparison):muted(t("Нет предыдущей редакции","No prior revision"));
  const before=comparison.previous?.units??[],after=plan.units;
  const ids=new Set([...after,...before].map(u=>u.id));
  const rows=[];
  for(const id of ids) {
    const old=before.find(u=>u.id===id),current=after.find(u=>u.id===id);
    const task=sourceTasks().find(item=>item.unitId===id);
    if(match&&!match([current,old,task])) continue;
    const change=!comparison.previous?t("Исходная редакция","First revision"):!old?t("Добавлено","Added"):
      !current?t("Удалено","Removed"):same(old,current)?t("Без изменений","Unchanged"):t("Изменено","Changed");
    rows.push(card(between(code(id),muted(change)),task?.description,
      el("div","split",stack(eyebrow(t("До","Before")),pre(old??"—")),stack(eyebrow(t("После","After")),pre(current??"—")))));
  }
  return stack(...rows,!match&&fold(t("История пересмотра","Revision history"),
    pre(comparison.invalidated),pre(comparison.history),raw(comparison)));
}
function dependencyGraph(units,unitCard) {
  const targets=new Map();
  const queue=extra.next??extra.context;
  const excluded=queue?.choice?.excluded??queue?.reasons??[];
  const edges=[];
  function link(from,d) {
    const id=d.id??d;
    const condition=d.condition??detail.effective?.settings.execution.dependency??"done";
    const text=from+" → "+id+" ("+condition+")";
    const outside=!units.some(u=>u.id===id);
    const blocked=excluded.filter(r=>r.unit===from&&(r.target===id||r.message===id));
    const explanation=blocked.map(r=>r.code).join(", ");
    const boundary=outside?t("Вне выборки","Outside filter"):"";
    edges.push(el("li","",text," ",explanation," ",boundary));
    const jump=button(t("Перейти к предшественнику ","Go to predecessor ")+id,()=>targets.get(id).focus(),"predecessor");
    return row(code(text),outside?muted(boundary):jump,explanation&&code(explanation));
  }
  const cards=units.map(u=>{
    const current=unitCard(u);
    current.tabIndex=-1;
    targets.set(u.id,current);
    const reasons=queue?.choice?.id===u.id?queue.choice.reasons:excluded.filter(r=>r.unit===u.id);
    return el("div","edge",current,...(u.dependsOn??[]).map(d=>link(u.id,d)),
      ...reasons.map(r=>row(code(r.code),r.message)));
  });
  return stack(...cards,edges.length>0&&fold(t("Связи текстом","Dependencies as text"),el("ul","",...edges)));
}
function workspace() {
  const picker=select(t("Представление","View"),Object.entries(views).map(([k,v])=>[k,t(...v)]),view,v=>{view=v;render();});
  const search=field(t("Фильтр","Filter"),filter,false,false);
  const target=stack();
  target.dataset.units="";
  const tasks=sourceTasks();
  const task=u=>tasks.find(x=>x.unitId===u.id);
  const holders=extra.registry?.registry?.entries??[];
  const held=u=>holders.find(h=>h.scope.members.includes(u.id));
  const selectUnit=id=>button(id,()=>run(async()=>{unit=id;page="mine";await load();}),"flat");
  const assignments=u=>row(muted(t("Предпочтение","Preference")),code(u.assignee??"—"),
    muted(t("Резерв","Lease")),held(u)?code(held(u).actor+" · "+new Date(held(u).expiresAt).toLocaleString()):
      extra.registry?.status==="READY"?muted("—"):badge("UNKNOWN"));
  const unitCard=u=>card(between(row(selectUnit(u.id),badge(u.kind)),badge(statusOf(u.id))),
    task(u)?.description??u.title,u.criterion&&muted(u.criterion),assignments(u),
    task(u)&&muted(task(u).sourcePath+" · "+task(u).line),raw(u));
  function display() {
    const match=value=>text(value).toLowerCase().includes(filter.toLowerCase());
    const units=plan?.units?.filter(u=>match([u,task(u)]))??[];
    if(!plan) return target.replaceChildren(...tasks.filter(match).map(x=>card(
      view==="markdown"?pre(markdown(x)):row(code(x.done?"[x]":"[ ]"),x.description),muted(x.sourcePath+" · "+x.line))));
    if(view==="board") return target.replaceChildren(el("div","board",...["pending","in_progress","done"].map(k=>
      el("div","stack lane",title(label(k)),...units.filter(u=>statusOf(u.id)===k).map(unitCard)))));
    if(view==="graph") return target.replaceChildren(dependencyGraph(units,unitCard));
    if(view==="tree") {
      const branch=u=>el("div","stack branch",unitCard(u),...units.filter(x=>x.parent===u.id).map(branch));
      return target.replaceChildren(...units.filter(u=>!units.some(p=>p.id===u.parent)).map(branch));
    }
    if(view==="compare") return target.replaceChildren(compare(match));
    if(view==="markdown") return target.replaceChildren(...units.map(task).filter(Boolean)
      .map(item=>pre(detail.tasks?markdown(item):"- "+item.description)));
    if(view==="timeline") return target.replaceChildren(...events().filter(e=>!e.unit||units.some(u=>u.id===e.unit))
      .map(e=>card(row(code(e.type),code(e.unit??selectedId),e.actor),raw(e))));
    if(["table","matrix"].includes(view)) {
      const matrix=view==="matrix";
      const other=matrix?[t("Требования","Requirements"),t("Проверки","Checks")]:[t("Состояние","State"),t("Исполнитель","Actor")];
      return target.replaceChildren(el("div","scroll",el("table","",el("thead","",el("tr","",...["ID",t("Задача","Task"),...other].map(k=>el("th","",k)))),
        el("tbody","",...units.map(u=>el("tr","",el("td","",selectUnit(u.id)),el("td","",task(u)?.description??u.title),
          el("td","",matrix?plan.requirements?.filter(r=>r.units?.includes(u.id)).map(r=>r.id).join(", "):badge(statusOf(u.id))),
          el("td","",matrix?plan.checks?.filter(c=>c.unit===u.id).map(c=>c.id).join(", "):assignments(u))))))));
    }
    target.replaceChildren(...units.map(unitCard));
  }
  search.control.oninput=()=>{filter=search.control.value;display();};
  display();
  return panel(between(title(t("Задачи","Tasks")),picker),search,target);
}

function changeList() {
  const keyword=field(t("Искать по материалам","Search materials"),"",false,false);
  const hits=stack();
  const search=button(t("Искать","Search"),()=>run(async()=>{
    const result=await read("explore",{query:keyword.control.value});
    hits.replaceChildren(verdict(result),...result.items?.map(r=>card(code(r.path),pre(r)))??[],pre(result.unavailable));
  }));
  section.append(panel(keyword,search,hits,...entries.map(p=>card(between(button(p.id,()=>run(async()=>{
    page="overview";await load(p.id);
  })),badge(p.status??"unmanaged")),raw(p))),...index.skipped?.map(p=>muted(p.path+" · "+p.code))??[]));
}
function operations() {
  section.append(panel(...(catalog.operations??[]).map(op=>card(between(code(op.id),
    button(label(op.id),()=>edit(op.id))),muted(op.parameters.filter(p=>!p.when).map(p=>p.name+(p.required?"":"?")).join(", ")),raw(op))),
    button(t("Установить навык","Install skill"),()=>run(async()=>{
      const list=await api("tools",{tool:"clients",mode:"list"});
      const fields=list.clients?.map(c=>check(c.id+" · "+c.path))??[];
      modal(t("Клиенты","Clients"),verdict(list),formFor(()=>preview({tool:"clients",mode:"preview",
        clients:list.clients.filter((_,i)=>fields[i].control.checked).map(c=>c.id)},"tools"),...fields));
    })),button("Desktop",()=>desktop(current()))));
}
async function diagnostics() {
  const [doctor,extensions,pending]=await Promise.all([read("doctor"),api("tools",{tool:"extensions",mode:"validate"}),
    api("tools",{tool:"desktop",mode:"pending"})]);
  Object.assign(extra,{doctor,extensions,pending});
}
function renderDiagnostics() {
  section.append(panel(title("OpenSpec"),verdict(extra.doctor),pre(index.skipped),raw(extra.doctor),
    title(t("Расширения","Extensions")),verdict(extra.extensions),raw(extra.extensions)),
    panel(title(t("Незавершённые операции","Pending operations")),recovery(),
      ...extra.pending?.pending?.map(r=>row(code(r.operationId),button("Desktop",()=>preview({operationId:r.operationId},"recoverDesktop"))))??[],
      button(t("Сверить резерв","Reconcile lease"),()=>run(async()=>{
        const result=await api("resumeLease",{});
        await load();
        modal(t("Резерв","Lease"),verdict(result),raw(result));
      })),detail&&raw(detail)));
}
function recovery() {
  if(!detail?.pending?.length) return muted(t("Нет незавершённых операций","No pending operations"));
  return panel(...detail.pending.map(p=>stack(title(p.action==="complete"?t("Ожидание публикации","Waiting for publication"):
    t("Незавершённая операция","Pending operation")),code(p.operationId),p.reference&&code(p.reference),pre(p),
    detail.retryHint&&muted(detail.retryHint),detail.nextActions.includes("apply")?button(label("apply"),retry):
      row(button(label("recover"),()=>recover(p),"primary"),
        ...detail.nextActions.filter(k=>k!=="recover").map(k=>action(k)),p.action==="complete"&&
          button(label("withdraw"),()=>preview({id:selectedId,action:"withdraw",expected:p.expected,
            operationId:p.operationId,originalDigest:p.digest}))))));
}
// В памяти вкладки остаются только подтверждённые запросы локальных
// операций. Подстановка требует совпадения обоих ключей в журнале Core.
const retryKey=({operationId,digest})=>"coreRetry/"+operationId+"/"+digest;
function retry() {
  const pending=detail.pending[0];
  const saved=sessionStorage.getItem(retryKey(pending));
  if(saved) {
    const request=JSON.parse(saved);
    if(request.id===selectedId&&request.operationId===pending.operationId&&request.digest===pending.digest)
      return confirm(request,"apply",request);
  }
  const input=field(t("Исходный подтверждённый запрос (JSON)","Original confirmed request (JSON)"),"",true);
  modal(label("apply"),formFor(()=>{
    const request=JSON.parse(input.control.value);
    if(request.id!==selectedId||!detail.pending.some(p=>p.operationId===request.operationId&&p.digest===request.digest))
      throw Error("OPERATION_CONFLICT");
    confirm(request,"apply",request);
  },input));
}
function recover(input) {
  if(input.phase==="preparing") return retry();
  confirm(input,"recover",input);
}

const fieldNames={
  id:["ID изменения","Change ID"],title:["Название","Title"],goal:["Цель","Goal"],unit:["ID задачи","Task ID"],
  graph:["Граф (JSON)","Graph (JSON)"],subject:["Предмет (JSON)","Subject (JSON)"],mode:["Режим","Mode"],
  replacement:["Замена","Replacement"],reason:["Причина","Reason"],schema:["Схема","Schema"],preset:["Пресет","Preset"],
  generation:["Поколение","Generation"],query:["Поиск","Query"],expectedVersion:["Версия проекта","Project version"],
  mapping:["Соответствия (JSON)","Mapping (JSON)"],exclusions:["Исключения (JSON)","Exclusions (JSON)"],
  request:["Запрос (JSON)","Request (JSON)"],focus:["Область","Focus"],expected:["Версия (JSON)","Stamp (JSON)"]
};
function edit(name,target) {
  const op=catalog.operations.find(o=>o.id===name);
  const creation=["create","propose"].includes(name);
  const input=op.kind==="recovery"?{}:{action:name};
  const fields=[];
  const controls=[];
  const pending=detail?.pending?.find(p=>p.stage==="published");
  const values={id:creation?"":selectedId,unit:target??unit??current(),expected:pending?.expected??detail?.stamp,
    expectedVersion:preferences.policy?.version,graph:name==="revise"?detail?.effective?.graph:undefined};
  for(const param of op.parameters.filter(p=>!p.when)) {
    const key=param.name,value=values[key];
    if(value!==undefined&&["expected","id","unit","expectedVersion"].includes(key)&&value!=="") {
      input[key]=value;
      continue;
    }
    const labelText=fieldNames[key]?t(...fieldNames[key]):key;
    const json=["graph","mapping","exclusions","subject","request","expected"].includes(key);
    const element=param.values?el("label","",labelText,select(labelText,["",...param.values].map(v=>[v,v||"—"]),"")):
      field(labelText,value===undefined?"":text(value),json,param.required);
    controls.push(element);
    fields.push(()=>{
      const val=element.control.value.trim();
      return val?{[key]:json?JSON.parse(val):["expectedVersion","generation"].includes(key)?Number(val):val}:{};
    });
  }
  if(name==="verify"&&plan) {
    const [mode,focus]=controls;
    const suggestions=el("datalist");
    suggestions.id="verify-units";
    focus.control.setAttribute("list",suggestions.id);
    mode.control.onchange=()=>{
      const scope=mode.control.value;
      const bounded=["stage","focused"].includes(scope);
      focus.control.value="";
      focus.control.required=bounded;
      focus.hidden=!bounded;
      suggestions.replaceChildren(...plan.units.filter(u=>scope!=="stage"||u.kind==="stage").map(u=>new Option(u.id,u.id)));
    };
    mode.control.onchange();
    controls.push(suggestions);
  }
  const submit=()=>{
    const request=Object.assign({},input,...fields.map(f=>f()));
    if(op.kind==="read") return run(async()=>{
      const result=await api("read",request);
      modal(label(name),verdict(result),pre(result));
    });
    if(op.kind==="recovery") return recover(request);
    preview(request);
  };
  if(!controls.length||name==="activate"&&page!=="catalog") return submit();
  modal(label(name),input.id&&code(input.id),formFor(submit,...controls));
}
function preview(input,method="preview") {
  run(async()=>{
    const view=await api(method,input);
    if(view.status!=="READY"||!view.digest) return failureView(view);
    if(method==="preview"&&input.action==="attach") {
      const current=await read("status",params());
      if(!same(detail,current)) return failureView(stale());
    }
    const {operationId,digest,confirmation}=view;
    const request={...input,operationId,digest,...confirmation&&{confirmation}};
    if(input.tool==="clients") delete request.operationId;
    if(method==="tools") request.mode="apply";
    confirm(request,method==="preview"?"apply":method,view);
  });
}
function observations(result) {
  return result.observations?.filter(o=>o.kind==="check").map(o=>row(code(o.check),o.report?.observed))??[];
}
function failureView(result) {
  const content=stack(verdict(result),...observations(result),result.operationId&&code(result.operationId),result.queue&&verdict(result.queue),
    result.queue?.choice&&row(t("В очереди","Queue"),code(result.queue.choice.id),badge(result.queue.choice.action)),raw(result));
  if(!dialog.open) modal(t("Проверьте условия","Check requirements"));
  dialog.querySelector("[role=alert]").replaceChildren(content);
}
function check(name) {
  const box=el("input");
  box.type="checkbox";
  return el("label","check",box,name);
}
function confirm(request,method,view) {
  const heading=label(request.intent??request.action??method);
  if(!dialog.open) modal(heading);
  const form=dialog.querySelector("form");
  if(form) form.hidden=true;
  const prompts=[];
  const agreements={};
  if(view.permissions==="desktop-current"&&request.intent!=="open")
    agreements.acceptDesktopPermissions=[t("Разрешаю текущие права Desktop","Allow current Desktop permissions"),true];
  if(view.designDigest) agreements.acceptDesign=[t("Подтверждаю замысел","Confirm design"),view.designDigest];
  if(view.textDigest) agreements.acceptText=[t("Подтверждаю точный текст","Confirm exact text"),view.textDigest];
  const submit=button(t("Подтвердить","Confirm"),()=>run(async()=>{
    const payload={...request};
    for(const [key,[,value]] of Object.entries(agreements)) payload[key]=value;
    const local=method==="apply"&&["create","attach","propose","prepare-graph","revise","activate"].includes(payload.action);
    if(local) sessionStorage.setItem(retryKey(payload),JSON.stringify(payload));
    let result;
    try {result=await api(method,payload);}
    catch(error) {
      back();
      failureView({status:"UNKNOWN",reasons:[{code:"OUTCOME_UNKNOWN",message:error.message}],operationId:request.operationId,request});
      return;
    }
    if(result.status!=="READY") {
      back();
      failureView(local?{...result,request:payload}:result);
      if(local) {
        await load(payload.id);
        if(selectedId===payload.id&&detail?.status==="READY"&&!detail.pending?.some(p=>retryKey(p)===retryKey(payload)))
          sessionStorage.removeItem(retryKey(payload));
      }
      if(result.cleanup||result.queue) {
        unit=undefined;
        await load();
      }
      return;
    }
    if(local) sessionStorage.removeItem(retryKey(payload));
    dialog.close();
    dialog.replaceChildren();
    if(["release","finish"].includes(result.action)) unit=undefined;
    const stamp=result.stamp??request.expected;
    const id=request.id??stamp?.id??selectedId;
    await load(id);
    // В списке уже может остаться только другой план или новое
    // поколение того же изменения. Не переносим туда ответ записи.
    if(detail?.status!=="READY"||detail.id!==id||stamp&&
      ["project","store","id","generation"].some(key=>stamp[key]!==detail.stamp?.[key]))
      return message(t("Операция выполнена.","Operation completed."));
    message(stack(row(badge(result.status),code(result.operationId??request.operationId??"")),
      ...observations(result),
      result.release&&verdict(result.release),raw(result)));
  },request.operationId),"primary");
  function validate() {submit.disabled=prompts.some(p=>!p.control.checked);}
  for(const [name] of Object.values(agreements)) {
    const item=check(name);item.control.onchange=validate;prompts.push(item);
  }
  validate();
  function back() {
    if(form) form.hidden=false;
    body.remove();
  }
  const body=stack(request.operationId&&code(request.operationId),...view.diff?.map(d=>stack(title(d.path),
    el("div","split",stack(eyebrow(t("До","Before")),pre(d.before??"—")),stack(eyebrow(t("После","After")),pre(d.after??"—")))))??[],
    view.text&&pre(view.text),view.decision&&verdict(view.decision),view.decision&&pre(view.decision),
    view.schemaChange&&stack(title(t("Смена схемы OpenSpec","OpenSpec schema change")),
      el("div","split",stack(eyebrow(t("До","Before")),pre(view.schemaChange.before)),
        stack(eyebrow(t("После","After")),pre(view.schemaChange.after)))),
    view.context&&pre(view.context),view.selected&&pre(view.selected),view.bundle&&pre(view.bundle),view.files&&pre(view.files),
    pre(request),raw(view),...prompts,
    el("div","row end actions",form&&button(t("Исправить","Edit"),back),submit));
  dialog.querySelector("[role=alert]").replaceChildren();
  dialog.querySelector("[role=alert]").before(body);
  dialog.scrollTop=0;
}
function desktop(id) {
  run(async()=>{
    const info=await api("tools",{tool:"desktop",mode:"inspect"});
    const context=[t("Только обсуждение. Изменять файлы нельзя.","Discussion only. No edits."),selectedId,id,detail?.stamp?.intent,
      extra.context?.context?.task?.description].filter(Boolean).join("\n");
    const thread=field(t("ID чата","Thread ID"));
    const send=(intent)=>{
      if(!thread.control.reportValidity()) return;
      const request={tool:"desktop",mode:"preview",thread:thread.control.value.trim(),intent};
      if(intent==="plan") {
        const name=field(t("ID изменения","Change ID"));
        const candidate=field(t("Кандидат (JSON)","Candidate (JSON)"),"",true);
        return modal(label(intent),formFor(()=>preview({...request,id:name.control.value,candidate:JSON.parse(candidate.control.value)},"tools"),
          name,candidate));
      }
      preview(intent==="bind-planning"?request:{...request,id:selectedId,...id&&{unit:id}},"tools");
    };
    modal("Desktop",verdict(info),pre(context),button(t("Скопировать контекст","Copy context"),()=>run(()=>navigator.clipboard.writeText(context))),
      thread,...["open","discuss","execute","bind-planning","plan"].map(key=>{
        const capability=info.capabilities?.[key==="bind-planning"?"plan":key];
        const control=button(label(key),()=>send(key));
        control.disabled=!capability?.available||key==="execute"&&!id;
        return row(control,...capability?.reasons?.map(r=>code(r.code))??[]);
      }));
  });
}
render();
message(t("Загрузка проекта…","Loading project…"),"live");
run(async()=>{
  const key=location.hash.slice(1);
  window.history.replaceState(null,"",location.pathname);
  if (key && key!=="content") {
    token=(await post("session",{key})).token;
    for(const k of Object.keys(sessionStorage)) if(k.startsWith("coreRetry/")) sessionStorage.removeItem(k);
    sessionStorage.setItem("coreSession",token);
  }
  await load();
});
