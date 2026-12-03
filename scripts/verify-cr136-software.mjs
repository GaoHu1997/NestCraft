/* CR-136 软件侧静态验证：确认正式源码遵循统一编排、分步确认与提示词对照约束。
   本脚本不启动应用、不调用模型、不发送源码；真实 WebView2 视觉验证由独立脚本记录。 */
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = name => fs.readFileSync(name, 'utf8');
const panel = read('src/modules/orchestration/OrchestrationPanel.tsx');
const inspector = read('src/modules/orchestration/NodeInspector.tsx');
const canvas = read('src/modules/orchestration/FlowCanvas.tsx');
const templates = read('src/modules/orchestration/templates.ts');
const prompt = read('src/modules/orchestration/prompt-normalize.ts');
const runView = read('src/modules/orchestration/RunView.tsx');
const workspace = read('src/modules/projects/Workspace.tsx');
const projectHome = read('src/modules/projects/ProjectHome.tsx');
const css = read('src/modules/orchestration/orchestration.css');
const backend = read('src-tauri/src/commands/orchestration/mod.rs');
const flow = read('src-tauri/src/commands/orchestration/flow.rs');
const scheduler = read('src-tauri/src/commands/orchestration/scheduler.rs');
const run = read('src-tauri/src/commands/orchestration/run.rs');
const scrollbar = read('src/components/scrollbar.ts');

const checks = [];
const check = (name, condition, detail = '') => {
  assert.ok(condition, `${name}${detail ? `：${detail}` : ''}`);
  checks.push(name);
};
const block = (start, end) => {
  const from = panel.indexOf(start);
  const to = panel.indexOf(end, from + start.length);
  assert.ok(from >= 0 && to > from, `无法截取代码块 ${start}`);
  return panel.slice(from, to);
};

check(
  'SC-136-S01 正向与逆向共用同一编排面板和方向切换',
  panel.includes('orch-direction-switch') &&
    panel.includes('正向') &&
    panel.includes('逆向') &&
    panel.includes('方向只换预设节点、输入范围、默认权限和输出契约')
);
check(
  'SC-136-S02 正向与逆向各有可编辑预设，运行仍共用账本',
  templates.includes('direction: "reverse"') &&
    templates.includes('direction: "forward"') &&
    templates.includes('directionPreset') &&
    backend.includes('run::create_inner')
);

const aiBlock = block('const generateAiDraft = async () => {', 'const confirmPlan =');
check(
  'SC-136-S03 AI 只生成未保存草稿，不保存、不发布、不运行',
  aiBlock.includes('api.aiDraft') &&
    aiBlock.includes('isNew: true') &&
    !aiBlock.includes('api.runNow') &&
    !aiBlock.includes('flowSave') &&
    !aiBlock.includes('flowPublish') &&
    aiBlock.includes('尚未保存、发布或运行')
);
check(
  'SC-136-S04 AI 草稿失败不回退规则草稿，不静默切换 CLI',
  panel.includes('生成会直接失败；不会用规则草稿冒充 AI，也不会静默切换 CLI')
);

const confirmBlock = block('const confirmPlan = () =>', 'const changeSourceConsent');
check(
  'SC-136-S05 确认计划只调用 planPrepare 并核对服务端 hash，不启动运行',
  confirmBlock.includes('api.planPrepare') &&
    confirmBlock.includes('prepared.planHash !== draft.detail.publishedPlanHash') &&
    confirmBlock.includes('sourceConsent: false') &&
    !confirmBlock.includes('api.runNow')
);
const startBlock = block('const startRun = () =>', 'const currentNode');
check(
  'SC-136-S06 开始执行要求已确认计划、无阻塞，并在逆向时单独同意源码发送',
  startBlock.includes('!planConfirmed') &&
    startBlock.includes('selectedPlan.blockers.length') &&
    startBlock.includes('draft.detail.direction === "reverse" && !selectedConfirmation.sourceConsent') &&
    startBlock.includes('selectedPlan.sourceScope?.manifestHash') &&
    startBlock.includes('api.runNow')
);
check(
  'SC-136-S07 源码发送确认面板只在计划确认后显示，且列出文件数、排除项与目标',
  panel.includes('selectedPlan && planConfirmed && draftDirection === "reverse"') &&
    panel.includes('sourceScope.fileCount') &&
    panel.includes('excludedDirs') &&
    panel.includes('我确认向所示目标发送本次允许的源码')
);
check(
  'SC-136-S08 修改名称、节点、依赖、提示词或撤销后计划确认失效',
  panel.includes('const invalidatePlan') &&
    panel.includes('updateName') &&
    panel.includes('updateDefinition') &&
    panel.includes('invalidatePlan(selectedFlow)') &&
    (panel.match(/invalidatePlan\(selectedFlow\)/g) || []).length >= 3
);
check(
  'SC-136-S09 计划条明确确认不启动任务，并展示冻结 hash 与执行器',
  panel.includes('确认不会启动任务') &&
    panel.includes('计划已冻结 · 未执行') &&
    panel.includes('planHashText') &&
    panel.includes('executorRows')
);

