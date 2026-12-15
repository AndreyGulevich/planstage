import type { DeliveryProvider } from "../application/change-provider.js";
import { requireEvidence as check } from "./gitlab.mjs";

type Options = {
  project: string;
  token?: string;
  fetch?: typeof globalThis.fetch;
  get?: (path: string, query: Record<string, string>) => Promise<unknown>;
  reviewer?: number;
  check?: string;
  app?: number;
};
function known(value: unknown): asserts value {
  if (!value) throw Error("Нет полных данных GitHub");
}
const id = (v: unknown) => Number.isSafeInteger(v) && Number(v) > 0;
function same(actual: unknown, expected: unknown) {
  known(actual != null);
  check(actual === expected, "GitHub вернул другую редакцию, цель или проект");
}

// Политика и полномочия поступают из доверенного вызова, не из файлов PR.
export function createGithubProvider({
  project,
  token,
  fetch = globalThis.fetch,
  get: read,
  reviewer,
  check: name,
  app,
}: Options): DeliveryProvider {
  const repo = /^https:\/\/github\.com\/([\w-]+\/[\w-][\w.-]*)$/.exec(project)?.[1];
  known(repo);
  async function get(path: string, query: Record<string, string> = {}): Promise<any> {
    if (read) return read(path, query);
    const url = new URL("https://api.github.com/repos/" + repo + path);
    url.search = new URLSearchParams(query).toString();
    const res = await fetch(url.href, {
      method: "GET",
      redirect: "error",
      signal: AbortSignal.timeout(15000),
      headers: { Accept: "application/vnd.github+json", ...(token && { Authorization: "Bearer " + token }) },
    });
    known(res.ok && !res.headers.get("link")?.includes('rel="next"'));
    return res.json();
  }

  return {
    type: "github",
    project,
    async inspect(request, verify) {
      const { number, target, base, head, merged } = request;
      const identity = await get("");
      known(id(identity?.id));
      same(identity.full_name, repo);
      same(identity.html_url, project);
      const path = "/pulls/" + number;
      const pr = await get(path);
      same(pr.number, number);
      same(pr.html_url, project + "/pull/" + number);
      same(pr.base?.repo?.id, identity.id);
      same(pr.base.repo.full_name, repo);
      same(pr.base.ref, target);
      same(pr.head?.sha, head);
      known(pr.head.repo?.id === identity.id && pr.head.repo.full_name === repo);
      known(pr.head.ref && typeof pr.title === "string" && id(pr.user?.id));
      same(pr.merged, !!merged);
      same(pr.state, merged ? "closed" : "open");
      if (merged) same(pr.merge_commit_sha, merged);
      else {
        same(pr.base.sha, base);
        if (verify) {
          same(pr.draft, false);
          same(pr.mergeable, true);
        }
      }
      known(typeof pr.base.sha === "string" && /^[a-f0-9]{40}$/.test(pr.base.sha));
      const data = {
        start: pr.base.sha,
        number,
        target,
        base,
        head,
        merged: merged ?? null,
        title: pr.title,
        source: pr.head.ref,
        projectId: identity.id,
      };
      let proof = {};
      if (verify) {
        known(id(reviewer) && id(app) && name?.trim());
        const reviews = await get(path + "/reviews", { per_page: "100" });
        known(Array.isArray(reviews) && reviews.length < 100);
        let reviewId: number | undefined;
        for (const review of reviews) {
          known(id(review.user?.id) && id(review.id) && typeof review.state === "string");
          if (review.user.id !== reviewer || ["COMMENTED", "PENDING"].includes(review.state)) continue;
          reviewId = review.state === "APPROVED" && review.commit_id === head ? review.id : undefined;
        }
        check(reviewId && reviewer !== pr.user.id, "Нет актуального одобрения GitHub");
        const runs = await get("/commits/" + head + "/check-runs", { filter: "latest", per_page: "100" });
        known(Array.isArray(runs.check_runs) && runs.total_count === runs.check_runs.length);
        const matches = runs.check_runs.filter((r: any) => r.name === name && r.app?.id === app);
        check(matches.length === 1, "Не найдена однозначная проверка GitHub");
        const run = matches[0];
        known(id(run.id) && typeof run.status === "string");
        same(run.head_sha, head);
        known(Array.isArray(run.pull_requests) && run.pull_requests.length === 1);
        const link = run.pull_requests[0];
        same(link.number, number);
        same(link.head?.repo?.id, identity.id);
        same(link.base?.repo?.id, identity.id);
        same(link.head.sha, head);
        same(link.base.sha, pr.base.sha);
        check(run.status === "completed" && run.conclusion === "success", "Проверка GitHub не завершена успешно");
        proof = { approver: reviewer, reviewId, approvalHead: head, run: run.id, runHead: head };
      }
      if (merged || verify) {
        const ancestor = merged ?? base;
        const comparison = await get("/compare/" + ancestor + "..." + (merged ? base : head));
        same(comparison.merge_base_commit?.sha, ancestor);
      }
      const branch = await get("/branches/" + encodeURIComponent(target));
      same(branch.name, target);
      same(branch.commit?.sha, base);
      return { ...data, ...proof };
    },
  };
}
