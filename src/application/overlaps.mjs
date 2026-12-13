import { acceptanceCard, proofEntries } from './review.mjs';
import { card } from './views.mjs';
import { markdown, parseDocument } from '../markdown/parser.mjs';
import { rows } from '../markdown/sections.mjs';

const open = (state) => ['active', 'blocked', 'verifying'].includes(state);

// Авторы могут собрать прежние правила в одном подразделе анализа (§10).
// Если там есть пункты по ID, берём только описание соответствующего требования.
function analysisRule(analysis, anchor, requirement) {
  const section = analysis.sections.find(({ aliases }) => aliases.includes(anchor));
  if (!section) return;
  const end = analysis.sections.find(
    ({ start, depth }) => start > section.start && depth <= section.depth,
  );
  const text = analysis.text.slice(section.start, end?.start);
  const bullets = [...text.matchAll(/^- \*\*(N?FR-\d+)\.\*\*/gm)];
  const selected = bullets.length
    ? bullets
        .flatMap((item, i) =>
          item[1] === requirement ? [text.slice(item.index, bullets[i + 1]?.index)] : [],
        )
        .join('\n')
    : text;
  return selected.trim();
}

export function ruleInputs(plan) {
  const sections = markdown(plan.text.replace(/^\uFEFF/, ''));
  const named = (key) => sections.find((s) => s.title.endsWith('{#' + key + '}'));
  const portable = named('goal') && !named('passport');
  const section = (n) =>
    (!portable && sections.find(({ title }) => title.startsWith(n + '. '))) || undefined;
  const definitions = '\n\n' + sections.flatMap((s) => s.definitions).join('\n\n');
  const analysisText = section(10)?.raw ?? '';
  const analysis = { text: analysisText, sections: parseDocument(analysisText).sections };
  const trace = (named('traceability') ?? section(19))?.body ?? '';
  const matrix = rows(trace);
  for (const [, id, stage, check] of trace.matchAll(
    /^[ \t]*(N?FR-\d+)\s*(?:→|->)\s*(ST-\d+(?:\.\d+)?)\s*(?:→|->)\s*(CHECK-\d+)\s*$/gm,
  ))
    matrix.push(['', '', id, '', stage, check]);
  const requirements = new Map(
    rows(section(9)?.body ?? '')
      .filter(([id]) => /^NFR-\d+$/.test(id))
      .map(([id, , criterion]) => [id, criterion]),
  );
  const body = (named('requirements') ?? section(8))?.body ?? '';
  if (portable)
    for (const [id, ...cells] of rows(body))
      if (/^N?FR-\d+$/.test(id)) requirements.set(id, cells.join(' | '));
  for (const block of body.split(/^#{3,4}[ \t]+(?:[\d.]+[ \t]+)?/m).slice(1)) {
    const id = /^N?FR-\d+\b/.exec(block)?.[0];
    if (id) requirements.set(id, block);
  }
  function sources(text, id) {
    const descriptions = new Set();
    const links = parseDocument(text + definitions).urls.flatMap((url) => {
      if (!url?.startsWith('#')) return url ? [url] : [];
      let anchor;
      try {
        anchor = decodeURIComponent(url.slice(1));
      } catch {
        return [];
      }
      const previous = analysisRule(analysis, anchor, id);
      if (!previous) return [];
      descriptions.add(previous);
      return parseDocument(previous + definitions).urls.filter(Boolean);
    });
    return { links, analysis: [...descriptions].join('\n') || undefined };
  }
  const acceptance = (named('acceptance') ?? section(23))?.body ?? '';
  const references = [];
  for (const [, kind, list, target] of acceptance.matchAll(
    /^- (Контракт|Удаление) ((?:N?FR-\d+)(?:,\s*N?FR-\d+)*) — (.+)$/gm,
  )) {
    for (const url of parseDocument(target + definitions).urls.filter(Boolean))
      references.push({ kind, ids: list, url });
  }
  return [...requirements]
    .sort(([a], [b]) => a.localeCompare(b, 'en', { numeric: true }))
    .map(([requirement, behavior]) => {
      const matches = matrix.filter((r) => r[2] === requirement && r[4] && r[5]);
      const bindings = matches.map(([, , , , stage, check]) => {
        const acceptance = acceptanceCard(section(15)?.body ?? '', check);
        const tests = card(section(18)?.body ?? '', stage).split(/^#### 18\.\d+\..*$/m)[6];
        const evidence = proofEntries(check, acceptance, tests ?? '', definitions.trim()).flatMap(
          (e) => e.links,
        );
        return { stage, check, evidence: [...new Set(evidence)] };
      });
      return {
        requirement,
        behavior,
        ...sources(behavior, requirement),
        bindings,
        references: references.filter((r) => r.ids.split(/,\s*/).includes(requirement)),
      };
    });
}

export function openPlans(localPlans, key, snapshots) {
  const local = localPlans
    .filter((p) => p.feature)
    .map((p) => ({ ...p, state: p.status, snapshot: 'working-tree' }));
  const byId = new Map();
  for (const plan of [
    ...local,
    ...snapshots.flatMap(({ sha, plans }) => plans.map((p) => ({ ...p, snapshot: sha }))),
  ]) {
    if (!byId.has(plan.id) || ['completed', 'cancelled'].includes(plan.state))
      byId.set(plan.id, plan);
  }
  const candidates = [...byId.values()].filter((p) => open(p.state));
  const matches = candidates.filter((p) => p.id === key || p.slug === key);
  const current = matches[0];
  if (!current || new Set(matches.map((p) => p.id)).size !== 1)
    throw Error('Укажите ID одного открытого плана функции в рабочем дереве или в --ref: ' + key);
  return { current, others: candidates.filter((p) => p.id !== current.id) };
}
