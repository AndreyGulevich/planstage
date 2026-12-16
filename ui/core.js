const $ = selector => document.querySelector(selector);
const dialog = $("dialog"), section = $("section"), notice = $("#notice");
let token = sessionStorage.getItem("coreSession"), en = sessionStorage.getItem("lang") === "en";
let page = "overview", view = "list", filter = "", expanded = false, busy = false;
let index, catalog, detail, plan, comparison, selectedId, preferences, assignmentFilter="all";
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
  mine:["Моя","Mine"],other:["Чужая","Other"],free:["Свободно","Free"],link:["Связать поставку","Link delivery"],
  create:["Создать план","Create plan"], propose:["Создать черновик","Create draft"], activate:["Активировать","Activate"],
  begin:["Начать","Start"], finish:["Завершить","Finish"], block:["Приостановить","Block"], resume:["Возобновить","Resume"],
  review:["Отзыв","Review"], accept:["Приёмка","Acceptance"], complete:["Закрыть план","Complete plan"],
  verify:["Запустить проверки","Run checks"], deliver:["Подтвердить поставку","Confirm delivery"],
  rollback:["Восстановить продукт","Restore product"],
  archive:["В архив","Archive"], restore:["Восстановить","Restore"], cancel:["Отменить план","Cancel plan"],
  reopen:["Открыть заново","Reopen"], retire:["Снять с исполнения","Retire"], revert:["Связать откат","Link revert"],
  layout:["Формат хранения","Layout"], transfer:["Передать владение","Transfer ownership"],
  claim:["Взять себе","Claim"], assign:["Назначить","Assign"], release:["Освободить","Release"],
  sync:["Синхронизировать","Sync"], revise:["Изменить план","Edit plan"],
  supersede:["Заменить","Supersede"], "follow-up":["Продолжение","Follow-up"],
  READY:["Разрешено","Ready"], BLOCKED:["Заблокировано","Blocked"], UNKNOWN:["Нет подтверждения","Unknown"],
  pending:["В очереди","Pending"], in_progress:["В работе","In progress"], partial:["Частично","Partial"], done:["Готово","Done"],
  delivered:["Поставлено","Delivered"], reverted:["Отменено","Reverted"],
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
const reasonTranslations={
  DEPENDENCY_PENDING:"The predecessor is unfinished.",DEPENDENCY_CONDITION:"The required result is unconfirmed.",
  DEPENDENCY_UNKNOWN:"A required dependency is unavailable.",CLAIM_REQUIRED:"A current assignment is required.",
  NOT_PLANNED:"The step was assigned to someone else."
};
function verdict(result) {
  if (!result) return null;
  return el("div","stack compact",row(badge(result.status)),
    [...(result.reasons??[]),...(result.warnings??[])].map(r =>
      row(code(r.code),r.target && code(r.target),en&&Object.hasOwn(reasonTranslations,r.code)?reasonTranslations[r.code]:r.message !== r.code && r.message,r.fix)));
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
  comparison=status?.plan && await read("compare",{id:selected.id,targetRevision:status.revisions.intent});
  index = list;
  selectedId = selected?.id;
  catalog = config;
  en = (sessionStorage.getItem("lang")??config.policy?.language)==="en";
  if(page==="settings") preferences=await api("tools",{tool:"settings",mode:"inspect"});
  detail = status;
  plan = status?.plan;
  render();
}
function navigate(key) {
  page = key;
  filter = "";
  assignmentFilter = "all";
  notice.replaceChildren();
  preferences=undefined;
  render();
  $("main").focus();
  if(key==="settings") run(async()=>{
    preferences=await api("tools",{tool:"settings",mode:"inspect"});
    render();
  });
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
  if (page==="diagnostics") return section.append(diagnostics());
  if (index.status!=="READY") return section.append(panel(verdict(index),raw(index),diagnosticsButton()));
  if (index.partial) section.append(card(between(
    t("Доступна только часть каталога. Повторите загрузку.","Partial catalog. Try refreshing."),diagnosticsButton())));
  if (index.pending?.length && page!=="diagnostics")
    section.append(card(between(t("Есть незавершённые операции","Unfinished operations"),button(t(...sections.diagnostics),()=>navigate("diagnostics")))));
  if (page==="plans") return section.append(plans());
  if (page==="catalog" || page==="settings") return section.append(configuration());
  if (detail && !plan) return section.append(panel(title(t("План загружен не полностью","Plan partially loaded")),verdict(detail),raw(detail)));
  if (!plan) {
    if (!index.partial) section.append(panel(title(t("Пока нет планов","No plans yet")),
      muted(t("Укажите цель и разбейте работу на задачи или этапы. Перед записью вы увидите изменения.",
        "Define a goal and break the work into tasks or stages. You can review changes before saving.")),
      row(button(label("create"),()=>create(),"primary"))));
    return;
  }
  for (const decision of [detail.admission,detail.workspace]) {
    if (decision && decision.status!=="READY") section.append(panel(verdict(decision)));
  }
  if (page==="overview") {
    section.append(overview());
    if(detail.report) section.append(card(detail.report.summary,...detail.report.references.map(code)));
    if(detail.ui) section.append(row(...[...new Set([detail.ui.view,...detail.ui.actions])].map(navEntry)));
  }
  if (page==="mine") {
    const coordination=detail.eligible[0]?.decisions.begin.coordination??detail.completion.coordination??detail.coordination;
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
function create(action="create",thread) {
  const id=thread?field(t("ID плана","Plan ID")):field(t("ID плана (необязательно)","Plan ID (optional)"),"",false,false);
  const name=field(t("Название","Title"));
  const goal=field(t("Цель","Goal"),"",true);
  const recovery=action==="rollback";
  const reason=recovery&&field(t("Причина","Reason"));
  const check=recovery&&field(t("ID проверки","Check ID"));
  const checkType=recovery&&select(t("Тип проверки","Check type"),detail.checkTypes.map(k=>[k,k]),"unit");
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
    if(thread) {
      const {id,action:_,...candidate}=input;
      const request={tool:"desktop",mode:"preview",thread,id,candidate,intent:"plan"};
      return toolView("Desktop",request,{...request,mode:"apply"});
    }
    if (action==="follow-up"||recovery) input.previous=plan.id;
    if(recovery) {
      input.reason=reason.control.value.trim();
      input.checks=[{id:check.control.value.trim(),type:checkType.value}];
    }
    preview(input);
  },el("div","split",name,id),goal,reason,check,checkType,units,row(button(t("+ Добавить шаг","+ Add step"),()=>add().focus())));
  modal(label(action),form);
}
const equalField=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
function reapplyFields(original,current,draft) {
  const keys=new Set([...Object.keys(current),...Object.keys(draft)]);
  return Object.fromEntries([...keys].flatMap(key=>{
    const row=equalField(original[key],draft[key])?current:draft;
    return Object.hasOwn(row,key)?[[key,row[key]]]:[];
  }));
}
function reapplyChange(original,current,change) {
  // В полной форме неизменённые поля и соседние документы принадлежат свежей редакции.
  const patch=Object.fromEntries(Object.entries(change).filter(([key,value])=>!equalField(original[key],value)));
  if(patch.documents&&typeof patch.documents==="object"&&!Array.isArray(patch.documents))
    patch.documents=reapplyFields(original.documents,current.documents,patch.documents);
  for(const key of ["units","checks","requirements"]) {
    const rows=patch[key];
    if(!Array.isArray(rows)||equalField(original[key],current[key])) continue;
    // При изменении полей без перестановки строк сохраняем новый состав и порядок по ID.
    if(rows.length!==original[key].length||rows.some((row,i)=>!row?.id||row.id!==original[key][i].id)) continue;
    const edits=new Map(rows.map((row,i)=>[row.id,{before:original[key][i],row}]));
    patch[key]=current[key].map(item=>{
      const edit=edits.get(item.id);
      if(!edit) return item;
      edits.delete(item.id);
      return reapplyFields(edit.before,item,edit.row);
    });
    if([...edits.values()].some(({before,row})=>!equalField(before,row)))
      throw Error(t("Изменённая строка удалена. Сверьте ID и состав списка.","An edited row was removed. Check the list and IDs."));
  }
  return patch;
}
function revisionRequest(source,input) {
  const {plan,revisions}=source??{};
  if(!plan||!revisions?.files||input.id!==undefined&&input.id!==plan.id)
    throw Error(t("Сначала выберите план в шапке.","Select the plan in the header first."));
  return {...input,action:"revise",id:plan.id,expectedRevision:revisions.files};
}
const staleRevision=result=>result.reasons?.some(r=>["STALE_REVISION","STALE_PREVIEW"].includes(r.code));
const diagnosticsButton=()=>button(t("К диагностике","Diagnostics"),()=>{dialog.close();page="diagnostics";run(()=>load());});
function revisionForm(source,collect,...fields) {
  let base=source;
  const form=formFor(()=>{
    if(submit.disabled) return;
    const input=collect(base?.plan);
    if(input.expectedRevision!==undefined&&input.expectedRevision!==source?.revisions?.files)
      throw Error(t("expectedRevision не совпадает с редакцией формы.","expectedRevision differs from the form revision."));
    if(base!==source && input.change && typeof input.change==="object"&&!Array.isArray(input.change))
      input.change=reapplyChange(source.plan,base.plan,input.change);
    const request=revisionRequest(base,input);
    run(()=>showPreview(request,{conflict,current:base!==source&&base.plan}));
  },...fields);
  const submit=form.querySelector("[type=submit]");
  async function conflict(result,operationId) {
    // Чтение могло прерваться ещё до сверки редакции. Возвращаем только локальный ввод и коды отказа.
    if(operationId&&(result.status==="UNKNOWN"||!staleRevision(result))) {
      submit.disabled=result.status==="UNKNOWN";
      modal(label("revise"),verdict({status:result.status,reasons:result.reasons?.map(({code})=>({code}))}),
        code(operationId),diagnosticsButton(),
        submit.disabled?muted(t("Исход неизвестен. Сверьте операцию в диагностике.","Outcome unknown. Check the operation in Diagnostics.")):
          muted(t("Ввод сохранён. После устранения причины повторите просмотр.","Input preserved. Resolve the issue and preview again.")),
        form);
      return;
    }
    const differences=stack();
    modal(t("Редакция изменилась","Revision changed"),verdict(result),differences,form);
    const fresh=await read("status",{id:source.plan.id});
    if(fresh.status!=="READY"||!fresh.plan||!fresh.revisions?.files) return differences.append(verdict(fresh));
    if(fresh.plan.id!==source.plan.id||fresh.plan.project!==source.plan.project)
      return differences.append(muted(t("Выбран другой план или проект.","The plan or project has changed.")));
    differences.append(row(t("Исходная","Original"),code(source.revisions.files.slice(0,12)),"→",
      t("Текущая","Current"),code(fresh.revisions.files.slice(0,12))));
    function changes(original,current) {
      const keys=new Set([...Object.keys(original),...Object.keys(current)]);
      return [...keys].filter(key=>key!=="history"&&!equalField(original[key],current[key]))
        .map(key=>card(code(key),el("div","split",pre(original[key]??"—"),pre(current[key]??"—"))));
    }
    const rows=changes(source.plan,fresh.plan);
    differences.append(...(rows.length?rows:changes(source.markdown,fresh.markdown)));
    differences.append(muted(t("Ваш ввод сохранён. Проверьте различия и сравните правку с текущей редакцией.",
      "Your input is preserved. Review the differences and compare with the current revision.")));
    base=fresh;
    submit.textContent=t("Сравнить заново","Compare again");
  }
  return form;
}
function revise(key) {
  const source=key ? plan[key] : {title:plan.title,goal:plan.goal,units:plan.units};
  const json=field((key??t("Поля плана","Plan fields"))+" · JSON",text(source),true);
  json.control.rows=12;
  const reason=field(t("Причина","Reason"));
  modal(label("revise"),revisionForm(detail,()=>{
    const data=JSON.parse(json.control.value);
    return {reason:reason.control.value,change:key?{[key]:data}:data};
  },json,reason));
}
function chooseUnit(optional) {
  const all=optional?[["",t("Весь план","Entire plan")]]:[];
  return select(t("Предмет","Subject"),[...all,...plan.units.map(u=>[u.id,u.id+" · "+u.title])],"");
}
function checkControls() {
  const units=plan.units.filter(u=>!u.retired);
  const modes=[["final",t("Итоговые","Final")],["full",t("Все","Full")],
    ["affected",t("Затронутые","Affected")]];
  if(units.length) modes.push(["focused",t("По шагу","Focused")]);
  if(units.some(u=>u.kind==="stage")) modes.push(["stage",label("stage")]);
  const modeName=t("Область проверок","Check scope"),focusName=t("Фокус проверок","Check focus");
  const mode=select(modeName,modes,"final",update);
  const fields=el("div","split"),actions=row();
  function update() {
    const scoped=["stage","focused"].includes(mode.value);
    const targets=units.filter(u=>mode.value!=="stage"||u.kind==="stage");
    const focus=select(focusName,targets.map(u=>[u.id,u.id+" · "+u.title]),targets[0]?.id,buttons);
    fields.replaceChildren(el("label","",modeName,mode));
    if(scoped) fields.append(el("label","",focusName,focus));
    function buttons() {
      const scope=scoped?{focus:focus.value}:{};
      actions.replaceChildren(actionButton("verify",{mode:"plan",selectionMode:mode.value,...scope},"",
        t("Объяснить выбор","Explain selection")),actionButton("verify",{mode:mode.value,...scope},"primary"));
    }
    buttons();
  }
  update();
  return stack(fields,actions);
}
function checkSelection(result) {
  const reasons={
    explicit:t("из плана","explicit"),affected:t("по анализу","affected"),policy:t("по правилу проекта","project rule"),
    outside_focus:t("вне области","outside scope"),unaffected:t("не затронута","unaffected"),
    optional:t("необязательное правило","optional rule"),coverage_unknown:t("влияние неизвестно","unknown impact")
  };
  const item=c=>row(code(c.id),code(c.unit),reasons[c.reason],c.required&&muted(t("обязательная","required")));
  const selected=result.selection;
  return selected&&stack(title(t("Выбраны","Selected")),selected.length?selected.map(item):"—",
    result.excluded?.length>0&&stack(title(t("Исключены","Excluded")),result.excluded.map(item)));
}
function addCheck() {
  const id=field("ID"), unit=chooseUnit(true);
  const type=select(t("Тип","Type"),detail.checkTypes.map(k=>[k,k]),"unit");
  const reason=field(t("Причина","Reason"));
  modal(t("Добавить проверку","Add check"),revisionForm(detail,current=>{
    const check={id:id.control.value.trim(),type:type.value};
    if (unit.value) check.unit=unit.value;
    return {reason:reason.control.value,change:{checks:[...current.checks,check]}};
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
  modal(t("Новое правило","New rule"),revisionForm(detail,current=>{
    const delta={id:value(id),area:value(area),source:value(source),rule:value(rule),reason:value(reason),
      operation:"ADDED",units:[unit.value],checks:[check.value],base:null,
      proposed:{id:value(rule),area:value(area),text:value(content),
        scenarios:[{id:"S-01",when:value(when),then:value(then)}]}};
    return {reason:value(reason),change:{requirements:[...current.requirements,delta]}};
  },el("div","split",id,source,area,rule),content,el("div","split",when,then),
    el("div","split",el("label","",t("Шаг","Step"),unit),el("label","",t("Проверка","Check"),check)),reason));
}
function actionButton(action,params={},css="",name=label(action)) {
  const control=button(name,()=>request(action,params),css);
  const availability=catalog?.operations?.find(op=>op.id===action);
  const decision=action==="complete"?detail?.completion:undefined;
  if(availability?.available===false || decision&&decision.status!=="READY") {
    control.disabled=true;
    control.title=(decision??availability).reasons.map(r=>r.message??r.code).join(" ");
  }
  return control;
}
function request(action,params,externalReview=false) {
  const input={action,id:plan.id,...params};
  const fields=[];
  const bindings=[];
  const parameters=catalog.operations.find(op=>op.id===action).parameters;
  function ask(key,name,options,required=parameters.find(p=>p.name===key).required) {
    options??=parameters.find(p=>p.name===key).values;
    const node=options ? el("label","",name,select(name,options.map(v=>[v,label(v)]),options[0])) :
      field(name,"",false,required);
    fields.push(node);
    bindings.push(()=>{ input[key]=node.control.value.trim(); });
  }
  if (["review","accept"].includes(action)) {
    const observe=externalReview||action==="accept"&&["automatic","external","agent"].includes(catalog.policy?.acceptance?.mode);
    if (!input.decision&&!observe) ask("decision",t("Решение","Decision"));
    if (!input.unit && action==="accept") {
      const subjects=[{kind:"plan",id:plan.id},...plan.units.filter(u=>!u.retired).map(({kind,id})=>({kind,id})),
        ...plan.requirements.map(({id})=>({kind:"requirement",id}))];
      const pick=select(t("Предмет приёмки","Acceptance subject"),
        subjects.map(({kind,id},i)=>[String(i),kind+" · "+id]),"0");
      fields.push(pick);
      bindings.push(()=>{input.subject=subjects[Number(pick.value)];});
    }
  }
  if(action==="link") {
    ask("source",t("Источник","Source"));ask("externalId",t("Внешний ID","External ID"));ask("target",t("Цель","Target"));
  }
  if(action==="review") {
    const types=["requirements","architecture","implementation","code","compliance","acceptance"];
    const type=select(t("Тип ревью","Review type"),[["",t("Общее","General")],...types.map(k=>[k,k])],"");
    fields.push(type);
    bindings.push(()=>{if(type.value) input.type=type.value;});
    if(!input.unit) {
      const subjects=[["plan",plan.id],...plan.units.filter(u=>!u.retired&&u.kind!=="group").map(u=>[u.kind,u.id]),
        ...Object.keys(plan.documents).map(id=>["document",id]),...plan.requirements.map(d=>["requirement",d.id]),
        ...Object.values(plan.documents).flatMap(d=>Object.keys(d.sections??{}).map(id=>["section",id]))];
      const pick=select(t("Предмет ревью","Review subject"),subjects.map(([kind,id],i)=>[String(i),kind+" · "+id]),"0");
      fields.push(pick);
      bindings.push(()=>{
        const [kind,id]=subjects[Number(pick.value)];
        input.subject={kind,id};
        if(["task","stage"].includes(kind)) input.unit=id;
      });
    }
    if(!externalReview) {
      const remark=field(t("Замечание","Remark"),"",true,false);
      const answer=field(t("Ответ на замечание","Response"),"",false,false);
      const ref=field(t("ID замечания","Remark ID"),"",false,false);
      fields.push(fold(t("Замечания и ответы","Remarks and responses"),remark,ref,answer));
      bindings.push(()=>{
        if(remark.control.value||answer.control.value) input.remarks=[{id:ref.control.value||crypto.randomUUID(),
          text:remark.control.value,required:true,resolved:!!answer.control.value,response:answer.control.value}];
      });
    } else fields.push(muted(t("Сверка без локального голоса","Check without a local vote")));
  }
  if(action==="archive"||action==="restore") {
    const ids=field(t("ID планов через запятую","Plan IDs separated by commas"),plan.id);
    fields.push(ids);
    bindings.push(()=>{
      delete input.id;
      input.ids=ids.control.value.split(",").map(value=>value.trim());
    });
    if(action==="archive") {
      const when=select(t("Условие","Condition"),[
        ["manual",t("Вручную","Manual")],["after-close",t("После закрытия","After close")],
        ["age",t("По сроку","By age")],["release",t("После выпуска","After release")]],"manual");
      const age=field(t("Дней после закрытия","Days since close"),"1",false,false);
      age.control.type="number";age.control.min="0";
      age.hidden=true;
      when.onchange=()=>{age.hidden=when.value!=="age";age.control.required=!age.hidden;};
      fields.push(when,age);
      bindings.push(()=>{
        input.when=when.value;
        if(input.when==="age") input.ageDays=age.control.valueAsNumber;
        else delete input.ageDays;
      });
    }
  }
  if (action==="transfer") ask("owner",t("Новый владелец","New owner"));
  if (action==="assign") ask("assignee",t("Исполнитель","Assignee"));
  if (action==="supersede") ask("replacement",t("ID замены","Replacement ID"));
  if (action==="revert") ask("reference",t("Ссылка на откат","Revert reference"));
  if (action==="layout") ask("layout",t("Формат","Layout"));
  if (parameters.some(p=>p.name==="reason"&&p.required&&!p.when))
    ask("reason",t("Причина","Reason"));
  if (action==="deliver" && catalog.policy?.delivery?.strategy==="manual") {
    const rule=catalog.policy.delivery;
    const targets=[rule.target,...(rule.targets??[]).filter(r=>r.required).map(r=>r.id)].filter(Boolean);
    if(targets.length>1) ask("target",t("Цель поставки","Delivery target"),targets);
    ask("reference",t("Ссылка на результат","Result reference"));
    ask("reason",t("Основание подтверждения","Reason for confirmation"));
  } else if (["review","accept","complete","deliver"].includes(action))
    ask("reason",t("Комментарий (необязательно)","Comment (optional)"),null,false);
  if (!fields.length) return preview(input);
  modal(label(action),row(code(plan.id),code(input.unit)),formFor(()=>{
    for (const bind of bindings) bind();
    if(externalReview) return run(()=>showPreview(input,{externalReview:true}));
    preview(action==="assign"?{...input,assignee:{id:input.assignee}}:input);
  },...fields));
}
function preview(input,recovery=false) {
  run(()=>showPreview(input,{recovery}));
}
async function showPreview(input,{recovery=false,externalReview=false,conflict,current}={}) {
  const operation=recovery?"recover":input.action;
  const explain=operation==="verify"&&input.mode==="plan";
  const back=dialog.open?[...dialog.childNodes]:null;
  const result=await api(recovery?"recover":"preview",input);
  if(conflict&&staleRevision(result)) return conflict(result);
  if(["review","accept"].includes(operation)&&result.status==="READY"&&result.decision?.revision!==detail?.revisions?.intent) {
    modal(t("Редакция изменилась","Revision changed"),
      muted(t("Обновите план и проверьте изменения перед решением.","Refresh and review the changes before voting.")),
      button(t("Обновить","Refresh"),()=>run(async()=>{dialog.close();await load();})));
    return;
  }
  const {digest,operationId,approval}=result;
  if(externalReview&&approval) {
    modal(t("Нужно локальное решение","A local decision is required"),
      muted(t("Выберите «Одобрить» или «Отклонить» для этого предмета.","Select Approve or Reject for this subject.")));
    return;
  }
  const applicable=result.status==="READY" && digest && operationId && (!recovery||result.phase);
  const args={...input,digest,operationId};
  const content=[
    row(eyebrow(explain?t("Без запуска","No execution"):label(operation)),code(result.id??input.id),code(input.unit),input.decision&&badge(input.decision)),
    verdict(result),
    approval&&card(row(el("strong","",t("Голос","Vote")),badge(approval.decision),
      code(approval.scope.kind+" · "+approval.scope.id),approval.type&&code(approval.type))),
    result.importSource&&row(code(result.importSource.path),code(result.importSource.source??t("Файл отсутствует","File missing"))),
    current&&input.change&&stack(eyebrow(t("Текущие значения","Current values")),
      pre(Object.fromEntries(Object.keys(input.change).map(k=>[k,current[k]]))),eyebrow(t("Ваша правка","Your change"))),
    pre(input),
    result.plan&&between(title(result.plan.title),badge(result.plan.status)),
    result.related?.length>0 && stack(eyebrow(t("Похожие планы","Related plans")),
      ...result.related.map(other=>row(code(other.id),badge(other.status),code(other.path),
        button(t("Открыть план","Open plan"),()=>run(async()=>{
          dialog.close();page="overview";filter="";await load(other.id);
        })),
        !input.importSource && button(t("Создать продолжение","Create follow-up"),()=>
          preview({...input,action:"follow-up",previous:other.id})))),
      muted(t("Подтверждение создаст независимый план.","Confirm to create an independent plan."))),
    result.decision?.warnings?.length>0 && verdict(result.decision),
    result.archive&&stack(...result.archive.map(item=>card(row(code(item.id),badge(item.status)),
      ...((item.paths??[]).map(move=>row(code(move.from),"→",code(move.to)))),
      item.reasons.length>0&&verdict(item),item.rules?.length>0&&pre(item.rules),
      item.dependencies?.length>0&&pre(item.dependencies),item.conflicts?.length>0&&pre(item.conflicts)))),
    result.changes?.length>0 && stack(...result.changes.map(c=>row(code(c.path),muted(!c.before?"+":!c.after?"−":"Δ")))),
    result.capability && stack(eyebrow(result.capability.type),pre(result.current??"—"),pre(result.proposed??"—")),
    result.synchronized && muted(t("Источник уже обновлён","The source is already up to date")),
    result.impact&&stack(eyebrow(t("Последствия изменения","Revision impact")),pre(result.impact)),
    result.receipt?.basis&&fold(t("Основания приёмки","Acceptance basis"),pre(result.receipt.basis)),
    result.expiresAt&&muted(t("Подтверждение до ","Confirm by ")+new Date(result.expiresAt).toLocaleTimeString()),
    operation==="verify"&&checkSelection(result), result.before&&pre(result.before),
    result.receipt&&fold(t("Протокол","Receipt"),pre(result.receipt)),
    raw(result),muted(operationId),
  ];
  const controls=el("div","row end actions",back&&button(t("Назад","Back"),()=>dialog.replaceChildren(...back)));
  if (applicable) controls.append(button(t("Подтвердить","Confirm"),()=>run(async()=>{
    // A lost response must be reconciled by ID, never by repeating an effect.
    controls.replaceChildren();
    let outcome;
    try { outcome=await api(recovery?"recover":"apply",args); }
    catch(error) {
      if(!conflict) throw error;
      return conflict({status:"UNKNOWN",reasons:[{code:"OUTCOME_UNKNOWN"}]},operationId);
    }
    if (outcome.status!=="READY") {
      if(conflict) return conflict(outcome,operationId);
      modal(label(operation),verdict(outcome),code(operationId),raw(outcome),diagnosticsButton());
      return;
    }
    dialog.close();
    message(row(explain?t("Проверки не запускались","No checks were run"):t("Изменения применены","Changes applied"),code(operationId)));
    if (["create","propose","follow-up","rollback"].includes(operation)) { page="overview"; filter=""; view="list"; }
    await load(outcome.id??input.id??plan?.id);
  },operationId),"primary"));
  modal(t("Просмотр изменений","Preview changes"),...content,controls);
}
function inspect(name,action,params={}) {
  run(async()=>{
    const result=await read(action,{id:plan?.id,...params});
    if(action==="context" && result.text) {
      const assignment=field(t("Поручение","Assignment"),result.text,true,false);
      assignment.control.readOnly=true;
      const copy=button(t("Скопировать поручение","Copy assignment"),()=>run(async()=>{
        assignment.control.select();
        await navigator.clipboard.writeText(result.text);
        copy.textContent=t("Скопировано","Copied");
      }));
      return modal(name,verdict(result),assignment,copy,pre(result));
    }
    modal(name,verdict(result),pre(result));
  });
}
function desktopOptions(result,decision) {
  if(result.status!=="READY") return {notice:verdict(result),choices:[]};
  const titles={open:t("Открыть","Open"),discuss:t("Обсудить","Discuss"),execute:t("Выполнить","Execute"),
    plan:t("Создать план","Plan")};
  const hints={
    CODEX_VERSION:t("Версии Desktop и CLI не прошли совместную проверку.","This Desktop and CLI pair is unsupported."),
    DESKTOP_INTENT_REQUIRED:t("Клиент не подтверждает режим чата.","The client cannot confirm the thread intent."),
    DESKTOP_LOOKUP_REQUIRED:t("Клиент не поддерживает поиск исхода.","The client cannot look up the outcome."),
    DESKTOP_PLAN_UNAVAILABLE:t("Клиент не поддерживает связанное планирование.","The client does not support linked planning."),
    DESKTOP_HISTORY_REQUIRED:t("Нужны сведения об очереди и последнем ходе.","Queue and turn history are required.")
  };
  const choices=[],messages=[];
  for(const [key,title] of Object.entries(titles)) {
    const capability=result.capabilities[key];
    const reasons=key==="execute"&&capability.available&&decision&&decision.status!=="READY"
      ?decision.reasons:capability.reasons;
    if(capability.available&&!reasons.length) choices.push([key,title]);
    else messages.push(row(title,...reasons.map(r=>row(code(r.code),hints[r.code]??(r.message!==r.code&&r.message)))));
  }
  return {notice:stack(eyebrow(t("Недоступно в Desktop","Unavailable in Desktop")),messages),choices};
}
function contextButton(unit) {
  const name=t("Контекст","Context");
  return button(name,()=>run(async()=>{
    const modes=catalog.operations.find(op=>op.id==="context").modes;
    const mode=select(t("Объём","Scope"),modes.map(m=>[m,m]),"adaptive");
    const manual=row(mode,button(t("Показать","Show"),()=>inspect(name,"context",{unit,mode:mode.value}),"primary"));
    if(!catalog.capabilities?.desktop)
      return modal(name,manual,muted(t("Desktop не подключён","Desktop not connected")));
    const result=await api("tools",{tool:"desktop",mode:"inspect"});
    const decision=detail.eligible.find(e=>e.id===unit)?.decisions.begin;
    const {choices,notice}=desktopOptions(result,decision);
    if(!choices.length) return modal(name,manual,notice);
    const thread=field(t("ID чата","Thread ID"));
    const intent=select(t("Действие Desktop","Desktop action"),choices,choices[0][0]);
    modal(name,manual,notice,fold("Desktop",thread,intent,button(t("Проверить доступ","Check access"),()=>{
      const input={tool:"desktop",mode:"preview",id:plan.id,unit,thread:thread.control.value.trim(),intent:intent.value};
      if(input.intent==="plan") {
        if(!input.thread) return thread.control.focus();
        return create("propose",input.thread);
      }
      toolView("Desktop",input,{...input,mode:"apply"});
    })));
  }),"flat");
}

function explore() {
  const name=t("Исследовать","Explore");
  const query=field(t("Правила и решения","Rules and decisions"),"",false,false);
  const results=stack();
  const search=()=>run(async()=>{
    const result=await read("explore",{query:query.control.value.trim()});
    const group=(name,rows)=>rows?.length>0&&stack(title(name),rows.map(item=>card(
      row(code(item.source??item.plan),code(item.id??item.section),item.area),pre(item.text??item.name??""),
      item.plan&&button(t("Открыть план","Open plan"),()=>run(async()=>{
        dialog.close();page="overview";await load(item.plan);
      })))));
    results.replaceChildren(stack(verdict(result),result.partial&&muted(t("Результаты неполные","Partial results")),
      result.unavailable?.length>0&&pre(result.unavailable),
      group(t("Правила","Rules"),result.rules),group(t("Решения","Decisions"),result.decisions),
      group(t("Варианты","Alternatives"),result.alternatives),group(t("Вопросы","Questions"),result.questions),
      result.status==="READY"&&![result.rules,result.decisions,result.alternatives,result.questions].some(r=>r?.length)
        &&muted(t("Совпадений нет","No matches"))));
  });
  modal(name,row(query,button(t("Найти","Search"),search,"primary")),results);
}

function importMarkdown() {
  const name=t("Импорт Markdown","Import Markdown");
  const file=field(t("Путь к Markdown","Markdown path"));
  const inspect=()=>run(async()=>{
    const path=file.control.value.trim();
    const result=await read("inspectImport",{path});
    if(!result.proposals) return modal(name,verdict(result),file,choose);
    const goal=field(t("Цель","Goal"));
    const ids=result.proposals.map(({line,id})=>field(t("ID строки ","ID for line ")+line,id));
    modal(name,code(path),verdict(result),
      muted(t("Создастся отдельный черновик. Все задачи начнутся без отметок о выполнении.",
        "A separate draft will be created. All tasks will start pending.")),
      formFor(()=>run(async()=>{
        const mapping=Object.fromEntries(ids.map((node,i)=>[i,node.control.value.trim()]));
        const current=await read("inspectImport",{path,mapping});
        if(current.status!=="READY") return dialog.querySelector("[role=alert]").replaceChildren(verdict(current));
        if(current.source!==result.source) return modal(name,muted(t("Файл изменился. Сверьте строки заново.",
          "The file changed. Review the rows again.")),file,choose);
        await showPreview({action:"propose",goal:goal.control.value.trim(),importSource:{path,mapping,digest:current.digest}});
      }),goal,...result.proposals.map(({title},i)=>row(ids[i],title))));
  });
  const choose=button(t("Предложить ID","Suggest IDs"),inspect,"primary");
  modal(name,file,choose);
}

function continuePlanning() {
  const name=t("Продолжить планирование","Continue planning");
  run(async()=>{
    const result=await read("continue",{id:plan.id});
    if(!result.plan) return modal(name,verdict(result));
    const current=result.plan;
    function open(node) {
      const role=node.role??node.id;
      const tasks=role==="tasks";
      const doc=current.documents[role];
      const structured=!tasks&&(node.sections?.length||doc?.sections);
      const initial=typeof doc==="string"?doc:doc?.text??node.template??"";
      const content=field(tasks?t("Задачи · JSON","Tasks · JSON"):t("Текст документа","Document text"),
        tasks?text(current.units):initial,true);
      const parts=structured?field(t("Разделы · JSON","Sections · JSON"),
        text({...Object.fromEntries((node.sections??[]).map(k=>[k,""])),...doc?.sections}),true):null;
      const reason=field(t("Причина","Reason"));
      modal(node.id,revisionForm(result,base=>{
        const value=content.control.value;
        const next=typeof doc==="object"||parts?{...(typeof doc==="object"?doc:{}),text:value,
          ...(parts&&{sections:JSON.parse(parts.control.value)})}:value;
        const change=tasks?{units:JSON.parse(value)}:{documents:{...base.documents,[role]:next}};
        return {change,reason:reason.control.value.trim()};
      },content,parts,reason));
    }
    modal(name,verdict(result.planning),...(result.nextNodes??[]).map(node=>card(
      row(code(node.id),button(t("Открыть ","Open ")+node.id,()=>open(node))),node.template&&pre(node.template),raw(node))));
  });
}

function plans() {
  const body=stack();
  const search=field(t("Поиск по названию, ID или цели","Search by name, ID or goal"),"",false,false);
  function update() {
    const matches=(index.plans??[]).filter(p=>[p.id,p.title,p.goal].join(" ").toLowerCase().includes(search.control.value.toLowerCase()));
    body.replaceChildren(...matches.map(p=>card(between(row(code(p.id),badge(p.status)),muted(p.done+" / "+p.total)),
      between(title(p.title),button(t("Открыть","Open"),()=>run(async()=>{page="overview";filter="";await load(p.id);}))),muted(p.goal))));
    if (!matches.length && !index.partial) body.append(muted(index.plans?.length?t("Совпадений нет","No matches"):t("Нет планов","No plans")));
  }
  search.control.oninput=update;
  update();
  return stack(between(search,row(button(t("Исследовать","Explore"),explore),
    button(t("Импорт Markdown","Import Markdown"),importMarkdown),button(label("propose"),()=>create("propose")))),body);
}
function overview() {
  const {execution,confirmed}=detail.axes;
  const progress=el("progress");
  progress.max=execution.total||1;
  progress.value=execution.done;
  progress.setAttribute("aria-label",t("Выполнено","Complete"));
  const summary=panel(row(eyebrow(plan.schema),muted("· ",plan.workflow)),title(plan.title),muted(plan.goal),
    plan.blockReason,between(muted(t("Выполнено","Complete")),code(execution.done+" / "+execution.total)),progress,
    between(muted(t("Подтверждено","Confirmed")),code(confirmed.done+" / "+confirmed.total)));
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
  return stack(el("div","hero",summary,focus),row(button(t("Продолжить планирование","Continue planning"),continuePlanning)),
    detail.planning.status!=="READY"&&panel(verdict(detail.planning)),
    detail.planning.nextNodes?.length>0&&fold(t("Следующие документы","Next documents"),pre(detail.planning.nextNodes)),
    fold(t("Действия с планом","Plan actions"),row(button(label("revise"),()=>revise()),button(label("follow-up"),()=>create("follow-up")),
      button(label("rollback"),()=>create("rollback")),
      ...["activate","block","resume","cancel","reopen","archive","restore","revert","supersede","layout","transfer"].map(a=>actionButton(a)))));
}
function unitDecision(u) { return detail.eligible.find(e=>e.id===u.id); }
function startButton(u,css="") {
  const action=u.progress==="in_progress"?"finish":"begin";
  const b=actionButton(action,{unit:u.id},css);
  b.disabled=unitDecision(u)?.decisions[action]?.status!=="READY";
  return b;
}
function unitActions(u) {
  const props={unit:u.id};
  const controls=row();
  if (unitDecision(u)) {
    controls.append(startButton(u));
    if (u.progress!=="in_progress") {
      const finish=actionButton("finish",props);
      finish.disabled=unitDecision(u).decisions.finish.status!=="READY";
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
    decision&&row(eyebrow(label(decision.assignment)),decision.blocked&&badge("BLOCKED")),
    decision&&decision.status!=="READY"&&verdict(decision),
    decision?.status==="READY"&&decision.decisions.finish.status!=="READY"&&verdict(decision.decisions.finish),unitActions(u));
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
        const action=progress==="done"?"finish":"begin";
        if (moving && moving.progress!==progress && unitDecision(moving)?.decisions[action]?.status==="READY")
          preview({action,id:plan.id,unit:moving.id});
      };
    }
    box.append(lane);
  }
  return box;
}
function compare(visible) {
  if(!comparison?.revisions) return verdict(comparison);
  const {baseKind,baseRevision,targetRevision,revisions}=comparison;
  const options=revisions.map(id=>[id,id.slice(0,12)]);
  const kinds=[["previous",t("Предыдущая","Previous")],["accepted",t("Принятая","Accepted")],
    ["reviewed",t("Последнее ревью","Last review")]];
  const baseName=t("Базовая редакция","Base revision"),targetName=t("Целевая редакция","Target revision");
  const refresh=()=>run(async()=>{
    const choice=kinds.some(([id])=>id===base.value)?{baseKind:base.value}:{baseRevision:base.value};
    try {comparison=await read("compare",{id:plan.id,...choice,targetRevision:target.value});}
    finally {
      if(page==="review") render();
      else box.replaceWith(compare(visible));
    }
  });
  const base=select(baseName,[...kinds,...options],baseKind==="explicit"?baseRevision:baseKind,refresh);
  const target=select(targetName,options,targetRevision,refresh);
  const box=stack(row(el("label","",baseName,base),el("label","",targetName,target)));
  if(comparison.status!=="READY") {
    if(comparison.reasons.some(r=>r.code==="REVISION_UNAVAILABLE"))
      box.append(muted(baseKind==="previous"&&revisions.includes(targetRevision)?
        t("Нет предыдущего снимка","No previous snapshot"):t("Снимок недоступен","Snapshot unavailable")));
    box.append(verdict(comparison));
    return box;
  }
  if(baseKind!=="explicit") box.append(muted(baseName+" · "+baseRevision.slice(0,12)));
  const rows=[...comparison.added,...comparison.removed,...comparison.changed]
    .filter(r=>!visible||r.kind==="units"&&visible.has(r.id))
    .map(r=>[code(r.kind+" · "+r.id),
      r.beforeIndex===undefined?pre(r.before??"—"):stack(eyebrow("№ "+(r.beforeIndex+1)),pre(r.before)),
      r.afterIndex===undefined?pre(r.after??"—"):stack(eyebrow("№ "+(r.afterIndex+1)),pre(r.after))]);
  box.append(rows.length?table(["ID",t("Было","Before"),t("Стало","After")],rows):
    muted(baseRevision===targetRevision?t("Различий нет","No differences"):t("Совпадений нет","No matches")));
  return box;
}
function edgeCondition({condition,id}) {
  const conditions={
    done:["завершение","completion"],implemented:["реализация","implementation"],verified:["проверка","verification"],
    reviewed:["ревью","review"],delivered:["поставка","delivery"],accepted:["приёмка","acceptance"],
    released:["выпуск","release"],deployed:["развёртывание","deployment"],published:["публикация","publication"],
    closed:["закрытие","closure"]
  };
  if(!Object.hasOwn(conditions,condition)) return t("Условие ","Condition ")+condition;
  const name=t(...conditions[condition]);
  return (en?"Requires "+name+" of ":"Требуется "+name+" ")+id+" ("+condition+")";
}
function graph(units,ids) {
  const targets=new Map();
  const edges=[];
  const nodes=units.map(u=>{
    const heading=el("h3","",u.id+" · "+u.title);
    heading.tabIndex=-1;
    targets.set(u.id,heading);
    const incoming=detail.dependencies[u.id];
    const links=incoming.map(edge=>{
      const predecessor=ids.has(edge.id)?button(edge.id,()=>targets.get(edge.id).focus(),"predecessor"):
        muted(edge.id," · ",t("Вне выборки","Outside filter"));
      if(ids.has(edge.id)) predecessor.setAttribute("aria-label",t("Перейти к предшественнику ","Go to predecessor ")+edge.id);
      const reason=edge.reasons.map(r=>r.code).join(", ");
      const condition=edgeCondition(edge);
      edges.push(el("li","",u.id,t(" зависит от "," depends on "),edge.id," · ",condition,
        " · ",label(edge.status),reason&&" · "+reason));
      return el("div","edge",row(predecessor,"→",code(u.id),muted(condition)),verdict(edge));
    });
    const admission=unitDecision(u);
    const decision=admission?.status==="READY"?admission.decisions.finish:admission;
    const reasons=decision?.reasons.filter(r=>!incoming.some(edge=>edge.reasons.some(e=>e.code===r.code&&e.target===r.target)));
    return card(heading,links.length?links:muted(t("Нет локальных зависимостей","No local dependencies")),
      reasons?.length>0&&stack(eyebrow(t("Допуск к работе","Admission")),verdict({...decision,reasons})),unitActions(u));
  });
  return stack(...nodes,edges.length>0&&fold(t("Связи текстом","Dependencies as text"),el("ul","",edges)));
}
function representation(units,ids,narrowed) {
  if (view==="compare") return compare(narrowed?ids:undefined);
  if (view==="markdown") {
    const files=Object.entries(detail.markdown??{});
    const rows=files.map(([path,body])=>[path,narrowed?
      body.split("\n").filter(line=>ids.has(/^- \[.\] .* <!-- unit:([\w.-]+) -->\r?$/.exec(line)?.[1])).join("\n"):body]);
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
  if (view==="graph") return graph(units,ids);
  if (view==="tree") {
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
  const assignment=select(t("Назначение","Assignment"),[["all",t("Все","All")],
    ...["mine","other","free","BLOCKED"].map(k=>[k,label(k)])],assignmentFilter,value=>{assignmentFilter=value;update();});
  function update() {
    const units=plan.units.filter(u=>(page!=="mine"||unitDecision(u) &&
      (assignment.value==="all"||assignment.value===unitDecision(u).assignment||
        assignment.value==="BLOCKED"&&unitDecision(u).blocked))&&
      [u.title,u.id,u.criterion].join(" ").toLowerCase().includes(filter.toLowerCase()));
    const ids=new Set(units.map(u=>u.id));
    const narrowed=page==="mine"||filter.length>0;
    body.replaceChildren(units.length||view==="compare"||!narrowed?representation(units,ids,narrowed):
      muted(t("Совпадений нет","No matches")));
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
  return panel(between(title(t("Задачи и этапы","Tasks and stages")),row(search,page==="mine"&&assignment,mode)),body);
}

function history(action) {
  const events=Array.isArray(detail.history)?detail.history:[];
  const matches=events.filter(e=>e&&(!action||action===e.action));
  if (!matches.length) return muted(t("Записей пока нет","No entries yet"));
  return stack(...matches.reverse().map(e=>card(between(row(el("strong","",label(e.action)),code(e.unit),e.decision),
    muted(e.actor)),e.reason,muted(e.operationId),raw(e))));
}
function chooseDelivery() {
  run(async()=>{
    const result=await read("candidates",{id:plan.id});
    modal(t("Кандидаты","Candidates"),verdict(result),...(result.candidates??[]).map(({source,key,target,externalId,units})=>
      card(row(code(source),code(externalId),code(target)),muted(units.join(", ")),
        button(label("link"),()=>preview({action:"link",id:plan.id,source,key,target,externalId})))));
  });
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
      if(comparison?.targetRevision!==detail.revisions.intent)
        return panel(title(t("Только просмотр","Read only")),compare(),
          muted(t("Для отзыва выберите текущую редакцию.","Select the current revision to review it.")),
          button(t("К текущей редакции","Show current revision"),()=>run(()=>load())));
      return panel(title(plan.title),muted(plan.goal),compare(),
        row(actionButton("review",{decision:"approved"},"primary",label("approved")),
          actionButton("review",{decision:"rejected"},"",label("rejected")),
          button(t("Сверить внешнее ревью","Check external review"),()=>request("review",{},true))),...detail.reviews.map(r=>card(row(code(r.id),r.decision),pre(r.remarks??[]))),history("review"));
    case "checks":
      return panel(title(t("Подбор проверок","Check selection")),verdict(detail.checks),
        !plan.checks.length&&muted(t("Проверки в плане не заданы","No checks defined in this plan")),
        plan.checks.map(c=>card(row(code(c.id),c.type,c.unit),raw(c))),
        raw(detail.checks),checkControls(),row(
          detail.checkTypes&&button(t("Добавить проверку","Add check"),addCheck),
          button(t("Изменить проверки","Edit checks"),()=>revise("checks"))));
    case "delivery":
      return panel(title(t("Условия поставки","Delivery rules")),
        catalog.policy?.delivery?pre(catalog.policy.delivery):muted(t("Поставка не настроена","Delivery is not configured")),
        verdict(detail.delivery),
        detail.axes.delivery.observedAt&&muted(detail.axes.delivery.known?t("Наблюдение","Observation"):
          t("Актуальность неизвестна · последнее наблюдение","Current status unknown · last observation"),
          " · ",label(detail.axes.delivery.state)," · ",detail.axes.delivery.observedAt),
        pre(detail.links),
        row(button(t("Кандидаты","Candidates"),chooseDelivery),actionButton("link")),
        row(actionButton("deliver"),...plan.units.filter(u=>u.kind==="stage"&&!u.retired)
          .map(u=>actionButton("deliver",{unit:u.id},"",u.id))),history("deliver"));
    case "acceptance":
      return panel(title(t("Готовность к закрытию","Completion decision")),verdict(detail.completion),raw(detail.completion),pre(detail.axes),
        detail.completion.used?.exceptions?.length>0&&card(title(t("Применённые исключения","Applied exceptions")),
          pre(detail.completion.used.exceptions)),
        row(actionButton("accept"),actionButton("complete",{},"primary")),
        detail.partialDecisions.map(d=>card(code(d.scope.kind+" · "+d.scope.id),verdict(d))),
        detail.acceptances.length>0&&title(t("История голосов","Voting history")),
        detail.acceptances.map(r=>{
          const scope=r.scope??r.subject;
          const previous=r.generation!=null&&r.generation!==plan.generation;
          return card(row(code(typeof scope==="string"?scope:scope.kind+" · "+scope.id),code(r.id),
            r.decision==="approved"?t("Одобрено","Approved"):r.decision==="rejected"?t("Отклонено","Rejected"):"—",
            r.superseded&&muted(t("Заменено","Superseded")),r.revoked&&muted(t("Отозвано","Revoked")),
            previous&&muted(t("Прежнее поколение ","Earlier generation ")+r.generation),
            !previous&&r.revision!==detail.revisions.intent&&muted(t("Другая редакция","Different revision"))),raw(r));
        }),history("accept"));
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
function toolView(name,input,apply,resume) {
  run(async()=>{
    const result=await api("tools",input);
    const confirmation=apply&&result.digest&&result.status==="READY"?{...apply,digest:result.digest,operationId:result.operationId??apply.operationId}:null;
    const settings=input.tool==="settings";
    const planning=input.tool==="desktop"&&input.intent==="plan";
    const bind=input.tool==="desktop"&&input.intent==="bind-planning";
    const body=input.tool==="workspace"&&result.scenarios?workspaceSummary(result):
      settings?settingsResult(result,confirmation):bind&&confirmation?
      stack(title(t("Привязать чат","Bind thread")),code(input.thread),
        muted(t("Привязка разрешит планирование в этом сеансе и отменит прежние просмотры. Сообщение не отправляется.",
          "Binding enables planning in this session and invalidates earlier previews. No message is sent.")),raw(result)):
      planning&&confirmation?
      stack(title(t("Дизайн","Design")),pre(input.candidate),pre(result.independentReview),
        title(t("Точный текст","Exact text")),pre(result.text),raw(result)):
      stack(pre(result),confirmation&&pre(confirmation));
    function manual(reply) {
      if(input.tool!=="desktop") return null;
      if(reply.nextActions?.some(action=>action==="list"||action==="recover"))
        return button(t("К диагностике","Diagnostics"),()=>{dialog.close();page="diagnostics";run(()=>load());});
      if(reply.nextActions?.includes("bind-planning")) {
        const name=t("Привязать чат","Bind thread");
        const request={tool:"desktop",mode:"preview",intent:"bind-planning",thread:input.thread};
        return row(button(name,()=>toolView(name,request,{...request,mode:"apply"},()=>toolView("Desktop",input,apply))),
          button(label("propose"),()=>create("propose")));
      }
      if(reply.nextActions?.includes("propose"))
        return button(label("propose"),()=>create("propose"));
      if(reply.nextActions?.includes("context"))
        return button(t("Контекст","Context"),()=>inspect(t("Контекст","Context"),"context",{id:input.id,unit:input.unit,mode:"adaptive"}));
    }
    const consents=[];
    function consent(key,label,value=true) {
      const input=el("input");
      input.type="checkbox";
      input.onchange=()=>{
        confirmation[key]=input.checked?value:undefined;
        confirm.disabled=consents.some(item=>!item.control.checked);
      };
      consents.push(el("label","row",input,label));
    }
    if(confirmation && input.tool==="desktop" && result.intent!=="open" && result.permissions==="desktop-current")
      consent("acceptDesktopPermissions",t("Разрешаю использовать текущие права Desktop","Allow current Desktop permissions"));
    if(planning && confirmation) {
      consent("acceptDesign",t("Подтверждаю дизайн","Approve design"),result.designDigest);
      consent("acceptText",t("Подтверждаю точный текст черновика","Approve exact draft text"),result.textDigest);
    }
    const confirm=confirmation&&button(t("Подтвердить","Confirm"),()=>{
      run(async()=>{
        const reply=await api("tools",confirmation);
        if(settings&&reply.status==="READY"&&confirmation.change.language) sessionStorage.removeItem("lang");
        modal(name,verdict(reply),settings?settingsResult(reply):pre(reply),manual(reply),
          resume&&reply.status==="READY"&&button(t("Вернуться к кандидату","Return to candidate"),resume));
        await load();
        if(settings) modal(t(...sections.settings),verdict(reply),settingsResult(reply));
      },confirmation.operationId);
    },"primary");
    if(confirm) confirm.disabled=consents.length>0;
    modal(name,verdict(result),body,manual(result),...consents,confirm);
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
  return fold(name,muted(t("Изменения действуют только в этом экземпляре.","Changes apply to this instance only.")),
    button(t("Проверить настройки","Validate configuration"),()=>toolView(name,{tool:"extensions",mode:"validate"})),
    ...(catalog.extensions??[]).map(mod=>card(row(code(mod.id),code(mod.kind)),pre(mod),
      button(t("Сведения","Inspect"),()=>toolView(name,{tool:"extensions",mode:"inspect",id:mod.id})),
      mod.declaration?muted(t("Из файла проекта","From project file")):button(mod.enabled?t("Отключить","Disable"):t("Включить","Enable"),()=>{
        const input={tool:"extensions",mode:mod.enabled?"disable":"enable",id:mod.id};
        toolView(name,input,input);
      }))));
}
function configurePlan() {
  const choices=(title,key,available)=>select(title,[...new Set([plan[key],...available])].map(k=>[k,k]),plan[key]);
  const policy=catalog.policy;
  const schema=choices(t("Схема","Schema"),"schema",policy.allowedSchemas??["lightweight","standard","strict","enterprise"]);
  const workflow=choices(t("Процесс","Workflow"),"workflow",policy.allowedWorkflows??["quick","guided","spec-driven","superpowers"]);
  const templates=Object.keys(policy.templates??{});
  const template=select(t("Шаблон","Template"),[["","—"],...templates.map(k=>[k,k])],"");
  const reason=field(t("Причина","Reason"));
  modal(t("Настройки плана","Plan settings"),revisionForm(detail,current=>{
    const change={schema:schema.value,workflow:workflow.value};
    if(template.value) {
      if(Object.hasOwn(current.documents,template.value)) throw Error(t("Документ уже существует","Document already exists"));
      change.documents={...current.documents,[template.value]:policy.templates[template.value]};
    }
    return {reason:reason.control.value.trim(),change};
  },schema,workflow,template,reason));
}
function catalogForm(op,desktop) {
  const {id,kind,parameters}=op;
  if(id==="desktop"&&!desktop) return run(async()=>catalogForm(op,await api("tools",{tool:id,mode:"inspect"})));
  const tool=kind==="tool";
  const modes=op.modes.filter(mode=>mode!=="apply");
  const mode=tool&&select(t("Режим","Mode"),modes.map(m=>[m,m]),modes[0]);
  const initial=Object.fromEntries(parameters.filter(p=>p.required&&!p.when&&p.name!=="mode")
    .map(p=>[p.name,p.name==="id"&&kind!=="tool"?plan?.id??"":p.values?.[0]??""]));
  const json=field(t("Параметры · JSON","Parameters · JSON"),text(initial),true);
  function parametersInput() {
    const input=JSON.parse(json.control.value);
    if(!input||typeof input!=="object"||Array.isArray(input)||Object.keys(input).some(k=>!op.inputs.includes(k)))
      throw Error(t("Проверьте имена полей","Check parameter names"));
    return input;
  }
  const form=id==="revise"?revisionForm(detail,parametersInput,json):formFor(()=>{
    const input=parametersInput();
    if(kind==="read") return run(async()=>{
      const result=await read(id,input);
      modal(id,verdict(result),pre(result));
    });
    if(kind==="change") return preview({...input,action:id});
    if(kind==="recovery") {
      delete input.digest;
      return preview(input,true);
    }
    const request={...input,tool:id,mode:mode.value};
    if(request.mode==="recover") {
      return modal(id,pre(request),button(t("Подтвердить восстановление","Confirm recovery"),()=>toolView(id,request)));
    }
    // Исключаем подтверждение из первого запроса, даже если его вставили вместе с JSON.
    delete request.digest;
    if(id==="migrate"&&request.mode==="preview") request.operationId??=crypto.randomUUID();
    const apply=request.mode==="preview"?{...request,mode:"apply"}:
      ["enable","disable","rollback"].includes(request.mode)?request:null;
    toolView(id,request,id==="migrate"&&!catalog.migrationWrite?null:apply);
  },mode,json);
  if(tool||kind==="read") form.querySelector("button").textContent=t("Запросить просмотр","Inspect");
  modal(id,desktop&&desktopOptions(desktop).notice,muted(t("Обязательные поля отмечены звёздочкой. Условия указаны в скобках.",
    "Required fields are starred. Conditions are in parentheses.")),
    row(...parameters.map(p=>code(p.name+(p.required?" *":"")+(p.when?" ("+p.when+")":"")+
      (p.values?" · "+p.values.join(", "):"")))),
    id==="migrate"&&!catalog.migrationWrite&&muted(t("Для записи нужна изолированная копия. Доступны просмотр и сверка.",
      "Writes require an isolated copy. Preview and verification are available.")),form);
}
function catalogEntry(op) {
  const control=route=>button(route.id,()=>catalogForm(route));
  if(op.available) return row(control(op),muted(op.kind," · ",op.inputs.join(", ")));
  return card(row(code(op.id),...op.reasons.map(reason=>code(reason.code)),
    op.id==="desktop"?t("Desktop не подключён","Desktop not connected"):t("Пространство не подключено","Workspace not connected")),
    row(button(t("Сверить доступ","Inspect access"),()=>toolView(op.id,{tool:op.id,mode:"inspect"})),
      muted(t("Доступно","Available")),...op.alternatives.map(id=>control(catalog.operations.find(route=>route.id===id)))));
}
const preferenceNames=()=>({language:t("Язык проекта","Project language"),layout:t("Раскладка новых планов","New plan layout")});
const preferenceValues=()=>({ru:"Русский",en:"English",file:t("Один файл","Single file"),directory:t("Каталог","Directory")});
function settingsResult(result,confirmation) {
  if(!result.change) return raw(result);
  const fields=preferenceNames(),values=preferenceValues();
  return stack(!confirmation&&title(t("Настройки сохранены","Settings saved")),
    ...Object.keys(result.change).map(key=>row(eyebrow(fields[key]),values[result.previous[key].value],"→",values[result.change[key]])),
    ...result.changes.map(c=>code(c.path)),
    confirmation&&muted(t("Подтверждение до ","Confirm by ")+new Date(result.expiresAt).toLocaleTimeString()),
    raw(result));
}
function settingsForm() {
  if(!preferences) return muted(t("Загрузка настроек…","Loading settings…"));
  if(preferences.status!=="READY") return verdict(preferences);
  const fields=preferenceNames();
  const sources={default:t("По умолчанию","Default"),local:".planstage/core.yaml",policy:t("Политика сервера","Server policy")};
  const values=preferenceValues();
  const controls={};
  const preview=button(t("Просмотреть изменения","Preview changes"),()=>{
    const input={tool:"settings",mode:"preview",change:changes()};
    toolView(t(...sections.settings),input,{...input,mode:"apply"});
  },"primary");
  function changes() {
    return Object.fromEntries(Object.entries(controls).filter(([key,control])=>!control.disabled&&
      control.value!==preferences.settings[key].value).map(([key,control])=>[key,control.value]));
  }
  preview.disabled=true;
  const rows=Object.entries(fields).map(([key,name])=>{
    const field=preferences.settings[key];
    const control=select(name,field.choices.map(value=>[value,values[value]]),field.value,
      ()=>{preview.disabled=!Object.keys(changes()).length;});
    controls[key]=control;
    control.disabled=field.status!=="READY";
    return stack(el("label","",name,control),muted(sources[field.source]),control.disabled&&stack(
      muted(field.source==="policy"?t("Значение закреплено сервером.","The server fixes this value."):
        t("Право manageSettings не подтверждено.","The manageSettings permission is missing.")),verdict(field)));
  });
  return card(el("div","split",rows),muted(t("Уже созданные планы сохранят свою раскладку.",
    "Existing plans keep their layout.")),row(preview));
}
function configuration() {
  if (catalog.status!=="READY") return panel(verdict(catalog));
  if (page==="settings") return panel(title(catalog.project),muted(t("Политика сервера и .planstage/core.yaml","Server policy and .planstage/core.yaml")),
    settingsForm(),fold(t("Политика проекта","Project policy"),pre(catalog.policy)),clientTools(),extensionTools(),muted(t("Настройки источников и полномочий меняет владелец проекта вне браузера.",
      "The project owner manages providers and permissions outside the browser.")));
  return panel(title(t("Операции ядра","Core operations")),
    fold(t("Доступность и параметры","Availability and parameters"),...catalog.operations.map(catalogEntry)),
    plan&&button(t("Схема, процесс и шаблоны","Schema, workflow and templates"),()=>configurePlan()),
    detail?.checkTypes&&fold(t("Типы проверок","Check types"),row(...detail.checkTypes.map(c=>code(c)))),
    plan&&row(eyebrow(t("Схема","Schema")),plan.schema,eyebrow(t("Процесс","Workflow")),plan.workflow),
    plan&&row(button(label("revise"),()=>revise()),button(t("Документы","Documents"),()=>revise("documents"))),raw(catalog));
}
function workspaceSummary(result) {
  const {projects,total,scenarios,plans,acceptance,conflicts,warnings}=result;
  const pair=({from,to})=>row(code(from.project+"/"+from.plan+"/"+from.id),"↔",code(to.project+"/"+to.plan+"/"+to.id));
  return stack(title(t("Проекты","Projects")+" · "+projects.length+" / "+total),
    projects.map(({id,status,update,freshness})=>card(row(code(id),badge(status),code(update)),
      muted(freshness.source??t("Источник неизвестен","Unknown source")," · ",
        freshness.observedAt??t("Время неизвестно","Unknown time")),
      plans.filter(p=>p.project===id).map(p=>row(code(p.id),badge(p.status))))),
    conflicts.length>0&&stack(title(t("Противоречия","Conflicts")),conflicts.map(pair)),
    warnings.length>0&&stack(title(t("Возможные дубликаты","Possible duplicates")),warnings.map(pair)),
    scenarios.map(s=>card(row(code(s.id),code(s.status)),verdict(s),
      s.basis.map(b=>row(code(b.project),code(b.target),code(b.contract),code(b.revision),code(b.proof))))),
    row(title(t("Общая приёмка","Overall acceptance")),code(acceptance.status),
      acceptance.accepted?t("Принято","Accepted"):t("Нет подтверждения приёмки","Acceptance unconfirmed")),raw(result));
}
function workspaceTools() {
  const name=t("Рабочее пространство","Workspace");
  const steps=field(t("Шаги обновления · JSON","Update steps · JSON"),"[]",true);
  const original=field(t("Исходное подтверждение · JSON","Original confirmation · JSON"),"",true);
  return fold(name,button(t("Сверить проекты","Inspect projects"),()=>toolView(name,{tool:"workspace",mode:"inspect"})),
    formFor(()=>{
      const input={tool:"workspace",mode:"preview",steps:JSON.parse(steps.control.value)};
      toolView(name,input,{...input,mode:"apply"});
    },steps),
    fold(t("Продолжить прерванное обновление","Resume interrupted update"),original,
      button(label("recover"),()=>{
        try {
          const {steps,operationId,digest}=JSON.parse(original.control.value);
          toolView(name,{tool:"workspace",mode:"recover",operationId,steps,digest});
        } catch {message(t("Проверьте JSON подтверждения","Check the confirmation JSON"),"negative");}
      })));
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
  return panel(row(button(t("Проверить проект","Check project"),()=>inspect("Doctor","doctor")),
    catalog.capabilities?.registry&&muted(t("Реестр подключён","Registry connected")),
    catalog.operations?.find(op=>op.id==="workspace")?.available?workspaceTools():
      muted(t("Рабочее пространство не подключено. Доступны локальные планы.","Workspace unavailable. Use local plans."))),
    detail?.workspace&&pre(detail.workspace),title(t("Восстановление","Recovery")),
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
