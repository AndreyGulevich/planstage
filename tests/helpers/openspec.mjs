import {mkdirSync,realpathSync,writeFileSync,rmSync} from "node:fs";
import {dirname,join} from "node:path";
import {pathToFileURL} from "node:url";
import {bin,emptyProject} from "./packed.mjs";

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
