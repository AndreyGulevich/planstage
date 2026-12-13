export function localPolicy({ provider, workflow, size, git }, client) {
  if (provider?.type !== 'local' && workflow?.delivery !== 'commit') return;
  if (
    provider?.type !== 'local' ||
    client !== undefined ||
    workflow?.delivery !== 'commit' ||
    workflow.requireFinalAcceptance !== true ||
    Object.keys(workflow).some((key) => !['delivery', 'requireFinalAcceptance'].includes(key)) ||
    size?.analyzer !== 'git' ||
    Object.keys(size).some((key) => !['analyzer', 'warning', 'limit'].includes(key)) ||
    typeof git?.target !== 'string' ||
    !git.target.startsWith('refs/heads/')
  )
    throw Error(
      'Для local нужны commit, явная целевая ветка, git и итоговая приёмка без условий MR.',
    );
  return { target: git.target, size: { ...size } };
}
