import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { constants, cpSync, existsSync, lstatSync, readFileSync, readlinkSync, realpathSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative } from "node:path";

const sha = path=>createHash("sha256").update(readFileSync(path)).digest("hex");
function verify(dir,manifest,sha256) {
  assert.equal(sha(join(dir,manifest.filename)),sha256,"SHA-256 архива изменился");
  assert.ok(!existsSync(join(dir,"node_modules/typescript")));
  assert.ok(existsSync(join(dir,"node_modules/planstage/bin/planstage.mjs")));
  return {dir,manifest,sha256};
}

export function preparePackage(root,dir) {
  const npm = (cwd,...args)=>execFileSync("npm",args,{cwd,encoding:"utf8",stdio:["ignore","pipe","pipe"]});
  const [manifest] = JSON.parse(npm(root,"pack","--ignore-scripts","--json","--pack-destination",dir));
  const sha256 = sha(join(dir,manifest.filename));
  writeFileSync(join(dir,"package.json"),'{"private":true}');
  npm(dir,"install","--prefer-offline","--fetch-retries=1","--no-audit","--no-fund",
    "--ignore-scripts","--omit=peer","./"+manifest.filename);
  writeFileSync(join(dir,"manifest.json"),JSON.stringify(manifest));
  return verify(dir,manifest,sha256);
}

export function copyPackage({dir,sha256},temp) {
  const manifest = JSON.parse(readFileSync(join(dir,"manifest.json")));
  verify(dir,manifest,sha256);
  const base = realpathSync(dir);
  cpSync(dir,temp,{
    recursive:true,verbatimSymlinks:true,mode:constants.COPYFILE_FICLONE,
    filter(path) {
      if (lstatSync(path).isSymbolicLink()) {
        const target = relative(base,realpathSync(path));
        assert.ok(!isAbsolute(readlinkSync(path)) && !isAbsolute(target) && !target.startsWith(".."));
      }
      return true;
    },
  });
  return verify(temp,manifest,sha256);
}
