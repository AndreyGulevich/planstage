import { originalSkills, reviewedSkills, skills } from "../agents/adapters.js";
import { resolveConfig } from "../config/resolve.js";
import { roots } from "../config/roots.mjs";
import { readSelector } from "../core/diagnostics.js";
import { checkConnection, type Registry } from "../core/registry.js";
import { record, schemaDefinition } from "../schemas/registry.js";
import { catalog, type Issue, type Source } from "../storage/catalog.js";
import { hasLocalSnapshot, marker } from "../storage/git-files.mjs";
import { gitIdentity, localSnapshot, readBinding, type Binding } from "../storage/git-registry.js";
import { saveSchema, settingsDir } from "../storage/profiles.mjs";
import { originalSource } from "../storage/journal.js";
import { assertLegacyWritable, journalText, legacyWriteBlocked, locked, position, read } from "../storage/transactions.mjs";
import { version } from "../index.mjs";

export class ManifestVersionError extends Error {
  readonly code = "UNSUPPORTED_MANIFEST_VERSION";
  readonly field = "version";
  constructor(readonly file: string) {
    super("UNSUPPORTED_MANIFEST_VERSION — несовместимая версия " + file);
  }
}

// Одна таблица для описи проекта и проверки полного комплекта каждого агента.
function manifestSkills(installed: string) {
  if ([version, "0.16.0-alpha.6", "0.16.0-alpha.5", "0.16.0-alpha.4", "0.16.0-alpha.3", "0.16.0-alpha.2", "0.15.0"].includes(installed)) return skills;
  if (["0.14.0", "0.13.1", "0.13.0", "0.12.1", "0.12.0"].includes(installed)) return reviewedSkills;
  if ([
    "0.11.1", "0.11.0", "0.11.0-codex.1", "0.11.0-codex.0", "0.10.1", "0.10.0",
    "0.9.3", "0.9.2", "0.9.1", "0.9.0", "0.8.0", "0.7.2", "0.7.1", "0.7.0", "0.6.0",
    "0.5.1", "0.5.0", "0.4.2", "0.4.1", "0.4.0", "0.3.2", "0.3.1", "0.3.0", "0.2.1", "0.2.0", "0.1.0",
  ].includes(installed) || /^0\.1\.0-alpha\.(?:[0-9]|1[0-9]|2[0-4])$/.test(installed)) return originalSkills;
}

export function readManifest(raw: string, file: string, agent?: string): { version: string; hashes: Record<string, string>; registryFormat?: 3 } {
  const data = JSON.parse(raw);
  const keys = agent ? ["format", "version", "hashes", "id"] : ["format", "version", "hashes", "registryFormat"];
  if (
    data?.id !== agent || (data?.registryFormat !== undefined && data.registryFormat !== 3) ||
    data?.format !== 1 ||
    typeof data.version !== "string" ||
    !record(data.hashes) ||
    Object.keys(data).some((key) => !keys.includes(key)) ||
    !Object.values(data.hashes).every((v) => typeof v === "string" && /^[a-f0-9]{64}$/.test(v))
  )
    throw Error("Проверьте формат " + file);
  const expected = manifestSkills(data.version);
  if (!expected) throw new ManifestVersionError(file);
  if (agent && (Object.keys(data.hashes).length !== expected.length || expected.some(name => !Object.hasOwn(data.hashes, name))))
    throw Error("Проверьте список навыков в " + file);
  return { version: data.version, hashes: data.hashes, registryFormat:data.registryFormat };
}

type Kind = "fresh" | "local-v2" | "needs-init" | "connected" | "legacy" | "uncertain";
type Installation = { kind: Kind; reason: string; binding?: Binding; manifestError?: ManifestVersionError };
const uncertain: Installation = {kind:"uncertain", reason:"REGISTRY_UNAVAILABLE"};

// Для внешнего источника здесь проверяем привязку. Снимок проверяется
// асинхронно в environment перед использованием его состояния.
export function installation(root: string, adapter?: Registry): Installation {
  return inspect(root,adapter,undefined,true);
}

