import {realpathSync} from "node:fs";
import {safe,stat} from "../config/roots.mjs";
import {apply as install,bundledSkill,missing} from "../storage/setup.mjs";
import {read} from "../storage/transactions.mjs";
import {digest,sha256,failure} from "./hash.mjs";

const directories={
  codex:".agents/skills","codex-desktop":".agents/skills",claude:".claude/skills",
  cursor:".cursor/skills",copilot:".github/skills",gemini:".gemini/skills",
  opencode:".opencode/skills",universal:"skills"
};
const ready=()=>({version:1,status:"READY",reasons:[]});
export function list() {
  const clients=Object.entries(directories).map(([id,dir])=>({
    id,path:dir+"/planstage/SKILL.md",discovery:"UNKNOWN",execution:"UNKNOWN"
  }));
  return {...ready(),clients};
}
const migration={plan:["propose","continue"],planning:["planstage-planning"],implement:["next","context","begin","finish"],
  review:["review"],revise:["revise"],complete:["complete","receipt"],"verify-change":["checks","verify"]};
function binding(path) {
  const info=stat(path);
  return info?[info.dev,info.ino]:null;
}

function exportSkill(directory,input,write) {
  const ids=input?.clients;
  const clients=Array.isArray(ids)?list().clients.filter(c=>ids.includes(c.id)):[];
  if(!clients.length||clients.length!==ids.length||
    Object.keys(input).some(k=>k!=="clients"&&k!=="digest"))
    return failure("CLIENT_SELECTION","BLOCKED","Укажите клиентов из списка без повторов.");
  if(write&&!input.digest) return failure("PREVIEW_REQUIRED");
  try {
    if(!stat(directory)?.isDirectory()) return failure("CLIENT_ROOT");
    const root=realpathSync(directory);
    const paths=[...new Set(clients.map(c=>c.path))];
    const parents=new Set();
    for(const path of paths) {
      const parts=path.split("/");
      for(let i=1;i<parts.length;i++) parents.add(parts.slice(0,i).join("/"));
    }
    const dirs=missing(root,[...parents]);
    const bindings=[root,...[...parents].map(dir=>safe(root,dir))].map(path=>[path,binding(path)]);
    const text=bundledSkill("planstage");
    const inputs=new Map();
    const files=paths.map(path=>{
      const before=read(root,path);
      inputs.set(path,before);
      const action=before===null?"create":before===text?"unchanged":"conflict";
      return {path,action,before:before===null?null:sha256(before),after:sha256(text)};
    });
    if(files.some(file=>file.action==="conflict"))
      return {...failure("CLIENT_CONFLICT","BLOCKED","Сохраните отличающийся файл и сверьте его с пакетом."),clients,files};
    const mappings=Object.entries(migration).map(([from,actions])=>({from,actions,separate:from==="planning"}));
    const conflicts=[];
    for(const target of paths) for(const {from} of mappings) {
      const path=target.replace(/planstage\/SKILL.md$/,"planstage-"+from+"/SKILL.md");
      const prior=read(root,path);
      if(prior!==null && prior!==bundledSkill(from)) conflicts.push({path,action:"preserve",before:sha256(prior)});
    }
    const view=digest({bindings,clients,dirs,files,mappings,conflicts});
    if(write) {
      if(input.digest!==view) return failure("STALE_PREVIEW");
      const changes=files.filter(f=>f.action==="create").map(({path})=>({path,before:null,after:text}));
      install(root,dirs,changes,inputs,()=>{
        for(const [path,original] of bindings) {
          if(!original) continue;
          const current=binding(path);
          if(!current||current[0]!==original[0]||current[1]!==original[1]) throw Error("CLIENT_PATH_CHANGED");
        }
      });
    }
    return {...ready(),clients,dirs,files,mappings,conflicts,digest:view,applied:write};
  } catch {
    return failure("CLIENT_PATH","BLOCKED","Проверьте пути и доступ к файлам, затем повторите просмотр.");
  }
}

export const preview=(root,input)=>exportSkill(root,input,false);
export const apply=(root,input)=>exportSkill(root,input,true);
