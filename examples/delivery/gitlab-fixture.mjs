import { createGitlabProvider } from "planstage";

// Только для демонстрации. Ветки и SHA берём из учебного Git, одобрение и CI вымышлены.
export function gitlabFixture(git) {
  const project = "https://git.example.test/demo/labels";
  const requests = new Map();
  const tip = ref => git("rev-parse", ref);
  function open(number, source, target) {
    const start = tip(target), head = tip(source);
    const diffBase = git("merge-base", start, head);
    if (requests.has(number)) throw Error("Номер MR уже занят");
    requests.set(number, { start, source, target, head, merged:null, diffBase, approved:false });
    return { number, target, head, base:start };
  }
  function approve(number) {
    requests.get(number).approved = true;
  }
  function merge(number, source, target) {
    if (!requests.has(number)) {
      open(number, source, target);
      approve(number);
    }
    const mr = requests.get(number);
    if (!mr.approved || mr.merged || mr.source !== source || mr.target !== target ||
        mr.head !== tip(source) || mr.start !== tip(target)) throw Error("Проверьте MR повторно");
    git("switch", "-q", target);
    git("merge", "-q", "--no-ff", "-m", "Merge !" + number, source);
    mr.merged = tip(target);
    return { number, target, head:mr.head, merged:mr.merged, base:mr.merged };
  }
  async function get(path, query) {
    if (!path) return { id:1, web_url:project };
    if (path.startsWith("/repository/branches/")) {
      const name = decodeURIComponent(path.split("/").at(-1));
      return { name, commit:{ id:tip(name) } };
    }
    if (path === "/repository/merge_base") return { id:git("merge-base", ...query["refs[]"]) };
    const iid = Number(path.split("/")[2]);
    const { source, target, start, head, merged, diffBase, approved } = requests.get(iid);
    const run = { id:iid, project_id:1, sha:head, status:"success",
      source:"merge_request_event", ref:"refs/merge-requests/" + iid + "/head" };
    if (path === "/pipelines/" + iid) return run;
    if (path === "/merge_requests/" + iid + "/approvals")
      return { iid, project_id:1, approved, approved_by:approved ? [{ user:{ id:2 } }] : [] };
    if (path !== "/merge_requests/" + iid) throw Error("Неизвестный запрос GitLab");
    return { iid, project_id:1, web_url:project + "/-/merge_requests/" + iid,
      target_project_id:1, source_project_id:1, source_branch:source, target_branch:target,
      sha:head, diff_refs:{ head_sha:head, start_sha:start, base_sha:diffBase },
      state:merged ? "merged" : "opened", title:"Labels", draft:false, has_conflicts:false,
      merge_commit_sha:merged, squash_commit_sha:null, head_pipeline:run };
  }
  return { provider:createGitlabProvider({ project, get }), open, approve, merge };
}
