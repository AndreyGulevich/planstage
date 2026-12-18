import {createPlanStageCore} from "planstage";

// Учебный проект с одним автором. В приложении эти сведения передаёт
// доверенный источник. Источник должен возвращать текущее решение, включая отзыв.
export function connectDesign(root,readDecision) {
  return createPlanStageCore({
    root,actor:{id:"alice",session:"demo",workspace:root},
    archiveFacts:{required:true},
    policy:{constraints:{review:{rules:[{
      type:"architecture",source:"user",independent:true,actions:["activate","revise"]
    }]}}},
    async observe({id,stamp}) {
      const record=await readDecision({id,stamp});
      return {revisionFacts:{authors:["alice"],authorsComplete:true,reviewsComplete:true,
        reviews:record?[record]:[]}};
    }
  });
}
