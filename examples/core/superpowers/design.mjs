import { createPlanStageCore } from 'planstage'

// readDecision возвращает последнее решение из доверенного источника.
// Если решения ещё нет, он возвращает null. При сбое источника бросает ошибку.
export function connectDesign(root, readDecision) {
  return createPlanStageCore({
    root,
    async observe({ plan }) {
      if (plan.workflow !== 'superpowers') return {}
      const key = { project: plan.project, plan: plan.id, generation: plan.generation, node: 'design' }
      const decision = await readDecision({ ...key })
      if (!decision || Object.entries(key).some(([field, value]) => decision[field] !== value)) return {}
      const { reviewer, authorized, revision, approved, revoked } = decision
      if (typeof reviewer !== 'string' || !reviewer.trim() || authorized !== true ||
          approved !== true || revoked !== false) return {}
      // Передаём редакцию из решения. Её совпадение с текущей проверит Core.
      return { planning: { approvals: { design: { revision, approved } } } }
    }
  })
}
