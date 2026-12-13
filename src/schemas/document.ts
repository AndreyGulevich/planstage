import { stringify } from "yaml";
import { validStrategy, type PlanStrategy } from "../core/strategy.js";
import { fromMarkdown } from "mdast-util-from-markdown";
import { empty } from "../markdown/parser.mjs";
import { diagnostic, ProfileError, type Diagnostic } from "../core/diagnostics.js";
import type { Language, Profile } from "./registry.js";

export interface PlanInput { strategy?: PlanStrategy; id: string; title: string; sections?: Record<string, string>; priority?: string }
export function renderPlan(profile: Profile, input: PlanInput, language: Language = "ru") {
  return render(profile, input, language, false);
}

export function renderTemplate(profile: Profile, language: Language = "ru") {
  return render(profile, {
    id: "PLAN-20000101-EXAMPLE", title: language === "en" ? "Plan title" : "Название плана",
  }, language, true).replace("PLAN-20000101-EXAMPLE", "{{ID}}");
}

function render(profile: Profile, input: PlanInput, language: Language, template: boolean) {
  const { id, title, sections = {}, priority = "P2" } = input;
  if (!/^PLAN-\d{8}-[A-Z0-9-]+$/.test(id)) throw new ProfileError("id", profile.id);
  if (!["ru", "en"].includes(language) || !title.trim() || /[\r\n]/.test(title + priority)) throw new ProfileError("title", profile.id);
  for (const [key, text] of Object.entries(sections))
    if (!profile.sections.some(s => s.id === key) || typeof text !== "string" || fromMarkdown(text).children.some(n => n.type === "heading" && n.depth < 3))
      throw new ProfileError("sections." + key, profile.id);
  const legacy = profile.family === "vinteo-v1" || profile.id === "vinteo-v1";
  const { strategy } = input;
  if (!template && (legacy || strategy !== undefined) && !validStrategy(strategy, legacy))
    throw new ProfileError("strategy", profile.id);
  const version = strategy ? "schemaVersion: 2\n" + stringify({strategy}).trimEnd() : legacy ? "schemaVersion: 2" : "schemaVersion: 1";
  const meta = ["---", "kind: exec-plan", "schema: " + profile.id, version, "---", "", "# " + title, ""];
  const fields = language === "en"
    ? ["- **Plan type:** feature", "- **ID:** " + id, "- **Status:** active", "- **Priority:** " + priority, ""]
    : ["- **Вид плана:** feature", "- **ID:** " + id, "- **Статус:** active", "- **Приоритет:** " + priority, ""];
  if (!legacy) meta.push(...fields);
  for (const [i, s] of profile.sections.entries()) {
    meta.push("## " + (i + 1) + ". " + s[language] + (legacy && language === "ru" ? "" : " {#" + s.id + "}"), "");
    if (legacy && !i) meta.push(...fields);
    meta.push(sections[s.id] ?? "", "");
  }
  return meta.join("\n");
}

export function readSections(source: string, profile: Profile, diagnostics: Diagnostic[], tree: ReturnType<typeof fromMarkdown>) {
  const sections: Record<string, string> = {};
  const nodes = tree.children.filter(n => n.type === "heading" && n.depth === 2);
  for (const [i, n] of nodes.entries()) {
    const end = n.position!.end.offset!;
    const title = source.slice(n.position!.start.offset!, end);
    const key = /\{#([^}]+)\}\s*$/.exec(title)?.[1] ?? (profile.family === "vinteo-v1" || profile.id === "vinteo-v1" ? profile.sections[Number(/^##\s+(\d+)\./.exec(title)?.[1]) - 1]?.id : undefined);
    if (!key || !profile.sections.some(s => s.id === key)) continue;
    if (Object.hasOwn(sections, key)) diagnostics.push(diagnostic("DUPLICATE_ID", key));
    sections[key] = source.slice(end, nodes[i + 1]?.position!.start.offset).trim();
  }
  for (const s of profile.sections) {
    const text = sections[s.id] ?? "";
    if (s.required && empty(text.replace(/<!--[\s\S]*?-->/g, ""))) diagnostics.push(diagnostic("MISSING_SECTION", s.id));
  }
  return sections;
}
