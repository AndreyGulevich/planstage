import { parseDocument } from '../markdown/parser.mjs';
import { rows } from '../markdown/sections.mjs';
import { ids } from '../validation/plan.mjs';
import { blocks, revision } from '../markdown/entities.mjs';
import { currentPlan } from '../markdown/directory.js';
import { projectStage } from './views.mjs';

/** @param {{full?:boolean,revision?:string}} [options] */
export function relatedStage(config, plan, id, options = {}) {
  const { full = false, revision: expected } = options;
  if (expected !== undefined && expected !== plan.revision)
    throw Error('Редакция плана изменилась. Повторите чтение.');
  const projection = projectStage(plan, id, config);
  const blocksById = blocks(plan.text);
  const lines = rows(plan.text);
  const { sections } = parseDocument(plan.text);
  const byId = new Map(
    sections.flatMap((heading, index) => {
      const title = plan.text.slice(heading.start, plan.text.indexOf('\n', heading.start));
      const [entity] = ids(title, 'US|N?FR|UI|CHECK|ST');
      if (!entity) return [];
      const end = sections.slice(index + 1).find((next) => next.depth <= heading.depth)?.start;
      return [
        [
          entity,
          plan.text
            .slice(heading.start, end)
            .replace(/^<!-- .+ -->$/gm, '')
            .trim(),
        ],
      ];
    }),
  );
  function detail(entity) {
    const content =
      blocksById.get(entity)?.content ??
      byId.get(entity) ??
      lines
        .find((line) => line[0] === entity)
        ?.slice(1)
        .join(' · ');
    const link = projection.links.find((row) => row.id === entity)?.path ?? plan.path;
    if (!content) return { id: entity, link, missing: true };
    const excerpt =
      content
        .split('\n')
        .filter((line) => /^#+ |Критерий —|Ожидаемый результат —|^- \[[ x]\]/u.test(line))
        .join('\n') || content.split('\n').at(-1);
    return { id: entity, link, text: full ? content : excerpt.slice(0, 600) };
  }
  const linked = [...new Set(projection.chains.flat())];
  const current = currentPlan(config.root, plan.path);
  if (!current || revision(current) !== plan.revision)
    throw Error('Редакция плана изменилась во время сборки карточки.');
  return {
    ...projection,
    requirements: linked.filter((key) => /^(?:N?FR|US|UI)-/u.test(key)).map(detail),
    checks: [...new Set(projection.step.checks ?? [])].map(detail),
    ...(full ? { card: detail(id).text } : {}),
  };
}
