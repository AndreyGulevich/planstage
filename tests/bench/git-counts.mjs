import cp from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { writeFileSync } from "node:fs";
import { basename } from "node:path";

export function classifyGit(args) {
  for (let i=0; i<args.length; i++) {
    if (!args[i].startsWith("-")) return args[i];
    if (["-C","-c","--git-dir","--work-tree","--namespace","--config-env","--exec-path","--super-prefix"].includes(args[i])) i++;
  }
  return "(option)";
}

if (process.env.PLANSTAGE_GIT_COUNTS) {
  const { PLANSTAGE_GIT_COUNTS:output, PLANSTAGE_GIT_STACKS:stacks } = process.env;
  delete process.env.PLANSTAGE_GIT_COUNTS;
  const report = {sync:0,async:0,commands:Object.create(null),sites:Object.create(null)};
  let inside = false;
  for (const name of ["spawn","spawnSync","execFile","execFileSync"]) {
    const original = cp[name];
    cp[name] = function (file,...rest) {
      if (inside || !/^git(?:\.exe)?$/i.test(basename(file))) return original.call(this,file,...rest);
      const command = classifyGit(Array.isArray(rest[0]) ? rest[0] : []);
      report[name.endsWith("Sync") ? "sync" : "async"]++;
      report.commands[command] = (report.commands[command] ?? 0)+1;
      if (stacks) {
        const frames = new Error().stack.split("\n").slice(2)
          .map(line => line.match(/\/(?:dist|delivery)\/([^()]+?:\d+):\d+/)?.[1]).filter(Boolean);
        const key = [command,...frames.slice(0,4)].join(" ");
        report.sites[key] = (report.sites[key] ?? 0)+1;
      }
      inside = true;
      try { return original.call(this,file,...rest); } finally { inside = false; }
    };
  }
  syncBuiltinESMExports();
  process.on("exit",()=>writeFileSync(output,JSON.stringify(report)));
}
