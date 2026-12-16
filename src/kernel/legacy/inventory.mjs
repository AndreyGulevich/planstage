import { readdirSync, readFileSync } from "node:fs";
import { roots, safe, stat } from "../../config/roots.mjs";
import { resolveProject } from "../../config/resolve.js";
import { checkConnection } from "../../core/registry.js";
import { catalog, planStates } from "../../storage/catalog.js";
import { settingsDir } from "../../storage/profiles.mjs";
import { read, assertNoDeliveryMigration } from "../../storage/transactions.mjs";
import { checkedRegistry } from "../../storage/registry.js";
import { gitIdentity, marker, hash as sha256 } from "../../storage/git-files.mjs";
import { readBinding, localRegistry } from "../../storage/git-registry.js";
import { links, isPending } from "../../storage/codex-links.mjs";
import { planningJournal } from "../../storage/planning-journal.mjs";
import { operations } from "../../application/operations.mjs";
import { managedBlock } from "../../application/update.js";
import { instructions } from "../../application/init.js";
import { settings } from "../project.mjs";
import { readManifest, installation, ManifestVersionError } from "../../application/installation.js";
import { hash, classifyPlan, activeDraft } from "../../application/enroll.mjs";
import { resolveDocument } from "../../application/document.js";
import { receipt } from "../../application/complete.js";
import { revision } from "../../markdown/entities.mjs";
import { yaml } from "../../schemas/registry.js";
import { readSelector } from "../../core/diagnostics.js";
import { requireThat, Refusal, reason } from "./decisions.mjs";
import { digest } from "../hash.mjs";
import { convert, equivalence } from "./model.mjs";

function inputFile(path,info,content) {
  requireThat(info?.isFile() && info.nlink===1,"UNSAFE_FILE");
  const bytes=content();
  return {path,mode:info.mode&0o777,sha256:sha256(bytes),bytes:bytes.toString("base64")};
}

function filesOf(storage,directory,manifest) {
  const {root,owners} = storage;
  const files = new Map();
  function add(name) {
    const path = safe(root,name);
    const info = stat(path);
    if (!info || files.has(name)) return;
    if (info.isDirectory()) {
      for (const child of readdirSync(path).sort()) add(name+"/"+child);
      return;
    }
    files.set(name,inputFile(name,info,()=>readFileSync(path)));
  }
  for (const name of ["config.yaml","manifest.json","schemas","types","core.yaml"]) add(directory+"/"+name);
  for (const name of Object.keys(manifest.hashes)) add(name);
  for (const {dir,assets,template} of owners.values()) {
    for (const state of [...planStates,"receipts"]) add(dir+"/"+state);
    add(template);
    add(assets);
    add(dir+"/README.md");
  }
  for (const name of [storage.integrations,...storage.related]) add(name);
  return [...files.values()].sort((a,b)=>a.path<b.path?-1:1);
}

async function connection(options,inventory) {
  const {root,registry} = options;
  const state = installation(root,registry);
  inventory.installation = state.kind;
  if (state.kind==="local-v2" || state.kind==="fresh") {
    requireThat(!registry,"UNBOUND_REGISTRY");
    return;
  }
  requireThat(state.kind==="connected",state.reason,state.kind==="uncertain"?"UNKNOWN":"BLOCKED");
  const {binding} = state;
  const {project,source,external} = binding;
  requireThat(external===!!registry,"REGISTRY_UNAVAILABLE","UNKNOWN");
  const adapter = checkedRegistry(registry??localRegistry(root,project),source);
  const snapshot = await adapter.read(project);
  const {protocol,scope,version,digest,state:current} = snapshot;
  inventory.registry = {project,source,scope,version,digest,protocol,phase:current.phase,
    assignments:current.assignments,clones:current.clones,open:Object.keys(current.open??{}),
    draftsOnly:!!current.draftsOnly,bindings:hash(binding)};
  requireThat(protocol===3 && binding.format===3,"LEGACY_REGISTRY");
  checkConnection(snapshot,binding,gitIdentity(root).clone);
  requireThat(current.phase==="active" && !Object.keys(current.open).length,"REGISTRY_BUSY");
  requireThat(!current.assignments.length,"ACTIVE_ASSIGNMENTS");
  const history = await operations({root,project,registry:adapter,guard:()=>{
    requireThat(hash(readBinding(root))===hash(binding),"BINDING_CHANGED");
  }});
  requireThat(history.status==="READY" && history.operations.every(o=>o.state==="finished"),
    "UNRESOLVED_OPERATION","UNKNOWN");
  inventory.registry.operations = history.operations;
  requireThat((await adapter.read(project)).digest===digest,"REGISTRY_CHANGED");
  return {snapshot,binding};
}

