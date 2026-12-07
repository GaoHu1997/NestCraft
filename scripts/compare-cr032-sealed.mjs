import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve, dirname, join } from 'node:path';

const [revisionFile, baselineFile, outputFile] = process.argv.slice(2);
if (!revisionFile || !baselineFile || !outputFile) throw new Error('参数：已封存待审修订、独立基线JSON、结果JSON');
const revisionPath = resolve(revisionFile);
const revisionBytes = readFileSync(revisionPath);
const revision = JSON.parse(revisionBytes);
if (revision.state !== 'awaiting_review' || !revision.proposalHash || revision.validation?.structure !== 'validated') {
  throw new Error('必须先封存平台验证后的待审D1，失败或原始模型输出不能用于通过评分');
}
const baseline = JSON.parse(readFileSync(resolve(baselineFile),'utf8'));
const baselineEpics = new Set(Array.from({length:6},(_,index)=>`EPIC-${String(index+11).padStart(3,'0')}`));
const baselineFeatures = new Set(Array.from({length:12},(_,index)=>`FEAT-${String(index+33).padStart(3,'0')}`));
const original=[];
for(const epic of baseline.tree) {
  if(!baselineEpics.has(epic.entityId)) continue;
  original.push({kind:'Epic',id:epic.entityId,title:epic.title});
  for(const feature of epic.children) {
    if(!baselineFeatures.has(feature.entityId)) continue;
    original.push({kind:'Feature',id:feature.entityId,parent:epic.entityId,title:feature.title});
    for(const story of feature.children) original.push({kind:'Story',id:story.entityId,parent:feature.entityId,title:story.title});
  }
}
const proposed=revision.proposal.nodes;
const counts=nodes=>Object.fromEntries(['Epic','Feature','Story'].map(kind=>[kind,nodes.filter(node=>node.kind===kind).length]));
const forwardCounts=counts(original),reverseCounts=counts(proposed);
const bigrams=text=>{
  const normalized=text.toLowerCase().replace(/[\s\p{P}\p{S}]/gu,'');
  return Array.from({length:Math.max(0,normalized.length-1)},(_,index)=>normalized.slice(index,index+2));
};
const dice=(left,right)=>{
  const first=bigrams(left),second=bigrams(right);
  if(!first.length||!second.length)return 0;
  const remaining=new Map();for(const gram of first)remaining.set(gram,(remaining.get(gram)??0)+1);
  let overlap=0;for(const gram of second){const count=remaining.get(gram)??0;if(count){overlap++;remaining.set(gram,count-1);}}
  return 2*overlap/(first.length+second.length);
};
const originalStories=original.filter(node=>node.kind==='Story');
const stories=proposed.filter(node=>node.kind==='Story');
const matches=stories.map(story=>{
  const best=originalStories.map(node=>({id:node.id,title:node.title,score:dice(story.title,node.title)})).sort((left,right)=>right.score-left.score)[0];
  return {bId:story.localId,bTitle:story.title,...best};
});
const titleDiceAverageBest=matches.reduce((sum,match)=>sum+match.score,0)/Math.max(1,matches.length);
const matched=matches.filter(match=>match.score>=0.6).length;
const precision=matched/Math.max(1,stories.length),recall=matched/Math.max(1,originalStories.length);
const entityF1=precision+recall?2*precision*recall/(precision+recall):0;
const domains=['项目','需求','会话','供应商','模型','CLI','代码','文件','Git','分支','知识库','文档','检索','服务器','SSH','远程','部署','审批','设置','更新','日志','诊断','验收','权限','任务'];
const proposedTitles=JSON.stringify(proposed.map(node=>node.title));
const domainHits=domains.map(domain=>({domain,hit:proposedTitles.includes(domain)}));
const domainRecall=domainHits.filter(hit=>hit.hit).length/domains.length;
const countDistance=Object.keys(forwardCounts).reduce((sum,kind)=>sum+Math.abs(forwardCounts[kind]-reverseCounts[kind]),0);
const shapeSimilarity=1-countDistance/original.length;
const planPath=join(dirname(revisionPath),`${revision.draftId}-review-plan.json`);
const plan=existsSync(planPath)?JSON.parse(readFileSync(planPath,'utf8')):null;
const designCategories=['PRD','LLD','DB','UI'];
const designs=designCategories.map(kind=>({kind,present:!!plan?.targets?.some(target=>target.kind===kind&&target.content?.trim())}));
const designCoverage=designs.filter(design=>design.present).length/designs.length;
const weightedScore=(shapeSimilarity+titleDiceAverageBest+entityF1+domainRecall+designCoverage)/5;
const result={
  metricVersion:'20261204C-five-metrics-preserved',
  sealedRevision:{path:revisionPath,sha256:createHash('sha256').update(revisionBytes).digest('hex'),proposalHash:revision.proposalHash},
  forward:{counts:forwardCounts,total:original.length},reverse:{counts:reverseCounts,total:proposed.length,claims:revision.proposal.claims.length,scenarios:stories.reduce((sum,node)=>sum+node.scenarios.length,0),acceptance:stories.reduce((sum,node)=>sum+node.scenarios.reduce((total,scenario)=>total+scenario.acceptance.length,0),0)},
  metrics:{shapeSimilarity,titleDiceAverageBest,entityPrecision:precision,entityRecall:recall,entityF1,domainRecall,designCoverage,weightedScore,domainHits},
  designs,matches,
  limitations:['保持原五项辅助指标和0.6文字匹配门槛；文字匹配不能替代独立业务事实、父子关系与关键规则审阅。','设计类别存在只说明有非空候选内容，不证明完整设计语义或UI像素恢复。','该成绩不自动证明AC-08/09通过，未知、错误和未恢复内容须单列。'],
};
writeFileSync(resolve(outputFile),JSON.stringify(result,null,2));
console.log(JSON.stringify({forward:result.forward,reverse:result.reverse,metrics:result.metrics,designs},null,2));
