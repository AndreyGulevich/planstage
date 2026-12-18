import {call,ready} from "./core-public.mjs";
import {installedModule} from "./openspec.mjs";

export async function waiting(t) {
  const {activeFinish,stage,task}=await import("./core-finish.mjs");
  const {createPlanStageCore}=await installedModule("application/core");
  const {client,stamp}=await activeFinish(t,{units:[stage,task("T")]});
  const result="a".repeat(64),base="b".repeat(40),id=stamp.id;
  const options=client("first");
  let sent=0,record;
  options.projectBinding.branch="main";
  options.outcomeFacts={result,targetHeads:{main:base}};
  options.publication={authorize:()=>true,assess:()=>({result}),
    publish(origin,bundle,route) {
      sent++;
      record={origin,reference:"mr-71",target:route.target,base,integrated:false};
      return {status:"READY",value:record};
    },
    observe:()=>({status:"READY",value:record})};
  const api=createPlanStageCore(options);
  const {stamp:expected}=await call(api,{id,action:"finish",expected:stamp,unit:"T"});
  const input={action:"complete",id,expected};
  const {operationId,digest}=ready(await api.preview(input));
  const pending=await api.apply({...input,operationId,digest});
  if(pending.status!=="UNKNOWN") throw Error(JSON.stringify(pending));
  return {id,api,options,operationId,digest,sent:()=>sent};
}
