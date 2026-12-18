import {existsSync,mkdirSync,mkdtempSync,symlinkSync,realpathSync,writeFileSync,rmSync} from "node:fs";
import {delimiter,dirname,join} from "node:path";
import {pathToFileURL} from "node:url";
import {bin,emptyProject,temp} from "./packed.mjs";

export const installedModule=path=>import(pathToFileURL(join(bin,"../../dist",path+".mjs")));

export function temporaryProject(t,schema="spec-driven") {
  const project=emptyProject();
  const root=realpathSync(project.cwd),id="catalog";
  const changeDir=join(root,"openspec/changes",id);
  const write=(path,data)=>{
    mkdirSync(dirname(path),{recursive:true});
    writeFileSync(path,data);
  };
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const name=typeof schema==="string"?schema:schema.name;
  if(typeof schema==="object") {
    const dir=join(root,"openspec/schemas",name);
    write(join(dir,"schema.yaml"),JSON.stringify(schema));
    write(join(dir,"templates/list.md"),"## Work\n");
  }
  write(join(root,"openspec/config.yaml"),"schema: "+name+"\n");
  mkdirSync(changeDir,{recursive:true});
  const put=(path,data)=>write(join(changeDir,path),data);
  const read=async(options)=> (await installedModule("application/core-root")).readTracking({root},{id,action:"status"},options);
  return {...project,id,root,changeDir,put,read};
}

// Этот процесс использует Git из окружения и OpenSpec только из архива.
export function withoutGlobalOpenSpec(t) {
  const prior=process.env.PATH;
  t.after(()=>{process.env.PATH=prior;});
  const git=process.platform==="win32"?"git.exe":"git";
  process.env.PATH=prior.split(delimiter).filter(Boolean).flatMap(dir=>{
    if(!["openspec","openspec.cmd","openspec.exe"].some(name=>existsSync(join(dir,name)))) return [dir];
    if(!existsSync(join(dir,git))) return [];
    // Сохраняем место Git в порядке поиска, даже если он установлен рядом с OpenSpec.
    const isolated=mkdtempSync(join(temp,"git-"));
    t.after(()=>rmSync(isolated,{recursive:true,force:true}));
    symlinkSync(realpathSync(join(dir,git)),join(isolated,git));
    return [isolated];
  }).join(delimiter);
}