function journals(root) {
  if (!marker(root)) return;
  const {dir,clone,instance} = gitIdentity(root);
  requireThat(!stat(safe(dir,"agent-plan-create.json")) && !stat(safe(dir,"agent-plan.lock")),
    "LEGACY_OPERATION_OPEN");
  const desktop = links(root,"0".repeat(64)).read();
  const planning = stat(safe(dir,"planstage-planning")) || stat(safe(dir,"planstage-planning.registered"))
    ? planningJournal(root).read() : {rows:[]};
  requireThat(!desktop.requests.some(r=>isPending(r.phase)) &&
    !planning.rows.some(r=>!["linked","cancelled"].includes(r.phase)) && !planning.checking?.length,
    "DESKTOP_PENDING","UNKNOWN");
  return {clone,instance,desktop:hash(desktop),planning:hash(planning)};
}

function receiptsOf(storage,record,enterprise,files) {
  const prefix = storage.owners.get(record.scope).dir+"/receipts/"+record.id+"/";
  return files.filter(file=>file.path.startsWith(prefix)).map(({path,sha256})=>{
    const key = path.slice(prefix.length);
    requireThat(/^[a-f0-9]{64}\.json$/.test(key),"INVALID_RECEIPT");
    try {
      const result = receipt({...storage,portable:!enterprise},{...record,revision:revision(record.text)},
        {revision:key.slice(0,-5)});
      const value = result.receipt;
      if (value.version===1 && ("strategy" in value || "scope" in value)) throw Error();
      const series = value.facts.some(f=>f?.series);
      if (series && (!enterprise || value.strategy?.delivery!=="mr" || value.strategy.epic ||
        readSelector(record.text).schemaVersion!==2)) throw Error();
      return {id:record.id,path,sha256,version:value.version,historical:true,series,
        sourceRevision:value.sourceRevision,resultRevision:result.revision,matchesCurrent:result.matchesCurrent};
    } catch { throw new Refusal("INVALID_RECEIPT"); }
  });
}

function registration(record,plan,snapshot) {
  const {id,path,scope} = record;
  if (!snapshot) return requireThat(plan.schemaVersion===2,"UNREGISTERED_PLAN");
  const {state} = snapshot;
  if (plan.schemaVersion===2) {
    requireThat(classifyPlan(snapshot,id,path)==="legacy" && state.legacy[id].scope===scope,
      "LEGACY_BINDING_MISMATCH");
  } else {
    requireThat(!state.legacy[id] && (state.draftsOnly || classifyPlan(snapshot,id,path)==="managed"),
      "UNREGISTERED_PLAN");
    if (state.draftsOnly && !plan.composition.ownership) requireThat(activeDraft(plan),"INVALID_DRAFT");
    if (plan.composition.ownership) requireThat(!state.bases[id],"COORDINATION_CONFLICT");
  }
}

function selectedStorage(options,storage,resolved) {
  const {root,trusted} = options;
  const {config,profile,policy} = resolved;
  const resolve = text=>resolveDocument(root,text,trusted);
  return {...storage,profile,format:{schema:profile.id,family:profile.family,version:2},
    size:config.size??{},coordination:config.coordination,hooks:{},
    parse:text=>resolve(text).parsed,policy:()=>policy,resolveDocument:resolve,
    checkRules:()=>requireThat(hash(resolveProject(root,{},trusted).config)===hash(config),"RULES_CHANGED")};
}

