import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { blueprint } from "../../dist/application/init.js";
import { revision } from "../../dist/markdown/entities.mjs";

// Формат установки 0.12.1 до появления признака registryFormat.
// Только для тестов синхронного пути v2 в чистом временном каталоге.
export function installLegacy(root, {schema="standard", provider}={}) {
  const {config, plans, assets, index, template} = blueprint(root,{schema,provider,agents:[]},false);
  for (const dir of [".planstage",assets,...["active","verifying","completed","cancelled"].map(s=>plans+"/"+s)])
    mkdirSync(join(root,dir),{recursive:true});
  const save = (path,text) => writeFileSync(join(root,path),text,{flag:"wx"});
  const path = plans+"/active/_feature-template.md";
  save(".planstage/config.yaml",config);
  save(plans+"/active/README.md",index);
  save(path,template);
  save(".planstage/manifest.json",JSON.stringify({
    format:1,version:"0.12.1",hashes:{[path]:revision(template)}
  },null,2)+"\n");
}