// При обрыве замены частей каталог на диске может не собираться. Исходная
// опись нужна только для выбора обработчика той же команды. Перед записью
// transaction заново строит операцию и сверяет все параметры, журнал и файлы.
export function commandInstallation(root: string, command: string, adapter?: Registry): Installation {
  if (legacyWriteBlocked(root)) return {kind:"needs-init",reason:"MIGRATION_REQUIRED"};
  const state=installation(root,adapter);
  if (state.kind!=="uncertain" ||
      !["complete","migrate","write","writeAssigned","block","resume","cancel","verify"].includes(command))
    return state;
  try {
    return locked(root,(journal:string,check:()=>void)=>{
      const text=journalText({root,journal,check});
      if (!text) return state;
      const saved=JSON.parse(text);
      if (!saved?.baseSha || (saved.params?.command ?? saved.params?.action)!==command) return state;
      const {head,branch}=position(root);
      if (saved.baseSha!==head || saved.position?.head!==head || saved.position.branch!==branch) return state;
      return inspect(root,adapter,originalSource(root,saved),true);
    });
  } catch {
    return state;
  }
}

// Только для чтения через verifiedCatalog. Он сам проверяет версию выбранного
// документа и уникальность ID по заголовкам архива. Для записи нужна полная опись.
export function localRead(root: string, adapter?: Registry) {
  return localInstallation(inspect(root,adapter,undefined,false));
}

function inspect(root: string, adapter: Registry | undefined, original: Source | undefined, inventory: boolean): Installation {
  try {
    const directory = settingsDir(root);
    const file = directory + "/manifest.json";
    const raw = read(root,file);
    const manifest = raw === null ? null : readManifest(raw,file);
    const config = read(root,directory + "/config.yaml");
    const binding = readBinding(root);
    if ((!manifest && (binding || config !== null)) || (manifest && !config)) return uncertain;
    const settings = config === null ? {} : resolveConfig(root);
    const project = record(settings.composition) && settings.composition.projectId;
    if (binding) {
      if (!binding.active || project && project !== binding.project) return uncertain;
      if (!binding.external) {
        const snap = localSnapshot(root,binding.project);
        if (binding.source !== snap.scope || adapter) return uncertain;
        checkConnection(snap,binding,gitIdentity(root).clone);
        if (snap.protocol !== 3) return {kind:"legacy",reason:"LEGACY_REGISTRY",binding};
      } else if (adapter && (adapter.source !== binding.source || adapter.protocol !== 1)) return uncertain;
      if (binding.format !== 3) return {kind:"legacy",reason:"LEGACY_REGISTRY",binding};
      if (binding.external && adapter?.supportsV3Snapshot !== true) return uncertain;
      return {kind:"connected",reason:"CONNECTED",binding};
    }
    if (marker(root) && (hasLocalSnapshot(gitIdentity(root)) ||
        typeof project === "string" && localSnapshot(root,project).version)) return uncertain;
    if (manifest?.registryFormat === 3) return {kind:"needs-init",reason:"INIT_REQUIRED"};
    if (inventory) {
      const issues: Issue[] = [];
      const entries = catalog(roots(root,settings),undefined,undefined,issues,original,undefined,true);
      if (issues.some(issue=>issue.code!=="MISSING_DIRECTORY")) return uncertain;
      for (const {record:r} of entries) {
        if (!r.feature && !/schemaVersion\s*:\s*[34]/.test(r.text)) continue;
        if (readSelector(r.text).schemaVersion !== 2) return {kind:"needs-init",reason:"INIT_REQUIRED"};
      }
    }
    return manifest ? {kind:"local-v2",reason:"LOCAL_V2"} : {kind:"fresh",reason:"FRESH"};
  } catch (error) {
    if (error instanceof ManifestVersionError)
      return { kind:"uncertain", reason:error.code, manifestError:error };
    return uncertain;
  }
}

export function localInstallation(state: Installation) {
  return state.kind === "fresh" || state.kind === "local-v2";
}

export function refusal(state: Installation) {
  if (state.kind === "uncertain") return {status:"UNKNOWN",reasons:[state.reason]};
  if (state.kind === "legacy" || state.kind === "needs-init")
    return {status:"BLOCKED",reasons:[state.reason]};
}

export function guardSetup(root: string) {
  assertLegacyWritable(root);
  const state = installation(root);
  if (state.manifestError) throw state.manifestError;
  if (refusal(state)) throw Error(state.reason);
  return state;
}

export function createSchema(root: string, id: string, parent = "standard", dryRun = false) {
  const {file,text} = schemaDefinition(root,id,parent);
  if (!dryRun) guardSetup(root);
  return saveSchema(root,file,text,dryRun);
}
