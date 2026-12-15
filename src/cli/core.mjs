import {readFileSync} from "node:fs";
import {createPlanStageCore} from "../application/core.mjs";
const readOnly=new Set(["list","status","catalog","context","next","explore","history","evaluate","checks","continue","receipt"]);
export async function runCore(root,args,json,options={}) {
  const [action="list",mode]=args;
  let result;
  try {
    const isolated=args.length===3&&args[2]==="--isolated-copy"&&action==="migrate"&&["apply","rollback"].includes(mode);
    if(args.length>2&&!isolated) throw Error();
    const raw=process.stdin.isTTY?"":readFileSync(0,"utf8").trim();
    const input=raw?JSON.parse(raw):{};
    if(!input || typeof input!=="object" || Array.isArray(input)) throw Error();
    const api=createPlanStageCore({...options,root,...(isolated&&{migration:{...options.migration,exclusive:true}})});
    if(["migrate","clients","extensions"].includes(action)) result=await api.tools({...input,tool:action,mode});
    else if(action==="recover"&&!mode) result=await api.recover(input);
    else if(readOnly.has(action)&&!mode) result=await api.read({...input,action});
    else if(!mode||mode==="--preview"||mode==="--apply")
      result=await api[mode==="--apply"?"apply":"preview"]({...input,action});
    if(!result) throw Error();
  } catch { result={status:"UNKNOWN",reasons:[{code:"INVALID_CALL",message:"Проверьте параметры команды и JSON."}]}; }
  console.log(JSON.stringify(result,null,json?0:2));
  process.exitCode=({READY:0,BLOCKED:1,UNKNOWN:2})[result.status]??2;
}
