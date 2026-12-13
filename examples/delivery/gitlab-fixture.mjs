import { createGitlabProvider } from "planstage";

// Только для демонстрации. Ветки и SHA берём из учебного Git, одобрение и CI вымышлены.
export function gitlabFixture(git) {
  const project = "https://git.example.test/demo/labels";
  const requests = new Map();
  const tip = ref => git("rev-parse", ref);
  function merge(number, source, target) {
    const start = tip(target), head = tip(source);
    const diffBase = git("merge-base", start, head);
    git("switch", "-q", target);
    git("merge", "-q", "--no-ff", "-m", "Merge !" + number, source);
    const merged = tip(target);
    requests.set(number, { start, source, target, head, merged, diffBase });
    return { number, target, head, merged, base:merged };
  }
  async function get(path, query) {
    if (!path) return { id:1, web_url:project };
    if (path.startsWith("/repository/branches/")) {
      const name = decodeURIComponent(path.split("/").at(-1));
      return { name, commit:{ id:tip(name) } };
    }
    if (path === "/repository/merge_base") return { id:git("merge-base", ...query["refs[]"]) };
    const iid = Number(path.split("/")[2]);
    const { source, target, start, head, merged, diffBase } = requests.get(iid);
    const run = { id:iid, project_id:1, sha:head, status:"success",
      source:"merge_request_event", ref:"refs/merge-requests/" + iid + "/head" };
    if (path === "/pipelines/" + iid) return run;
    if (path === "/merge_requests/" + iid + "/approvals")
      return { iid, project_id:1, approved:true, approved_by:[{ user:{ id:2 } }] };
    if (path !== "/merge_requests/" + iid) throw Error("Неизвестный запрос GitLab");
    return { iid, project_id:1, web_url:project + "/-/merge_requests/" + iid,
      target_project_id:1, source_project_id:1, source_branch:source, target_branch:target,
      sha:head, diff_refs:{ head_sha:head, start_sha:start, base_sha:diffBase },
      state:"merged", title:"Labels", draft:false, has_conflicts:false,
      merge_commit_sha:merged, squash_commit_sha:null, head_pipeline:run };
  }
  return { provider:createGitlabProvider({ project, get }), merge };
}
