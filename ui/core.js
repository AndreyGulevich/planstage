const $ = selector => document.querySelector(selector);
const dialog = $("dialog"), section = $("section"), notice = $("#notice");
let token = sessionStorage.getItem("coreSession"), en = sessionStorage.getItem("lang") === "en";
let page = "overview", view = "list", filter = "", expanded = false, busy = false;
let index, catalog, detail, plan, previous, selectedId;
const mobile = matchMedia("(max-width:760px)");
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
  begin:["Начать","Start"], finish:["Завершить","Finish"], block:["Приостановить","Block"], resume:["Возобновить","Resume"],
  review:["Отзыв","Review"], accept:["Приёмка","Acceptance"], complete:["Закрыть план","Complete plan"],
  verify:["Запустить проверки","Run checks"], deliver:["Подтвердить поставку","Confirm delivery"],
  archive:["В архив","Archive"], restore:["Восстановить","Restore"], cancel:["Отменить план","Cancel plan"],
  reopen:["Открыть заново","Reopen"], retire:["Снять с исполнения","Retire"], revert:["Связать откат","Link revert"],
  layout:["Формат хранения","Layout"], transfer:["Передать владение","Transfer ownership"],
  claim:["Взять себе","Claim"], assign:["Назначить","Assign"], release:["Освободить","Release"],
  sync:["Синхронизировать","Sync"], revise:["Изменить план","Edit plan"],
  supersede:["Заменить","Supersede"], "follow-up":["Продолжение","Follow-up"],
  READY:["Разрешено","Ready"], BLOCKED:["Заблокировано","Blocked"], UNKNOWN:["Нет подтверждения","Unknown"],
  pending:["В очереди","Pending"], in_progress:["В работе","In progress"], partial:["Частично","Partial"], done:["Готово","Done"],
  active:["Активен","Active"], blocked:["Приостановлен","Paused"], completed:["Закрыт","Completed"],
  draft:["Черновик","Draft"], cancelled:["Отменён","Cancelled"], archived:["В архиве","Archived"],
  task:["Задача","Task"], stage:["Этап","Stage"], group:["Группа","Group"],
  approved:["Одобрить","Approve"], rejected:["Отклонить","Reject"], recover:["Восстановление","Recovery"],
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
function verdict(result) {
  if (!result) return null;
  return el("div","stack compact",row(badge(result.status)),
    [...(result.reasons??[]),...(result.warnings??[])].map(r =>
      row(code(r.code),r.target && code(r.target),r.message !== r.code && r.message,r.fix)));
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
async function load(id=selectedId) {
  const [list,config] = await Promise.all([read("list"),read("catalog")]);
  const selected = list.plans?.find(p => p.id===id) ?? list.plans?.find(p=>p.status==="active") ?? list.plans?.[0];
  const status = selected && await read("status",{id:selected.id});
  if (status?.plan?.id===plan?.id && detail?.revisions?.files!==status?.revisions?.files) previous=plan;
  if (status?.plan?.id!==plan?.id) previous=undefined;
  index = list;
  selectedId = selected?.id;
  catalog = config;
  detail = status;
  plan = status?.plan;
  render();
}
function navigate(key) {
  page = key;
  filter = "";
  notice.replaceChildren();
  render();
  $("main").focus();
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
function render() {
  document.documentElement.lang = en?"en":"ru";
  $(".skip").textContent=t("К содержанию","Skip to content");
  const keys=Object.keys(sections);
  const name=t(...sections[page]);
  document.title=name+" · PlanStage Core";
  if (mobile.matches) {
    $("nav").replaceChildren(fold(t("Разделы","Sections")+" · "+name,...keys.map(navEntry)));
  } else {
    const more=fold(t("Дополнительно","More"),...keys.slice(7).map(navEntry));
    more.open=expanded||keys.indexOf(page)>=7;
    more.ontoggle=()=>{ expanded=more.open; };
    $("nav").replaceChildren(...keys.slice(0,7).map(navEntry),more);
  }
  const version=t("Экспериментальная версия","Experimental build");
  $("footer").replaceChildren(eyebrow(version),muted(index?.project));
  const controls=[];
  if (index?.plans?.length) controls.push(select(t("План","Plan"),index.plans.map(p=>[p.id,p.title+" · "+p.id]),
    selectedId,id=>run(async()=>{filter="";await load(id);})));
  controls.push(el("div","grow",mobile.matches?muted(version):null),
    button(t("Обновить","Refresh"),()=>run(async()=>{notice.replaceChildren();await load();})),
    button(en?"RU":"EN",()=>{en=!en;sessionStorage.setItem("lang",en?"en":"ru");render();}));
  if (catalog?.actions?.includes("create")) controls.push(button(t("+ Новый план","+ New plan"),()=>create(),"primary"));
  $("header").replaceChildren(...controls);
  const heading = between(el("h1","",name),plan&&row(code(plan.id),badge(plan.status)));
  section.replaceChildren(heading);
  if (!index) return;
  if (index.status!=="READY") section.append(panel(verdict(index),raw(index)));
  if (index.pending?.length && page!=="diagnostics")
    section.append(card(between(t("Есть незавершённые операции","Unfinished operations"),button(t(...sections.diagnostics),()=>navigate("diagnostics")))));
  if (page==="plans") return section.append(plans());
  if (page==="diagnostics") return section.append(diagnostics());
  if (page==="catalog" || page==="settings") return section.append(configuration());
  if (detail && !plan) return section.append(panel(title(t("План загружен не полностью","Plan partially loaded")),verdict(detail),raw(detail)));
  if (!plan) {
    if (index.status==="READY") section.append(panel(title(t("Пока нет планов","No plans yet")),
      muted(t("Укажите цель и разбейте работу на задачи или этапы. Перед записью вы увидите изменения.",
        "Define a goal and break the work into tasks or stages. You can review changes before saving.")),
      row(button(label("create"),()=>create(),"primary"))));
    return;
  }
  for (const decision of [detail.admission,detail.workspace]) {
    if (decision && decision.status!=="READY") section.append(panel(verdict(decision)));
  }
  if (page==="overview") section.append(overview());
  if (page==="mine") {
    const coordination=detail.completion.coordination??detail.coordination;
    section.append(panel(row(eyebrow(t("Исполнитель","Actor")),code(detail.actor),
      eyebrow(t("Координация","Coordination")),code(coordination.mode)),
      coordination.owner&&row(eyebrow(t("Владелец","Owner")),code(coordination.owner)),
      coordination.claimRequired===false&&muted(t("Назначение не требуется.","No claim required.")),raw(coordination)));
  }
  if (["overview","mine","work"].includes(page)) section.append(workspace());
  else section.append(planSection());
}
mobile.addEventListener("change",render);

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
function create(action="create") {
  const id=field(t("ID плана (необязательно)","Plan ID (optional)"),"",false,false);
  const name=field(t("Название","Title"));
  const goal=field(t("Цель","Goal"),"",true);
  const units=stack();
  let seq=0;
  function add() {
    const number=++seq;
    const kind=select(t("Тип","Kind"),["task","stage","group"].map(k=>[k,label(k)]),"task");
    const key=field("ID","T-"+String(number).padStart(2,"0"));
    const task=field(t("Название шага","Step title"));
    const criterion=field(t("Критерий готовности","Completion criterion"),"",false,false);
    const parent=field(t("Родитель (ID)","Parent ID"),"",false,false);
    const deps=field(t("Зависимости (ID через запятую)","Dependencies (comma-separated IDs)"),"",false,false);
    const item=card(between(kind,button(t("Убрать","Remove"),()=>item.remove(),"flat")),
      el("div","split",key,task),fold(t("Критерий и связи","Criterion and links"),stack(criterion,parent,deps)));
    item.collect=()=>{
      const u={kind:kind.value,id:key.control.value.trim(),title:task.control.value.trim()};
      if (criterion.control.value.trim()) u.criterion=criterion.control.value.trim();
      if (parent.control.value.trim()) u.parent=parent.control.value.trim();
      if (deps.control.value.trim()) u.dependsOn=deps.control.value.split(",").map(v=>v.trim()).filter(Boolean);
      return u;
    };
    units.append(item);
    return task.control;
  }
  add();
  const form=formFor(()=>{
    const input={action,title:name.control.value.trim(),goal:goal.control.value.trim(),
      units:[...units.children].map(node=>node.collect())};
    if (id.control.value.trim()) input.id=id.control.value.trim();
    if (action==="follow-up") input.previous=plan.id;
    preview(input);
  },el("div","split",name,id),goal,units,row(button(t("+ Добавить шаг","+ Add step"),()=>add().focus())));
  modal(label(action),form);
}
function revise(key) {
  const source=key ? plan[key] : {title:plan.title,goal:plan.goal,units:plan.units};
  const json=field((key??t("Поля плана","Plan fields"))+" · JSON",text(source),true);
  json.control.rows=12;
  const reason=field(t("Причина","Reason"));
  modal(label("revise"),formFor(()=>{
    const data=JSON.parse(json.control.value);
    preview({action:"revise",id:plan.id,reason:reason.control.value,change:key?{[key]:data}:data});
  },json,reason));
}
function chooseUnit(optional) {
  const all=optional?[["",t("Весь план","Entire plan")]]:[];
  return select(t("Предмет","Subject"),[...all,...plan.units.map(u=>[u.id,u.id+" · "+u.title])],"");
}
function addCheck() {
  const id=field("ID"), unit=chooseUnit(true);
  const type=select(t("Тип","Type"),detail.checkTypes.map(k=>[k,k]),"unit");
  const reason=field(t("Причина","Reason"));
  modal(t("Добавить проверку","Add check"),formFor(()=>{
    const check={id:id.control.value.trim(),type:type.value};
    if (unit.value) check.unit=unit.value;
    preview({action:"revise",id:plan.id,reason:reason.control.value,change:{checks:[...plan.checks,check]}});
  },el("div","split",id,el("label","",t("Тип","Type"),type)),unit,reason));
}
function addRequirement() {
  const id=field(t("ID изменения","Change ID")), source=field(t("Источник","Source"));
  const area=field(t("Область","Area")), rule=field(t("ID правила","Rule ID"));
  const content=field(t("Требование","Requirement"),"",true);
  const when=field(t("Когда","When")), then=field(t("Ожидаемый результат","Expected outcome"));
  const reason=field(t("Причина","Reason"));
  const unit=chooseUnit(false);
  const check=select(t("Проверка","Check"),plan.checks.map(c=>[c.id,c.id]),"");
  unit.required=check.required=true;
  const value=field=>field.control.value.trim();
  modal(t("Новое правило","New rule"),formFor(()=>{
    const delta={id:value(id),area:value(area),source:value(source),rule:value(rule),reason:value(reason),
      operation:"ADDED",units:[unit.value],checks:[check.value],base:null,
      proposed:{id:value(rule),area:value(area),text:value(content),
        scenarios:[{id:"S-01",when:value(when),then:value(then)}]}};
    preview({action:"revise",id:plan.id,reason:value(reason),change:{requirements:[...plan.requirements,delta]}});
  },el("div","split",id,source,area,rule),content,el("div","split",when,then),
    el("div","split",el("label","",t("Шаг","Step"),unit),el("label","",t("Проверка","Check"),check)),reason));
}
function actionButton(action,params={},css="",name=label(action)) {
  return button(name,()=>request(action,params),css);
}
function request(action,params) {
  const input={action,id:plan.id,...params};
  const fields=[];
  const bindings=[];
  function ask(key,name,options,required=true) {
    const node=options ? el("label","",name,select(name,options.map(v=>[v,label(v)]),options[0])) :
      field(name,"",false,required);
    fields.push(node);
    bindings.push(()=>{ input[key]=node.control.value.trim(); });
  }
  if (["review","accept"].includes(action)) {
    if (!input.decision) ask("decision",t("Решение","Decision"),["approved","rejected"]);
    if (!input.unit) {
      const unit=chooseUnit(true);
      fields.push(unit);
      bindings.push(()=>{if(unit.value) input.unit=unit.value; else delete input.unit;});
    }
  }
  if (action==="transfer") ask("owner",t("Новый владелец","New owner"));
  if (action==="assign") ask("assignee",t("Исполнитель","Assignee"));
  if (action==="supersede") ask("replacement",t("ID замены","Replacement ID"));
  if (action==="revert") ask("reference",t("Ссылка на откат","Revert reference"));
  if (action==="layout") ask("layout",t("Формат","Layout"),["file","directory"]);
  if (["block","resume","cancel","reopen","retire","revert","transfer","supersede"].includes(action))
    ask("reason",t("Причина","Reason"));
  if (action==="deliver" && catalog.policy?.delivery?.strategy==="manual") {
    ask("reference",t("Ссылка на результат","Result reference"));
    ask("reason",t("Основание подтверждения","Reason for confirmation"));
  } else if (["review","accept","complete","deliver"].includes(action))
    ask("reason",t("Комментарий (необязательно)","Comment (optional)"),null,false);
  if (!fields.length) return preview(input);
  modal(label(action),row(code(plan.id),code(input.unit)),formFor(()=>{
    for (const bind of bindings) bind();
    preview(action==="assign"?{...input,assignee:{id:input.assignee}}:input);
  },...fields));
}
function preview(input,recovery=false) {
  const operation=recovery?"recover":input.action;
  const back=dialog.open?[...dialog.childNodes]:null;
  run(async()=>{
    const result=await api(recovery?"recover":"preview",input);
    const {digest,operationId}=result;
    const applicable=result.status==="READY" && digest && operationId && (!recovery||result.phase);
    const args={...input,digest,operationId};
    const content=[
      row(eyebrow(label(operation)),code(result.id??input.id),code(input.unit),input.decision&&badge(input.decision)),
      verdict(result),pre(input),
      result.plan&&between(title(result.plan.title),badge(result.plan.status)),
      result.decision?.warnings?.length>0 && verdict(result.decision),
      result.changes?.length>0 && stack(...result.changes.map(c=>row(code(c.path),muted(!c.before?"+":!c.after?"−":"Δ")))),
      result.capability && stack(eyebrow(result.capability.type),pre(result.current??"—"),pre(result.proposed??"—")),
      result.synchronized && muted(t("Источник уже обновлён","The source is already up to date")),
      result.selection&&pre(result.selection), result.before&&pre(result.before),
      result.receipt&&fold(t("Протокол","Receipt"),pre(result.receipt)),
      raw(result),muted(operationId),
    ];
    const controls=el("div","row end actions",back&&button(t("Назад","Back"),()=>dialog.replaceChildren(...back)));
    if (applicable) controls.append(button(t("Подтвердить","Confirm"),()=>run(async()=>{
      // A lost response must be reconciled by ID, never by repeating an effect.
      controls.replaceChildren();
      const outcome=await api(recovery?"recover":"apply",args);
      if (outcome.status!=="READY") {
        modal(label(operation),verdict(outcome),code(operationId),raw(outcome),
          button(t("К диагностике","Diagnostics"),()=>{dialog.close();page="diagnostics";run(()=>load());}));
        return;
      }
      dialog.close();
      message(row(t("Изменения применены","Changes applied"),code(operationId)));
      if (["create","propose","follow-up"].includes(operation)) { page="overview"; filter=""; view="list"; }
      await load(outcome.id??input.id??plan?.id);
    },operationId),"primary"));
    modal(t("Просмотр изменений","Preview changes"),...content,controls);
  });
}
function inspect(name,action,params={}) {
  run(async()=>{
    const result=await read(action,{id:plan?.id,...params});
    modal(name,verdict(result),pre(result));
  });
}
function contextButton(unit) {
  const name=t("Контекст","Context");
  return button(name,()=>{
    const mode=select(t("Объём","Scope"),["minimal","focused","stage","full","adaptive"].map(m=>[m,m]),"adaptive");
    modal(name,row(mode,button(t("Показать","Show"),()=>inspect(name,"context",{unit,mode:mode.value}),"primary")));
  },"flat");
}

function plans() {
  const body=stack();
  const search=field(t("Поиск по названию, ID или цели","Search by name, ID or goal"),"",false,false);
  function update() {
    const matches=(index.plans??[]).filter(p=>[p.id,p.title,p.goal].join(" ").toLowerCase().includes(search.control.value.toLowerCase()));
    body.replaceChildren(...matches.map(p=>card(between(row(code(p.id),badge(p.status)),muted(p.done+" / "+p.total)),
      between(title(p.title),button(t("Открыть","Open"),()=>run(async()=>{page="overview";filter="";await load(p.id);}))),muted(p.goal))));
    if (!matches.length) body.append(muted(index.plans?.length?t("Совпадений нет","No matches"):t("Нет планов","No plans")));
  }
  search.control.oninput=update;
  update();
  return stack(between(search,button(label("propose"),()=>create("propose"))),body);
}
function overview() {
  const active=plan.units.filter(u=>!u.retired&&u.kind!=="group");
  const count=active.filter(u=>u.progress==="done").length;
  const progress=el("progress");
  progress.max=active.length||1;
  progress.value=count;
  progress.setAttribute("aria-label",t("Выполнено","Complete"));
  const summary=panel(row(eyebrow(plan.schema),muted("· ",plan.workflow)),title(plan.title),muted(plan.goal),
    plan.blockReason,between(muted(t("Выполнено","Complete")),code(count+" / "+active.length)),progress);
  const next=detail.next && plan.units.find(u=>u.id===detail.next.id);
  const focus=el("div","stack panel next",eyebrow(t("Следующий шаг","Next step")));
  if (next) focus.append(title(next.title),muted(next.criterion===next.title?next.id:next.criterion),
    row(startButton(next,"primary"),contextButton(next.id)));
  else {
    focus.append(title(t("Нет доступных шагов","No available steps")));
    if (plan.status==="draft") focus.append(row(actionButton("activate",{},"primary")));
    else if (plan.status==="blocked") focus.append(row(actionButton("resume",{},"primary")));
    else if (plan.status==="active") focus.append(verdict(detail.completion),row(button(t(...sections.acceptance),()=>navigate("acceptance"))));
    else focus.append(row(button(t(...sections.history),()=>navigate("history"))));
  }
  return stack(el("div","hero",summary,focus),detail.planning.status!=="READY"&&panel(verdict(detail.planning)),
    fold(t("Действия с планом","Plan actions"),row(button(label("revise"),()=>revise()),button(label("follow-up"),()=>create("follow-up")),
      ...["activate","block","resume","cancel","reopen","archive","restore","revert","supersede","layout","transfer"].map(a=>actionButton(a)))));
}
function unitDecision(u) { return detail.eligible.find(e=>e.id===u.id); }
function startButton(u,css="") {
  const action=u.progress==="in_progress"?"finish":"begin";
  const b=actionButton(action,{unit:u.id},css);
  b.disabled=unitDecision(u)?.status!=="READY";
  return b;
}
function unitActions(u) {
  const props={unit:u.id};
  const controls=row();
  if (unitDecision(u)) {
    controls.append(startButton(u));
    if (u.progress!=="in_progress") {
      const finish=actionButton("finish",props);
      finish.disabled=unitDecision(u).status!=="READY";
      controls.append(finish);
    }
    if (u.kind==="stage") controls.append(actionButton(u.blocked?"resume":"block",props));
  }
  controls.append(contextButton(u.id),button(t("Подробнее","Details"),()=>modal(u.title,pre(u),
    row(...["review","claim","assign","release","retire"].map(a=>actionButton(a,props)))),"flat"));
  return controls;
}
function unitCard(u) {
  const decision=unitDecision(u);
  return card(between(row(code(u.id),muted(label(u.kind))),badge(u.blocked?"blocked":u.progress)),
    el("h3","",u.title),u.criterion!==u.title&&muted(u.criterion),
    u.retired&&muted(t("Снято с исполнения","Retired")),u.blockReason,
    decision&&decision.status!=="READY"&&verdict(decision),unitActions(u));
}
function table(headers,rows) {
  const tr=(tag,cells)=>el("tr","",cells.map(value=>el(tag,"",value)));
  return el("div","scroll",el("table","",el("thead","",tr("th",headers)),el("tbody","",rows.map(r=>tr("td",r)))));
}
function board(units) {
  const box=el("div","board");
  let moving;
  for (const progress of ["pending","in_progress","done"]) {
    const members=units.filter(u=>(u.progress==="partial"?"in_progress":u.progress)===progress);
    const lane=el("div","lane stack",between(el("h3","",label(progress)),code(members.length)));
    for (const u of members) {
      const item=unitCard(u);
      item.draggable=unitDecision(u)?.status==="READY";
      item.ondragstart=event=>{moving=u;event.dataTransfer.setData("text/plain",u.id);};
      item.ondragend=()=>{moving=null;};
      lane.append(item);
    }
    if (progress!=="pending") {
      lane.ondragover=e=>{if(moving) e.preventDefault();};
      lane.ondrop=e=>{
        e.preventDefault();
        if (moving && moving.progress!==progress) preview({action:progress==="done"?"finish":"begin",id:plan.id,unit:moving.id});
      };
    }
    box.append(lane);
  }
  return box;
}
function compare(units) {
  const rows=[];
  for (const u of units) {
    const prior=previous?.units.find(p=>p.id===u.id);
    if (previous && text(prior)!==text(u)) rows.push([code(u.id),pre(prior??"—"),pre(u)]);
  }
  for (const change of plan.requirements) {
    if (!filter||units.some(u=>change.units?.includes(u.id))) rows.push([code(change.id),pre(change.base??"—"),pre(change.proposed??"—")]);
  }
  return rows.length?table(["ID",t("Было","Before"),t("Стало","After")],rows):
    muted(t("Нет изменений требований или шагов с прошлого просмотра.","No requirement or step changes since the previous view."));
}
function representation(units) {
  if (view==="compare") return compare(units);
  if (view==="markdown") {
    const files=Object.entries(detail.markdown??{});
    const narrowed=filter||page==="mine";
    const rows=files.map(([path,body])=>[path,narrowed?
      body.split("\n").filter(line=>units.some(u=>line.includes("<!-- unit:"+u.id+" -->"))).join("\n"):body]);
    const visible=rows.filter(([,body])=>body);
    if (!files.length) return muted(t("Исходный Markdown недоступен","Markdown source unavailable"));
    if (!visible.length) return muted(t("Совпадений нет","No matches"));
    return stack(...visible.map(([path,body])=>stack(code(path),pre(body))));
  }
  if (!units.length) return muted(filter?t("Совпадений нет","No matches"):t("Нет шагов","No steps"));
  if (view==="table") return table(["ID",t("Шаг","Step"),t("Состояние","Progress"),t("Допуск","Admission"),t("Действия","Actions")],
    units.map(u=>[code(u.id),u.title,badge(u.progress),verdict(unitDecision(u))??"—",unitActions(u)]));
  if (view==="board") return board(units);
  if (view==="matrix") return table([t("Шаг","Step"),t("Требования","Requirements"),t("Проверки","Checks")],units.map(u=>[
    row(code(u.id),u.title),plan.requirements.filter(d=>d.units?.includes(u.id)).map(d=>d.id).join(", ")||"—",
    plan.checks.filter(c=>!c.unit||c.unit===u.id).map(c=>c.id).join(", ")||"—"]));
  if (view==="graph") return stack(...units.map(u=>card(row(
    u.dependsOn?.length?u.dependsOn.map(id=>code(id)):muted(t("Без зависимостей","No dependencies")),
    "→",code(u.id),u.title),unitActions(u))));
  if (view==="tree") {
    const ids=new Set(units.map(u=>u.id));
    const tree=parent=>{
      const children=units.filter(u=>(ids.has(u.parent)?u.parent:undefined)===parent);
      return children.length ? el("div","stack branch",children.map(u=>stack(unitCard(u),tree(u.id)))) : null;
    };
    return tree(undefined);
  }
  if (view==="timeline") {
    const date=u=>u.due??u.deadline??u.dueDate;
    return stack(...[...units].sort((a,b)=>Number(!date(a))-Number(!date(b))||String(date(a)).localeCompare(String(date(b))))
      .map(u=>el("div","stack branch",eyebrow(date(u)??t("Без срока","No due date")),unitCard(u))));
  }
  return stack(...units.map(unitCard));
}
function workspace() {
  const body=stack();
  function update() {
    const units=plan.units.filter(u=>(page!=="mine"||unitDecision(u))&&
      [u.title,u.id,u.criterion].join(" ").toLowerCase().includes(filter.toLowerCase()));
    body.replaceChildren(representation(units));
  }
  const name=t("Найти шаг","Find a step");
  const search=el("input","grow");
  search.type="search";
  search.placeholder=name;
  search.setAttribute("aria-label",name);
  search.value=filter;
  search.oninput=()=>{filter=search.value;update();};
  const mode=select(t("Представление","View"),Object.entries(views).map(([k,v])=>[k,t(...v)]),view,v=>{view=v;update();});
  update();
  return panel(between(title(t("Задачи и этапы","Tasks and stages")),row(search,mode)),body);
}

function history(action) {
  const events=Array.isArray(detail.history)?detail.history:[];
  const matches=events.filter(e=>e&&(!action||action===e.action));
  if (!matches.length) return muted(t("Записей пока нет","No entries yet"));
  return stack(...matches.reverse().map(e=>card(between(row(el("strong","",label(e.action)),code(e.unit),e.decision),
    muted(e.actor)),e.reason,muted(e.operationId),raw(e))));
}
function planSection() {
  switch (page) {
    case "requirements":
      return panel(between(title(t("Изменения правил","Rule changes")),button(t("Изменить требования","Edit requirements"),()=>revise("requirements"))),
        plan.units.length&&plan.checks.length ? row(button(t("Новое правило","New rule"),addRequirement,"primary")) :
          muted(t("Сначала добавьте шаг и проверку для нового правила.","Add a step and a check before defining a new rule.")),
        !plan.requirements.length&&muted(t("Нет изменений требований","No requirement changes")),
        ...plan.requirements.map(d=>{
          const state=detail.planning.sync?.find(s=>s.id===d.id);
          return card(between(row(code(d.id),d.operation,d.rule),muted(state?.mode,state?.state)),
            d.reason,el("div","split",stack(eyebrow(t("Исходное","Base")),pre(d.base??"—")),
              stack(eyebrow(t("Предложено","Proposed")),pre(d.proposed??"—"))),raw(d),row(actionButton("sync",{delta:d.id})));
        }),fold(t("Подготовка плана","Plan readiness"),pre(detail.planning)));
    case "review":
      return panel(title(plan.title),muted(plan.goal),compare(plan.units),
        row(actionButton("review",{decision:"approved"},"primary",label("approved")),
          actionButton("review",{decision:"rejected"},"",label("rejected"))),history("review"));
    case "checks":
      return panel(title(t("Подбор проверок","Check selection")),verdict(detail.checks),
        !plan.checks.length&&muted(t("Проверки в плане не заданы","No checks defined in this plan")),
        plan.checks.map(c=>card(row(code(c.id),c.type,c.unit),raw(c))),
        raw(detail.checks),row(actionButton("verify",{},"primary"),
          detail.checkTypes&&button(t("Добавить проверку","Add check"),addCheck),
          button(t("Изменить проверки","Edit checks"),()=>revise("checks"))));
    case "delivery":
      return panel(title(t("Условия поставки","Delivery rules")),
        catalog.policy?.delivery?pre(catalog.policy.delivery):muted(t("Поставка не настроена","Delivery is not configured")),
        verdict(detail.delivery),row(actionButton("deliver"),...plan.units.filter(u=>u.kind==="stage"&&!u.retired)
          .map(u=>actionButton("deliver",{unit:u.id},"",u.id))),history("deliver"));
    case "acceptance":
      return panel(title(t("Готовность к закрытию","Completion decision")),verdict(detail.completion),raw(detail.completion),
        row(actionButton("accept"),actionButton("complete",{},"primary")),history("accept"));
    case "history": {
      const generation=field(t("Поколение","Generation"),String(plan.generation));
      generation.control.type="number";
      generation.control.min=1;
      const name=t("Протокол","Receipt");
      return panel(row(generation,button(name,()=>inspect(name,"receipt",{generation:Number(generation.control.value)}))),
        history(),fold(t("Редакции","Revisions"),pre(detail.revisions)));
    }
  }
}
function toolView(name,input,apply) {
  run(async()=>{
    const result=await api("tools",input);
    const confirmation=apply&&result.digest&&result.status==="READY"?{...apply,digest:result.digest}:null;
    modal(name,verdict(result),pre(result),confirmation&&pre(confirmation),confirmation&&button(t("Подтвердить","Confirm"),()=>{
      run(async()=>{
        const reply=await api("tools",confirmation);
        modal(name,verdict(reply),pre(reply));
        await load();
      },confirmation.operationId);
    },"primary"));
  });
}
function clientTools() {
  const name=t("Установка навыка","Install skill");
  const targets=catalog.clients??[];
  const choice=select(name,targets.map(c=>[c.id,c.id+" · "+c.path]),targets[0]?.id);
  return fold(name,choice,button(t("Просмотреть изменения","Preview changes"),()=>{
    const input={tool:"clients",mode:"preview",clients:[choice.value]};
    toolView(name,input,{...input,mode:"apply"});
  }));
}
function extensionTools() {
  const name=t("Расширения","Extensions");
  return fold(name,button(t("Проверить настройки","Validate configuration"),()=>toolView(name,{tool:"extensions",mode:"validate"})),
    ...(catalog.extensions??[]).map(mod=>card(row(code(mod.id),code(mod.kind)),pre(mod),
      button(mod.enabled?t("Отключить","Disable"):t("Включить","Enable"),()=>{
        const input={tool:"extensions",mode:mod.enabled?"disable":"enable",id:mod.id};
        toolView(name,input,input);
      }))));
}
function configuration() {
  if (catalog.status!=="READY") return panel(verdict(catalog));
  if (page==="settings") return panel(title(catalog.project),muted(t("Политика сервера и .planstage/core.yaml","Server policy and .planstage/core.yaml")),
    pre(catalog.policy),clientTools(),extensionTools(),muted(t("Настройки источников и полномочий меняет владелец проекта вне браузера.",
      "The project owner manages providers and permissions outside the browser.")));
  return panel(title(t("Операции ядра","Core operations")),row(...catalog.actions.map(a=>el("span","badge",label(a)))),
    detail?.checkTypes&&fold(t("Типы проверок","Check types"),row(...detail.checkTypes.map(c=>code(c)))),
    plan&&row(eyebrow(t("Схема","Schema")),plan.schema,eyebrow(t("Процесс","Workflow")),plan.workflow),
    plan&&row(button(label("revise"),()=>revise()),button(t("Документы","Documents"),()=>revise("documents"))),raw(catalog));
}
function diagnostics() {
  const id=field(t("ID операции","Operation ID"),index.pending?.[0]??index.migration?.operationId??"");
  const migration=(mode,caption)=>button(caption,()=>{
    const operationId=id.control.value.trim()||crypto.randomUUID();
    const input={tool:"migrate",mode,operationId};
    const apply=mode==="preview"?{...input,mode:"apply"}:mode==="rollback"?input:null;
    toolView(caption,input,catalog.migrationWrite&&apply);
  });
  const mode=select(t("Восстановление","Recovery"),[["finish",t("Завершить","Finish")],["rollback",t("Откатить","Roll back")]],"finish");
  return panel(title(t("Восстановление","Recovery")),
    index.pending?.length?pre(index.pending):muted(t("Нет незавершённых операций","No unfinished operations")),
    formFor(()=>preview({operationId:id.control.value.trim(),mode:mode.value},true),id,mode),
    title(t("Совместимость и миграция","Compatibility and migration")),pre(index.migration),
    row(migration("inspect",t("Инвентаризация","Inventory")),migration("preview",t("Просмотр переноса","Preview migration")),
      migration("verify",t("Сверить результат","Verify migration")),migration("rollback",t("Просмотр возврата","Preview rollback"))),
    !catalog.migrationWrite&&muted(t("Запись требует подтверждённой изоляции копии на сервере.",
      "The server must confirm isolation before migration.")),detail&&raw(detail));
}

render();
message(t("Загрузка проекта…","Loading project…"),"live");
run(async()=>{
  const key=location.hash.slice(1);
  window.history.replaceState(null,"",location.pathname);
  if (key && key!=="content") {
    token=(await post("session",{key})).token;
    sessionStorage.setItem("coreSession",token);
  }
  await load();
  notice.replaceChildren();
});
