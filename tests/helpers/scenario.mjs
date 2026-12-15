import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { legacyProject, temp } from "./packed.mjs";

export const hash = data => createHash("sha256").update(data).digest("hex");
export const installed = () => import(pathToFileURL(join(temp, "node_modules/planstage/dist/index.js")));
import { sections } from "./sections.mjs";
export async function scenario(count = 2, schema = "strict", provider = "local") {
  const fixture = legacyProject(schema, provider);
  const { cwd: root, git, run, create } = fixture;
  const { id, path, strategy } = run(create);
  const { createPlanStage } = await installed();
  const api = createPlanStage({ root });
  git("-c","user.name=Test","-c","user.email=t@example.invalid","commit","-qm","Step","--allow-empty");
  const sha = git("rev-parse","HEAD");
  const data = sections(count, sha);
  for (const key of Object.keys(data)) if (!api.profile.sections.some(s => s.id === key)) delete data[key];
  const file = join(root, path);
  const save = () => writeFileSync(file, api.render({id, strategy, title:"Таймер", sections:data}));
  save();
  const log = "private.log";
  const prove = (text = "PRIVATE_LOG") => {
    writeFileSync(join(root, log), text);
    const record = { plan:id, stage:"ST-01", check:"CHECK-01", input:sha, revision:hash(readFileSync(file)),
      author:"Test", limitations:[], result:"passed", source:"commit", log, digest:hash(text) };
    writeFileSync(join(root,"proof.json"), JSON.stringify({records:[record]}));
    return record;
  };
  return {...fixture, root, api, id, file, path, sha, data, save, prove, record:prove()};
}