export async function collect(options,preview) {
  const {root,trusted,render} = options;
  const directory = settingsDir(root);
  const {config,profile} = resolveProject(root,{},trusted);
  const storage = roots(root,config);
  const manifestPath = directory+"/manifest.json";
  const raw = read(root,manifestPath);
  let manifest = {hashes:{}};
  try {
    if (raw!==null) manifest = readManifest(raw,manifestPath);
  } catch (error) {
    if (error instanceof ManifestVersionError) throw new Refusal(error.code,"UNKNOWN");
    throw error;
  }
  const files = filesOf(storage,directory,manifest);
  const inventory = {configuration:{version:config.version,hash:hash(config),workflow:config.workflow,
    composition:config.composition,planDelivery:config.planDelivery,coordination:config.coordination},
    manifest:raw===null?null:{format:1,version:manifest.version,registryFormat:manifest.registryFormat},
    files:files.map(({bytes,...meta})=>meta),schemas:[{id:profile.id,version:1,digest:hash(profile)}],
    documents:[],receipts:[],issues:[]};
  const problems = inventory.issues;
  function report(error,path) {
    const code = error instanceof Refusal?error.message:error.code??"INVALID_LEGACY_DOCUMENT";
    problems.push({...reason(code),path,status:error.status??"BLOCKED"});
  }
  for (const [path,checksum] of Object.entries(manifest.hashes)) {
    const file=files.find(file=>file.path===path);
    const block=path===instructions && file && managedBlock(Buffer.from(file.bytes,"base64").toString("utf8"));
    const actual=path===instructions?(block && sha256(block.bytes)):file?.sha256;
    if(actual!==checksum) report(new Refusal("INSTALLATION_CHANGED"),path);
  }
  for (const file of files.filter(f=>f.path.startsWith(directory+"/schemas/"))) {
    if (!file.path.endsWith("/schema.yaml")) continue;
    const value = yaml(read(root,file.path),file.path);
    if (value.version!==1) report(new Refusal("UNSUPPORTED_SCHEMA"),file.path);
    inventory.schemas.push({path:file.path,version:value.version,digest:file.sha256});
  }
  let connectionInfo, unavailable = false;
  try {
    assertNoDeliveryMigration(root);
    inventory.journals = journals(root);
    connectionInfo = await connection(options,inventory);
  } catch (error) {
    unavailable = true;
    report(error instanceof Refusal?error:new Refusal("REGISTRY_UNAVAILABLE","UNKNOWN"));
  }
  const {snapshot,binding} = connectionInfo??{};
  const corePath = ".planstage/core.yaml";
  if(directory!==".planstage" && read(root,corePath)!==null) report(new Refusal("PROJECT_CHANGED"),corePath);
  let core,coreInputs;
  try {
    core=settings(root,{...options.coreOptions,project:binding?.project??options.project??config.composition?.projectId});
    coreInputs={[corePath]:core.raw,...core.declarationFiles};
    for(const [path,text] of Object.entries(coreInputs)) {
      const known=files.find(file=>file.path===path);
      if(known || path===corePath) {
        requireThat((known?.sha256??null)===(text===null?null:sha256(text)),"MIGRATION_SOURCE_CHANGED");
      } else files.push(inputFile(path,stat(safe(root,path)),()=>Buffer.from(text)));
    }
    files.sort((a,b)=>a.path<b.path?-1:1);
    inventory.files=files.map(({bytes,...meta})=>meta);
    inventory.core={version:3,policyDigest:digest(core.policy),authority:core.authority};
  } catch(error) {
    const code=error instanceof Refusal?error.message:error.message==="WRONG_PROJECT"?"PROJECT_CHANGED":
      error.message==="TRUSTED_POLICY_REQUIRED"?error.message:"CONFIG_INVALID";
    report(new Refusal(code,code==="TRUSTED_POLICY_REQUIRED"?"UNKNOWN":"BLOCKED"),corePath);
  }
  const project = binding?.project??core?.project??options.project??config.composition?.projectId??
    "local-"+digest(root).slice(0,20);
  if (core && core.project!==project || options.project && options.project!==project ||
      config.composition?.projectId && config.composition.projectId!==project)
    report(new Refusal("PROJECT_CHANGED"));
  const plans = [], outputs = {}, issues = [], ids = new Set();
  for (const {record,validStatus} of catalog(storage,undefined,undefined,issues,undefined,undefined,true)) {
    const {path,id,scope,status,text} = record;
    if (!record.slug && /^PLAN-\{\{YYYYMMDD-SLUG\}\}\.?$/.test(id??"") &&
      /\/active\/_(?:[\w-]+-)?template\.md$/.test(path) && !/schemaVersion:\s*[34]/.test(text)) continue;
    const row = {path,id,scope,status,revision:revision(text)};
    inventory.documents.push(row);
    try {
      requireThat(record.slug && id && validStatus && !ids.has(id),"INVALID_CATALOG");
      ids.add(id);
      row.version = readSelector(text).schemaVersion;
      const resolved = resolveDocument(root,text,trusted);
      const {parsed:{plan,diagnostics},policy,profile} = resolved;
      requireThat(plan && plan.id===id && plan.status===status && policy,"INVALID_LEGACY_PLAN");
      const invalid = diagnostics.find(d=>d.code!=="MISSING_SECTION");
      requireThat(!invalid,invalid?.code);
      row.policy = hash(policy);
      row.links = plan.links;
      row.profile = hash(profile);
      row.target = "docs/plans/"+id+".md";
      const receipts = receiptsOf(storage,record,profile.family==="enterprise",files);
      inventory.receipts.push(...receipts);
      if (unavailable) continue;
      registration(record,plan,snapshot);
      const candidate = convert({record,resolved,project,snapshot,binding,receipts});
      plans.push(candidate);
      if (preview) {
        const rendered = render(structuredClone(candidate));
        const prefix = "docs/plans/"+id;
        requireThat(typeof rendered?.[prefix+".md"]==="string" || typeof rendered?.[prefix+"/plan.md"]==="string",
          "INVALID_MIGRATION_OUTPUT");
        for (const [name,body] of Object.entries(rendered)) {
          requireThat(typeof body==="string" && (name===prefix+".md" || name.startsWith(prefix+"/")),
            "INVALID_MIGRATION_OUTPUT");
          safe(root,name);
          requireThat(!Object.hasOwn(outputs,name),"DUPLICATE_OUTPUT");
          outputs[name]=body;
        }
        row.ownerApproval = await equivalence(options,record,candidate,selectedStorage(options,storage,resolved),rendered);
      }
    } catch (error) { report(error,path); }
  }
  if (!inventory.documents.length) report(new Refusal("NO_PLANS"));
  for (const issue of issues) report(issue,issue.path);
  for (const file of files)
    if ([...storage.owners.values()].some(owner=>file.path.startsWith(owner.dir+"/receipts/")) &&
      !inventory.receipts.some(r=>r.path===file.path)) report(new Refusal("ORPHAN_RECEIPT"),file.path);
  return {inventory,files,project,plans,outputs,snapshot,binding,corePolicy:core?.policy,coreInputs};
}
