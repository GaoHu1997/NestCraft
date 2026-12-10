import type { ModelCandidate, SdkState } from "@/api";
import type { FlowDefinition, FlowDirection, FlowEdge, FlowNode, NodeKind } from "./types";
import { applyCronForm, defaultCronForm } from "./cron-form";
import { nodeLabels } from "./types";

export type FlowTemplate = "forward" | "reverse" | "blank";

export function defaultConfig(kind: NodeKind, models: ModelCandidate[], clis: SdkState[], reviewClis: string[]): Record<string, unknown> {
  const cli = clis.find(item => item.enabled && item.installState === "installed" && models.some(model => model.protocol === (item.id === "claude" ? "anthropic" : "openai")))?.id ?? "";
  const model = models.find(item => item.protocol === (cli === "claude" ? "anthropic" : "openai"));
  const common = { input: "当前项目资料与上游输出", reference: "项目设计与约定", outputLabel: "", inputFiles: [] };
  if (kind === "start") return { ...applyCronForm({}, defaultCronForm()), trigger: "manual", timezone: "Asia/Shanghai", catchUp: "skip", overlap: "skip", queueLimit: 1, maxRunMinutes: 120, parallelism: 2 };
  if (kind === "exec") return { ...common, cli, providerId: model?.providerId ?? "", model: model?.modelId ?? "", effort: "", permission: cli === "grok" ? "default" : "agent", prompt: "核对输入资料，在当前任务范围内完成工作，保留依据、结果与未解决事项。", timeoutSec: 1800, retries: 0 };
  if (kind === "review") {
    const reviewers = clis.filter(item => reviewClis.includes(item.id) && item.enabled && item.installState === "installed" && models.some(model => model.protocol === (item.id === "claude" ? "anthropic" : "openai")));
    return { ...common, prompt: "复核本次结果是否满足当前任务要求，记录通过或不通过、问题和证据。", members: ["复核实现正确性与需求覆盖。", "独立复核边界情况、验证记录与遗漏。"].map((role, index) => {
      const reviewer = reviewers[index % (reviewers.length || 1)]?.id ?? "";
      const reviewModel = models.find(item => item.protocol === (reviewer === "claude" ? "anthropic" : "openai"));
      return { id: crypto.randomUUID(), cli: reviewer, providerId: reviewModel?.providerId ?? "", model: reviewModel?.modelId ?? "", effort: reviewModel?.defaultEffort ?? "", role };
    }), rounds: 1, rule: "all_pass", timeoutSec: 300 };
  }
  if (kind === "branch") return { source: "", expression: 'verdict == "pass"', maxReturns: 3 };
  if (kind === "join") return { ...common, mode: "local" };
  if (kind === "system") return { ...common, action: "checkpoint" };
  if (kind === "human") return { approvalScope: "", passRule: "", checklist: "" };
  if (kind === "end") return { status: "succeeded" };
  return {};
}

export function newNode(kind: NodeKind, count: number, models: ModelCandidate[], clis: SdkState[], reviewClis: string[]): FlowNode {
  return { id: crypto.randomUUID(), type: kind, title: nodeLabels[kind], x: 150 + count % 4 * 190, y: 150 + Math.floor(count / 4) * 130, config: defaultConfig(kind, models, clis, reviewClis) };
}

export const reverseTemplateDescription = "扫描源码并登记需求，再并行生成 PRD／LLD／DB／UI；两阶段独立评审，最多三轮，保留问题继续。";

