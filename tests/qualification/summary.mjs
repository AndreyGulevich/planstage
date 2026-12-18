import {readFileSync} from "node:fs";
import {isDeepStrictEqual} from "node:util";
import {requiredTargets} from "./required.mjs";
import {qualificationExitCode} from "./run.mjs";

const read=path=>JSON.parse(readFileSync(path,"utf8"));
const [cases,required,digest]=process.argv.slice(2);
function campaign(rows,targets) {
  if(!Array.isArray(targets)) return 2;
  const byPair=new Map(requiredTargets.map(row=>[row.client+"/"+row.scenario,row]));
  for(const row of targets) {
    const key=row?.client+"/"+row?.scenario;
    if(!byPair.has(key) || !isDeepStrictEqual(row,byPair.get(key))) return 1;
    byPair.delete(key);
  }
  if(byPair.size) return 2;
  return qualificationExitCode(rows,requiredTargets,digest);
}

try {
  process.exitCode=campaign(read(cases),read(required));
} catch {
  console.error("Не удалось прочитать протокол квалификации.");
  process.exitCode=2;
}