check(
  'SC-136-S10 提示词规范保留原稿 hash，界面并列原稿与候选',
  prompt.includes('originalHash: promptHash(raw)') &&
    prompt.includes('【原始要求（逐字保留）】') &&
    inspector.includes('原稿') &&
    inspector.includes('候选') &&
    inspector.includes('candidate.originalHash')
);
check(
  'SC-136-S11 原稿变化后候选过期，提供采用、保留、再整理和撤销',
  inspector.includes('stale') &&
    inspector.includes('采用候选') &&
    inspector.includes('保留原稿') &&
    inspector.includes('再整理一次') &&
    inspector.includes('撤销本次规范')
);
check(
  'SC-136-S12 提示词规范标注为本地确定性整理，不冒充 AI',
  prompt.includes('本地确定性提示词规范，不调用模型') &&
    inspector.includes('规范提示词')
);

check(
  'SC-136-S13 画布按 DAG 分层纵向布局，并标注并行层',
  canvas.includes('computeLayout') &&
    canvas.includes('LAYER_GAP') &&
    canvas.includes('parallelLayers') &&
    canvas.includes('orch-flow-parallel') &&
    css.includes('.orch-flow-parallel')
);
check(
  'SC-136-S14 撤销、属性与画布缩放/适应入口保留',
  panel.includes('撤销') &&
    panel.includes('适应画布') &&
    panel.includes('aria-label="放大画布"')
);

check(
  'SC-136-S15 需求页与任务页都进入同一编排面板，无新建逆向独立全屏入口',
  workspace.includes('任务编排') &&
    workspace.includes('从需求编排') &&
    workspace.includes('逆向编排') &&
    workspace.includes('setSection("orchestration")') &&
    !workspace.includes('<ReverseReview project={project} active={active} initialAnalysis')
);
check(
  'SC-136-S16 旧逆向界面只保留历史运行候选弹窗',
  workspace.includes('历史逆向候选（旧版记录）') &&
    workspace.includes('legacyReverseRunId') &&
    workspace.includes('runFocus={{ runId: legacyReverseRunId }}')
);
check(
  'SC-136-S17 新建源码项目后定位统一编排，而不是旧逆向流程',
  projectHome.includes('requestLocate({ kind: "orchestration"') &&
    projectHome.includes('direction: "reverse"') &&
    !projectHome.includes('requestLocate({ kind: "reverse-run"')
);

check(
  'SC-136-S18 逆向运行禁用整体重跑，并提示回编排页重新确认',
  runView.includes('reverseRun') &&
    runView.includes('disabled={busy || !authorized || isActive(run.status) || reverseRun}') &&
    runView.includes('逆向运行不能整体重跑') &&
    backend.includes('RECONFIRM_REQUIRED')
);
check(
  'SC-136-S19 后端拒绝逆向 cron、非手动创建与调度',
  flow.includes('REVERSE_CRON') &&
    run.includes('REVERSE_MANUAL_ONLY') &&
    scheduler.includes('REVERSE_MANUAL_ONLY')
);
check(
  'SC-136-S20 后端启动复核计划 hash、源码同意与内容范围 hash',
  backend.includes('PLAN_NOT_CONFIRMED') &&
    backend.includes('SOURCE_CONSENT_REQUIRED') &&
    backend.includes('SOURCE_SCOPE_REQUIRED') &&
    backend.includes('plan_confirmed') &&
    backend.includes('source_send_consented')
);

check(
  'SC-136-S21 窄屏与滚动条策略已声明，编排滚动区未被 overflow:hidden 禁用',
  css.includes('.orch-panel.narrow') &&
    css.includes('@media(max-width:650px)') &&
    scrollbar.includes('scrollbar-active') &&
    scrollbar.includes('700') &&
    !/\.orch-(?:canvas-wrap|run-layout|editor)\{[^}]*overflow:hidden/.test(css)
);
check(
  'SC-136-S22 纵向画布默认保持 100%，仅按宽度收缩并交给滚动',
  canvas.includes('仅按宽度收缩') &&
    canvas.includes('Math.min(1, Math.max(0.6') &&
    !canvas.includes('element.clientHeight - 36')
);

const result = {
  version: 'software-cr136-static-v1',
  scope: '正式源码静态约束；不代表真实 Tauri/WebView2 视觉已验收',
  checks,
  total: checks.length,
};
fs.writeFileSync('docs/Test/cr136-software-static.json', JSON.stringify(result, null, 2));
console.log(JSON.stringify(result, null, 2));
