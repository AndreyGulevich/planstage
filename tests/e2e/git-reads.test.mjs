import test from "node:test";
import assert from "node:assert/strict";
import cp, { execFileSync } from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as registry from "../../dist/storage/git-registry.js";
import { locked } from "../../dist/storage/transactions.mjs";

function fixture(t) {
  const parent = realpathSync(mkdtempSync(join(tmpdir(),"git reads ")));
  t.after(()=>rmSync(parent,{recursive:true,force:true}));
  const root = join(parent,"main project");
  mkdirSync(root);
  const git = (...args)=>execFileSync("git",args,{cwd:root,encoding:"utf8"}).trim();
  git("init","-qb","main");
  git("-c","user.name=Test","-c","user.email=t@example.invalid","commit","-qm","init","--allow-empty");
  const calls = [];
  const original = cp.spawnSync;
  cp.spawnSync = (file,args,...rest)=>{
    if (file==="git") calls.push(args);
    return original(file,args,...rest);
  };
  syncBuiltinESMExports();
  t.after(()=>{cp.spawnSync=original;syncBuiltinESMExports();});
  return {root,parent,git,calls};
}

test("identity and binding share one lookup, including a nested project", t=>{
  const {root,calls} = fixture(t);
  const nested = join(root,"sub project");
  mkdirSync(nested);
  for (const dir of [root,nested]) {
    const identity = registry.gitIdentity(dir), binding = registry.readBinding(dir);
    assert.equal(calls.splice(0).length,2);
    assert.deepEqual(registry.readGitState(dir),{identity,binding});
    assert.equal(calls.splice(0).length,1);
  }
  renameSync(join(root,".git"),join(root,"saved"));
  mkdirSync(join(root,".git"));
  assert.throws(()=>registry.readGitState(root));
});

test("worktree registration survives move, a broken backlink prevents writes",t=>{
  const {root,parent,git,calls} = fixture(t);
  const initial = join(parent,"linked copy"), moved = join(parent,"moved");
  git("worktree","add","-q","--detach",initial);
  const before = registry.readGitState(initial);
  assert.deepEqual(calls.map(c=>c[0]),["rev-parse","worktree"]);
  git("worktree","move",initial,moved);
  const {identity} = registry.readGitState(moved);
  assert.equal(identity.instance,before.identity.instance);
  assert.equal(identity.clone,before.identity.clone);
  assert.equal(identity.top,moved);
  const target = join(moved,"target");
  writeFileSync(target,"before");
  writeFileSync(join(identity.dir,"gitdir"),join(root,".git")+"\n");
  assert.throws(()=>registry.readGitState(moved));
  assert.throws(()=>locked(moved,()=>writeFileSync(target,"changed")));
  assert.equal(readFileSync(target,"utf8"),"before");
});

test("lock resolves both directories once and rejects ambiguous lines",t=>{
  const {root,parent,git,calls} = fixture(t);
  locked(root,()=>{});
  assert.equal(calls.length,1);
  assert.deepEqual(calls[0],["rev-parse","--show-toplevel","--absolute-git-dir"]);
  const ambiguous = join(parent,"project\nextra");
  git("init","-q",ambiguous);
  let wrote = false;
  assert.throws(()=>locked(ambiguous,()=>{wrote=true;}));
  assert.equal(wrote,false);
});

test("one synchronous delivery check verifies a full SHA once per root and revision",async t=>{
  const {reachable} = await import("../../dist/providers/local.mjs");
  const {root,git,parent,calls} = fixture(t);
  const commit = ()=>git("-c","user.name=Test","-c","user.email=t@example.invalid","commit","-qm","next","--allow-empty");
  const ref = "refs/heads/main";
  commit();
  const sha = git("rev-parse","HEAD");
  const verified = ()=>calls.splice(0).filter(args=>args.includes("--verify") && args.includes(sha+"^{commit}"));
  assert.equal(reachable(root,ref,sha).target,sha);
  assert.equal(verified().length,1);
  commit();
  assert.notEqual(reachable(root,ref,sha).target,sha);
  assert.equal(verified().length,1);
  const other = join(parent,"other");
  git("init","-qb","main",other);
  git("-C",other,"-c","user.name=Test","-c","user.email=t@example.invalid","commit","-qm","other","--allow-empty");
  assert.throws(()=>reachable(other,ref,sha));
  assert.equal(verified().length,1);
  assert.throws(()=>reachable(root,ref,git("rev-parse","HEAD^{tree}")));
});
