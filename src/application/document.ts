import { compose, compositionSelector } from "../config/composition.js";
import { resolveProject, startPolicy } from "../config/resolve.js";
import { policyFor, resolveStrategy } from "../config/strategy.js";
import { diagnostic, PlanFormatError, readHeader, readSelector, type FormatOptions } from "../core/diagnostics.js";
import { parsePlan, type ParseResult } from "../core/model.js";
import type { PlanStrategy } from "../core/strategy.js";
import type { Source } from "../storage/catalog.js";
import { profileFiles } from "../storage/profiles.mjs";
import { ProfileError, type Data } from "../schemas/registry.js";
import { resolveType } from "../schemas/types.js";

export function resolveComposition(root: string, input: Data, trusted: Data = {}, overrides: Data = {}, source?: Source) {
  const files = profileFiles(root, source);
  const project = resolveProject(root, overrides, trusted, files);
  const selector = compositionSelector(project.config, trusted, input);
  const selected = resolveProject(root, overrides, trusted, files, selector.schema, input.schemaVersion === 4 ? 4 : 3);
  const definitions = resolveType(selected.profile, selector.type, files);
  const composition = compose(selected.config, trusted, input);
  return { ...definitions, composition, policy: policyFor(selected.config, trusted, { schemaVersion: "count" in composition.actors ? 4 : 3, strategy: composition.strategy }) };
}

export function resolveDocument(root: string, text: string, trusted: Data = {}, source?: Source, overrides: Data = {}) {
  const selector = readSelector(text);
  const files = profileFiles(root, source);
  let project: ReturnType<typeof resolveProject>;
  try {
    project = resolveProject(root, overrides, trusted, files, selector.schemaVersion !== 2 ? selector.schema : undefined, selector.schemaVersion);
  } catch (error) {
    if (error instanceof ProfileError && error.field === "schema") throw new PlanFormatError("UNSUPPORTED_SCHEMA");
    throw error;
  }
  const { config } = project;
  let profile = project.profile, definitionsSha256: string | undefined;
  if (selector.schemaVersion !== 2) {
    try {
      ({ profile, definitionsSha256 } = resolveType(profile, selector.type, files));
    } catch (error) {
      if (error instanceof ProfileError) throw new PlanFormatError("INVALID_COMPOSITION");
      throw error;
    }
  }
  const verifyStrategy = (strategy: PlanStrategy) => resolveStrategy(config, trusted, strategy);
  const format = { ...config as FormatOptions, family: profile.family, verifyStrategy };
  if (selector.schemaVersion !== 2) delete (format as Partial<typeof format>).verifyStrategy;
  const header = readHeader(text, format, profile.id);
  const parsed = parsePlan(text, format, profile, (config.size as Data)?.limit as number | undefined);
  let policy: Data | undefined;
  if (header.schemaVersion === 2) policy = policyFor(config, trusted, header);
  else {
    const definitionsChanged = header.definitionsSha256 !== definitionsSha256;
    if (definitionsChanged) parsed.diagnostics.push(diagnostic("DEFINITIONS_CHANGED"));
    try {
      const current = compose(config, trusted, {...header.composition,...(header.schemaVersion===4 && {schemaVersion:4})}, true);
      // Например, уменьшение предела требует явного обновления общей редакции.
      if (current.execution.maxParallel !== header.composition.execution.maxParallel)
        throw new ProfileError("execution.maxParallel", files.config);
      const currentPolicy = policyFor(config, trusted, header);
      if (!definitionsChanged && parsed.plan) policy = currentPolicy;
    } catch (error) {
      if (!(error instanceof ProfileError)) throw error;
      parsed.diagnostics.push(diagnostic("INVALID_COMPOSITION", error.field));
    }
  }
  return { profile, parsed, policy, config, header, definitionsSha256 };
}

// Переносимый документ можно прочитать и показать, но для него нет
// проверки согласования и слияния плана, обязательной в enterprise.
export function creationRestriction({ header, profile, policy }: ReturnType<typeof resolveDocument>) {
  if (header.schemaVersion !== 4 || profile.family === "enterprise" || !policy) return;
  return startPolicy(policy, true);
}

export function tryParseDocument(resolve: () => {parsed: ParseResult}) {
  try { return resolve().parsed; }
  catch (error) {
    if (!(error instanceof PlanFormatError)) throw error;
    return { plan: null, diagnostics: [diagnostic(error.code)] };
  }
}
