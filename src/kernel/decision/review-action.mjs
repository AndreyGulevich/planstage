// create регистрирует черновик, поставку выполняет внешний клиент.
// Для этих действий в Core нет перехода согласования.
const intentActions=["activate","revise","begin"];
const resultActions=["finish","accept","complete"];
export const byResult=type=>["code","compliance","acceptance"].includes(type);
export const reviewTypes=["requirements","architecture","implementation","code","compliance","acceptance"];
export const supportsReview=(type,action)=>resultActions.includes(action) ||
  !byResult(type) && intentActions.includes(action);

export function appliesReview(rule,actions) {
  if(rule.required===false) return false;
  if(rule.actions) return rule.actions.some(action=>actions.includes(action));
  return actions.some(action=>["accept","complete"].includes(action) ||
    !byResult(rule.type) && ["activate","revise"].includes(action));
}
