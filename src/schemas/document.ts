import { stringify } from "yaml";
import { validStrategy, type PlanStrategy } from "../core/strategy.js";
import { fromMarkdown } from "mdast-util-from-markdown";
import { empty } from "../markdown/parser.mjs";
import { diagnostic, ProfileError, validStageFiles, type Diagnostic, type StageFiles } from "../core/diagnostics.js";
import type { Language, Profile } from "./registry.js";

import { checkComposition, type Composition } from "../core/composition.js";

export interface PlanInput { strategy?: PlanStrategy; id: string; title: string; sections?: Record<string, string>; priority?: string }
export interface ComposedPlanInput extends Omit<PlanInput, "strategy"> {
  composition: Composition; definitionsSha256: string; stageFiles?: StageFiles;
}
export function renderPlan(profile: Profile, input: (PlanInput & {strategy:PlanStrategy}) | ComposedPlanInput, language: Language = "ru") {
  return render(profile, input, language, false);
}

export function renderTemplate(profile: Profile, language: Language = "ru") {
  return render(profile, {
    id: "PLAN-20000101-EXAMPLE", title: language === "en" ? "Plan title" : "Название плана",
  }, language, true).replace("PLAN-20000101-EXAMPLE", "{{ID}}");
}

function render(profile: Profile, input: PlanInput | ComposedPlanInput, language: Language, template: boolean) {
  const { id, title, sections = {}, priority = "P2" } = input;
  if (!/^PLAN-\d{8}-[A-Z0-9-]+$/.test(id)) throw new ProfileError("id", profile.id);
  if (!["ru", "en"].includes(language) || !title.trim() || /[\r\n]/.test(title + priority)) throw new ProfileError("title", profile.id);
  for (const [key, text] of Object.entries(sections))
    if (!profile.sections.some(s => s.id === key) || typeof text !== "string" || fromMarkdown(text).children.some(n => n.type === "heading" && n.depth < 3))
      throw new ProfileError("sections." + key, profile.id);
  const legacy = profile.family === "enterprise" || profile.id === "enterprise";
  let type = "feature";
  let properties: string;
  if ("composition" in input) {
    const { composition, definitionsSha256, stageFiles = {} } = input;
    checkComposition({ ...composition }, "count" in composition.actors);
    if (composition.ownership && !legacy) throw new ProfileError("ownership", profile.id);
    if (composition.schema !== profile.id || (legacy && composition.type !== "feature"))
      throw new ProfileError("composition", profile.id);
    if (!validStrategy(composition.strategy, legacy)) throw new ProfileError("strategy", profile.id);
    if (!/^[a-f0-9]{64}$/.test(definitionsSha256)) throw new ProfileError("definitionsSha256", profile.id);
    if (!validStageFiles(stageFiles)) throw new ProfileError("stageFiles", profile.id);
    type = composition.type;
    properties = stringify({ kind: "exec-plan", schemaVersion: "count" in composition.actors ? 4 : 3, ...composition, definitionsSha256, stageFiles }).trimEnd();
  } else {
    const { strategy } = input;
    if (!template && !validStrategy(strategy, legacy)) throw new ProfileError("strategy", profile.id);
    properties = stringify({ kind: "exec-plan", schema: profile.id, schemaVersion: 2, strategy }).trimEnd();
  }
  const meta = ["---", properties, "---", "", "# " + title, ""];
  const fields = language === "en"
    ? ["- **Plan type:** " + type, "- **ID:** " + id, "- **Status:** active", "- **Priority:** " + priority, ""]
    : ["- **Вид плана:** " + type, "- **ID:** " + id, "- **Статус:** active", "- **Приоритет:** " + priority, ""];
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
    const key = /\{#([^}]+)\}\s*$/.exec(title)?.[1] ?? (profile.family === "enterprise" || profile.id === "enterprise" ? profile.sections[Number(/^##\s+(\d+)\./.exec(title)?.[1]) - 1]?.id : undefined);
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