function reverseTemplate(models: ModelCandidate[], clis: SdkState[], reviewClis: string[]): FlowDefinition {
  const node = (id: string, type: NodeKind, title: string, row: number, config: Record<string, unknown> = {}, column = 0): FlowNode => ({
    id, type, title, x: 220 + column * 310, y: 20 + row * 139,
    config: { ...defaultConfig(type, models, clis, reviewClis), ...config },
  });
  const source = "使用本次冻结源码、平台约定和有效上游产物。源码只读，不访问凭证、私密数据或范围外文件，不修改业务代码。区分源码事实、推断与待核验项，不把流程结束等同评审通过或用户验收。";
  const fields = (input: string, outputLabel: string, prompt: string) => ({
    input, outputLabel, prompt: `${prompt}\n\n${source}`, inputMode: "ancestors",
    reference: "本次源码版本、入口覆盖与证据索引、当前有效产物和评审问题",
  });
  const exec = (id: string, title: string, row: number, input: string, output: string, prompt: string, extra: Record<string, unknown> = {}, column = 0) => {
    const spec = node(id, "exec", title, row, { ...fields(input, output, prompt), sourceScope: "project-source", ...extra }, column);
    spec.config.permission = spec.config.cli === "grok" ? "default" : "plan";
    return spec;
  };
  const documents = [
    ["prd", "PRD", "业务目标、范围、流程、规则、权限、例外与待确认项；引用 Story／AC，不重复编造验收依据。"],
    ["lld", "LLD", "架构、模块、接口契约、调用关系、失败处理和限制；分别标注既有实现与建议。"],
    ["db", "DB", "存储与迁移、实体字段、关系、约束和索引；无持久数据设计时说明不适用依据。"],
    ["ui", "UI", "页面、导航、交互及适用的正常、空、错误、无权限状态；注明从源码恢复的范围、设计缺口与不可推断内容。可查看稿使用含 head 的独立 HTML，不引入外链或真实业务执行；继承 UI-SCROLL-001（700ms）。"],
  ] as const;
  const documentIds = documents.map(([id]) => id);
  const forkId = "documents-fork", joinId = "documents-merge";
  const edge = (from: string, to: string, condition?: "true" | "false"): FlowEdge => ({
    id: `e-${from}-${to}`, from, to, ...(condition ? { condition } : {}), ...(condition === "false" ? { kind: "return" } : {}),
  });
  const branches = documentIds.map(id => edge(forkId, id));
  const review = (id: string, title: string, row: number, input: string, checklist: string, roles: string[], targets: string) => {
    const spec = node(id, "review", title, row, fields(input, "评审结论与遗留问题", [
      `独立核对本次冻结输入：${checklist}。不调用工具、不写文件、不把未提供的证据当成通过。`,
      `逐项按现有评审结构提交结论、问题和依据。每条问题在 issues 字符串中写 targetNodeId=<实际节点ID>，允许目标：${targets}。多责任问题分别写出目标，不要求补充测试资料。`,
      "每个阶段独立最多三次评审尝试（含首轮）；前两次否决按问题回补，第三次仍不通过则携原问题继续。内部讨论不占返工次数，不把耗尽写为全员通过。",
    ].join("\n")));
    const members = spec.config.members as Record<string, unknown>[];
    spec.config.members = members.map((member, index) => ({ ...member, role: roles[index] ?? member.role }));
    return spec;
  };
  const judgment = (id: string, title: string, row: number, source: string, targets?: string[]) => node(id, "branch", title, row, {
    source, maxReturns: 2, onReturnLimit: "continue", ...(targets ? { reworkTargets: targets } : {}),
  });
  const nodes = [
    node("start", "start", "开始", 0, { templateRef: "reverse", templateVersion: 2 }),
    exec("scan", "① 扫描画像与代码索引", 1, "所选源码、冻结清单及排除范围", "项目画像与代码证据索引", [
      "识别项目用途及形态（前端、后端、全栈、桌面、CLI、库或混合项目），核对依赖、入口、接口、数据存储及模块职责。",
      "按路径、关键符号、调用关系、入口职责及可核查位置建立索引；记录冻结版本、已扫描范围、排除项与未知项。输出项目画像和可逐条取证的入口清单，不提前构造完整需求树。",
    ].join("\n")),
    exec("extract", "② 取证并登记 E/F/S/AC", 2, "画像、入口索引与需求评审问题（如有）", "需求与源码证据登记回执", [
      "以独立业务成果为史诗、完整能力为特性、可验收场景为故事。保留唯一父链、稳定批内编号、业务规则与 AC；逐项记录入口已映射、不适用或待查证及其原因。返工时用相同 key 定向修订，保留人工资料。",
      '最终仅输出纯 JSON：{"requirements":[{"key":"稳定键","kind":"epic|feature|story","parentKey":null,"title":"标题","content":"Markdown 正文（无 front matter）","evidenceIds":["证据键"]}],"evidenceRefs":[{"id":"证据键","path":"冻结项目相对路径","startLine":1,"endLine":1}],"coverage":[]}。仅 Epic 可省略父项，按实际冻结文件核对证据行。',
      "登记由宿主完成。必须依据平台返回的真实编号、父链和需求页回读证明可见性；不要自行写需求文件或调用猜测的工具。",
    ].join("\n"), { resultAction: "register-requirements" }),
    review("requirements-review", "③ 多 CLI 需求评审", 3, "完整需求树、入口覆盖、冻结源码证据及登记回执",
      "从代码入口反查漏项，从需求反查证据、虚构、重复、错误归属及不可验证的 AC；核对需求页真实回读",
      ["独立复核业务覆盖、正常／异常及权限场景。", "独立复核唯一父链、稳定编号、代码证据及登记回执。"], "extract"),
    judgment("requirements-gate", "需求评审是否全员通过", 4, "requirements-review"),
    node(forkId, "branch", "④ 并行生成追踪资料", 5, {
      mode: "parallel", strategy: "PRD / LLD / DB / UI · 并行", joinId,
      routes: Object.fromEntries(branches.map((branch, index) => [branch.id, { label: `${documents[index][1]}资料`, scope: documents[index][2] }])),
    }),
    ...documents.map(([id, label, details], index) => exec(id, `${label}资料`, 6,
      "已登记需求树、代码证据、需求阶段遗留问题、本分类回补任务", `${label}资料与回读回执`, [
        `仅生成 ${label}：${details} 每项说明关联 Story／AC、来源版本、证据、冲突与待补充项。返工仅修本分类，不覆盖其它资料或改变需求确认状态。`,
        `最终仅输出纯 JSON：{"documents":[{"name":"文件名.${id === "ui" ? "html" : "md"}","content":"完整正文"}],"notApplicable":null}。不适用时 documents 为空并填写非空依据（仅 DB／UI）。文件由宿主限定目录写入并回读；不直接写文件，不生成测试资料。`,
      ].join("\n"), { branchId: forkId, parallelGroup: forkId, resultAction: "write-design-documents", documentKind: id }, index)),
    node(joinId, "join", "四类资料汇聚", 7, { mode: "local", description: "等待 PRD／LLD／DB／UI 四路完成；定向补充后复用未修改的有效资料。" }),
    review("documents-review", "⑤ 多 CLI 资料评审", 8, "四类完整资料、需求登记、源码证据、AC 映射与遗留问题",
      "核对 PRD／LLD／DB／UI 的适用状态、可访问性、业务和接口一致性，以及不适用说明，不把缺少测试资料视为遗漏",
      ["独立复核 PRD 业务规则与 UI 页面／状态及需求映射。", "独立复核 LLD 契约、DB 约束、源码依据及四类资料一致性。"], documentIds.join("、")),
    judgment("documents-gate", "资料评审是否全员通过", 9, "documents-review", documentIds),
    exec("summary", "⑥ 结果汇总并结束", 10, "项目画像、登记回执、四类资料、两阶段结论及历史回补问题", "逆向结果汇总", [
      "汇总本次版本、覆盖范围、需求页登记及资料入口。没有回读回执的内容不得标为已登记。逐阶段列评审轮数、结论、遗留问题、证据、影响、责任与下一步。",
      "明确区分全员通过、第三轮否决后继续、未执行或技术阻断；保留两阶段未解决事项，不代签用户验收，不生成测试资料。",
    ].join("\n")),
    node("end", "end", "结束", 11),
  ];
  return { schemaVersion: 1, direction: "reverse", origin: "manual", nodes, edges: [
    edge("start", "scan"), edge("scan", "extract"), edge("extract", "requirements-review"), edge("requirements-review", "requirements-gate"),
    edge("requirements-gate", forkId, "true"), edge("requirements-gate", "extract", "false"),
    ...branches, ...documentIds.map(id => edge(id, joinId)),
    edge(joinId, "documents-review"), edge("documents-review", "documents-gate"), edge("documents-gate", "summary", "true"),
    edge("documents-gate", forkId, "false"), edge("summary", "end"),
  ] };
}

export function flowTemplate(template: FlowTemplate, models: ModelCandidate[], clis: SdkState[], reviewClis: string[]): FlowDefinition {
  if (template === "reverse") return reverseTemplate(models, clis, reviewClis);
  const prompt = (title: string) => `目标：${title}。\n\n输入：已选择的需求、设计与上游输出。\n\n执行要求：\n1. 核对本节点的输入资料和参考信息。\n2. 在当前任务范围内完成工作，说明依据与未解决项。\n3. 保留用户已有修改；缺少必要信息时明确说明。\n\n输出：完成本节点指定结果，附简要说明，供下游继续使用。`;
  const node = (id: string, type: NodeKind, title: string, index: number, extra: Record<string, unknown> = {}): FlowNode => ({ id, type, title, x: 220, y: 20 + index * 139, config: { ...defaultConfig(type, models, clis, reviewClis), ...(!["start", "end", "branch"].includes(type) ? { prompt: prompt(title), input: "当前项目资料", outputLabel: `${title}.md` } : {}), ...extra } });
  const start = node("start", "start", "开始", 0, { templateRef: template, templateVersion: 1 });
  if (template === "blank") return { schemaVersion: 1, direction: "forward", origin: "manual", nodes: [start, node("end", "end", "结束", 1)], edges: [{ id: "start-end", from: "start", to: "end" }] };
  const nodes = [
    start,
    node("prepare", "exec", "理解需求与设计", 1),
    node("work", "exec", "实现任务", 2),
    node("verify", "exec", "验证结果", 3),
    node("review", "review", "评审结果", 4),
    node("decision", "branch", "评审是否通过", 5, { source: "review" }),
    node("end", "end", "结束", 6),
  ];
  const edges = nodes.slice(0, -1).map((item, index) => ({ id: `e-${item.id}-${nodes[index + 1].id}`, from: item.id, to: nodes[index + 1].id, condition: item.type === "branch" ? "true" : null }));
  return { schemaVersion: 1, direction: "forward", origin: "manual", nodes, edges: [...edges, { id: "e-decision-return", from: "decision", to: "work", condition: "false", kind: "return" }] };
}

export function directionPreset(direction: FlowDirection, models: ModelCandidate[], clis: SdkState[], reviewClis: string[]): FlowDefinition {
  return flowTemplate(direction, models, clis, reviewClis);
}
