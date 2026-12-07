(() => {
  "use strict";

  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
  const esc = value => String(value ?? "").replace(/[&<>"']/g, char => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[char]);
  const clone = value => JSON.parse(JSON.stringify(value));

  const svg = paths => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
  const ICON = {
    execution: svg('<polyline points="4 17 10 11 4 5"/><line x1="12" y1="19" x2="20" y2="19"/>'),
    review: svg('<path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/>'),
    branch: svg('<line x1="6" y1="3" x2="6" y2="15"/><circle cx="18" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M18 9a9 9 0 0 1-9 9"/>'),
    merge: svg('<circle cx="18" cy="18" r="3"/><circle cx="6" cy="6" r="3"/><path d="M6 21V9a9 9 0 0 0 9 9"/>'),
    human: svg('<path d="M16 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="8.5" cy="7" r="4"/><polyline points="17 11 19 13 23 9"/>'),
    system: svg('<line x1="4" y1="21" x2="4" y2="14"/><line x1="4" y1="10" x2="4" y2="3"/><line x1="12" y1="21" x2="12" y2="12"/><line x1="12" y1="8" x2="12" y2="3"/><line x1="20" y1="21" x2="20" y2="16"/><line x1="20" y1="12" x2="20" y2="3"/><line x1="1" y1="14" x2="7" y2="14"/><line x1="9" y1="8" x2="15" y2="8"/><line x1="17" y1="16" x2="23" y2="16"/>'),
    plus: svg('<line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>'),
    trash: svg('<polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14H6L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4h6v2"/>'),
    wand: svg('<path d="M15 4V2"/><path d="M15 16v-2"/><path d="M8 9h2"/><path d="M20 9h2"/><path d="M17.8 11.8L19 13"/><path d="M15 9l-9 9"/><path d="M17.8 6.2L19 5"/><path d="M12.2 6.2L11 5"/>'),
    chevron: svg('<polyline points="9 18 15 12 9 6"/>'),
    close: svg('<line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>'),
    alert: svg('<path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/>'),
  };

  const KIND = {
    execution: { label: "执行节点", kicker: "CLI 执行", icon: ICON.execution, picker: "选择一个 CLI 与模型执行任务" },
    review: { label: "评审节点", kicker: "独立复核", icon: ICON.review, picker: "独立 CLI 复核证据与结果" },
    branch: { label: "分支", kicker: "并行分流", icon: ICON.branch, picker: "按条件拆成多路并行分支" },
    merge: { label: "汇聚", kicker: "等待全部上游", icon: ICON.merge, picker: "等待全部上游后合并" },
    system: { label: "系统步骤", kicker: "本地规则", icon: ICON.system, picker: "本地确定性动作，不调用模型" },
    human: { label: "人工门", kicker: "人工确认", icon: ICON.human, picker: "必须由人确认，AI 不代替" },
  };
  const KIND_ORDER = ["execution", "review", "branch", "merge", "system", "human"];
  const LEAF_KINDS = ["execution", "review", "system", "human"];
  const CLI_MODELS = {
    "Codex": ["Codex 默认（已登记）", "Codex 长上下文（已登记）", "GPT-5.2 Codex（已登记）"],
    "Claude": ["Claude Sonnet（已登记）", "Claude Opus（已登记）"],
    "Grok": ["Grok Code（已登记）"],
  };
  const CLI_OPTIONS = Object.keys(CLI_MODELS);
  const PERMISSIONS = ["只读", "工作区写入", "完全访问"];
  const TIMEOUTS = ["10 分钟", "20 分钟", "30 分钟", "60 分钟"];
  const RETRIES = ["不重试", "1 次", "2 次"];
  const LETTERS = "ABCDEFGH";
  const PHASE_META = {
    empty: { label: "等待生成", tone: "muted" },
    generating: { label: "AI 正在生成草稿", tone: "active" },
    draft: { label: "未确认", tone: "draft" },
    modified: { label: "有未确认修改", tone: "invalid" },
    confirmed: { label: "计划已确认", tone: "confirmed" },
    running: { label: "运行已创建 · 演示", tone: "confirmed" },
    failed: { label: "生成失败", tone: "invalid" },
    blocked: { label: "无可用 CLI", tone: "invalid" },
  };

  const params = new URLSearchParams(location.search);
  const fixture = params.get("fixture") || "";
  const initialDirection = params.get("direction") === "forward" ? "forward" : "reverse";
  const initialTheme = params.get("theme") === "dark" ? "dark" : "light";

  const modelOptionsFor = cli => CLI_MODELS[cli] || [cli === "—" ? "—" : `${cli} 默认（已登记）`];
  const effortOptionsFor = (cli, model) => cli === "Codex"
    ? (model.includes("长上下文") ? ["medium", "high"] : ["low", "medium", "high"])
    : cli === "Claude" ? ["low", "medium", "high", "max"] : [];
  const effortLabel = effort => effort || "不指定（由 CLI 决定）";
  const shortModel = model => String(model || "—").replace("（已登记）", "");
  const spec = (goal, input, rules, forbidden, output, done) => ({ goal, input, rules, forbidden, output, done });
  const branchCondition = {
    space: "路径命中项目、空间、元数据或文件定位相关目录",
    orchestration: "路径命中任务、编排、运行、派发或执行账本相关目录",
    knowledge: "路径命中知识库、模型、上下文或检索相关目录",
    session: "路径命中会话、CLI、运行事件或归档相关目录",
  };

  function reversePreset(limit = "standard") {
    const deep = limit === "deep";
    const shardDefs = [
      {
        id: "shard-space",
        branch: "A",
        branchLabel: "项目空间",
        title: "并行分片 A · 项目空间",
        desc: "调查项目、空间、元数据与文件定位；与其它分片同时执行，只读。",
        cli: "Codex",
        model: "Codex 默认（已登记）",
        prompt: "并行分析分片 A：调研项目、空间、元数据与文件定位相关目录；只读，不修改。保留 `src-tauri` 路径，输出证据路径、候选能力与未知项。",
        rationale: "分片 A 聚焦项目空间；与其它分片独立，可并行缩短读取时间。",
        condition: branchCondition.space,
        spec: spec(
          "只读调研项目、空间、元数据与文件定位相关实现，产出候选能力和证据路径。",
          "模块地图、冻结源码清单中属于项目空间范围的只读文件。",
          ["只处理分片 A 的路径范围。", "保留原路径、命令、错误码与版本号。", "事实与推断分开记录。"],
          ["不得读取其它分片的专属范围。", "不得修改文件或补写缺失证据。"],
          "候选能力、场景、证据路径、未知项的紧凑清单。",
          "分片范围内关键入口与数据流有证据，未知项可定位。"
        ),
      },
      {
        id: "shard-orchestration",
        branch: "B",
        branchLabel: "任务编排",
        title: "并行分片 B · 任务编排",
        desc: "调查任务、编排、运行与执行账本；与其它分片同时执行，只读。",
        cli: "Codex",
        model: "Codex 默认（已登记）",
        prompt: "并行分析分片 B：调研任务、编排、运行、派发与执行账本相关目录；只读，不修改。保留 `src-tauri` 路径，输出证据路径、候选能力与未知项。",
        rationale: "分片 B 聚焦任务与执行；与分片 A 无重复读取，适合并行。",
        condition: branchCondition.orchestration,
        spec: spec(
          "只读调研任务、编排、运行、派发与执行账本相关实现，产出候选能力和证据路径。",
          "模块地图、冻结源码清单中属于任务编排范围的只读文件。",
          ["只处理分片 B 的路径范围。", "保留原路径、命令、错误码与版本号。", "事实与推断分开记录。"],
          ["不得读取分片 A 的专属范围。", "不得修改文件或启动任何任务。"],
          "候选能力、场景、证据路径、未知项的紧凑清单。",
          "分片范围内关键入口与数据流有证据，未知项可定位。"
        ),
      },
      {
        id: "shard-knowledge",
        branch: "C",
        branchLabel: "知识与模型",
        title: "并行分片 C · 知识与模型",
        desc: "调查知识库、模型与上下文能力；与其它分片同时执行，只读。",
        cli: "Claude",
        model: "Claude Sonnet（已登记）",
        prompt: "并行分析分片 C：调研知识库、模型与上下文相关目录；只读，不修改。保留原文路径与配置键，输出证据、候选能力与未知项。",
        rationale: "知识库与模型配置文本较多，选择 Claude Sonnet 做结构化归纳；仍限定只读范围。",
        condition: branchCondition.knowledge,
        spec: spec(
          "只读调研知识库、模型与上下文相关实现，输出候选能力与证据。",
          "模块地图和冻结清单中属于知识与模型范围的只读文件。",
          ["只处理分片 C。", "保留配置键、路径和版本号。", "事实与推断分开。"],
          ["不得读取私有资料或未授权路径。", "不得修改配置或提示词。"],
          "候选能力、证据、未知项的紧凑清单。",
          "关键入口、配置边界和数据流有证据；未知项可定位。"
        ),
      },
      {
        id: "shard-session",
        branch: "D",
        branchLabel: "会话与运行",
        title: "并行分片 D · 会话与运行",
        desc: "调查会话、CLI、运行事件与归档；与其它分片同时执行，只读。",
        cli: "Grok",
        model: "Grok Code（已登记）",
        prompt: "并行分析分片 D：调研会话、CLI、运行事件与归档相关目录；只读，不修改。保留事件名、状态码和路径，输出证据与未知项。",
        rationale: "会话与运行链路事件较多，选择 Grok Code 做快速事件梳理；仅限只读。",
        condition: branchCondition.session,
        spec: spec(
          "只读调研会话、CLI、运行事件与归档相关实现，输出候选能力与证据。",
          "模块地图和冻结清单中属于会话与运行范围的只读文件。",
          ["只处理分片 D。", "保留事件名、状态码与路径。", "事实与推断分开。"],
          ["不得创建会话、启动 CLI 或重放运行。", "不得修改任何文件。"],
          "候选能力、事件链、证据和未知项。",
          "关键事件链有证据，失败与未知状态不被伪造成成功。"
        ),
      },
    ];
    const selectedShards = deep ? shardDefs : shardDefs.slice(0, 2);
    const branchGroup = "branch-reverse";
    const mergeId = "merge";
    const nodes = [
      {
        id: "freeze",
        kind: "system",
        title: "冻结源码清单",
        desc: "按项目权限固定路径、排除规则与快照版本；后续节点只读此清单。",
        depends: [],
        cli: "—",
        model: "本地规则",
        permission: "只读",
        systemAction: "生成只读清单",
        systemInput: "项目元数据、.gitignore、路径权限",
        systemOutput: "冻结清单、排除项与快照版本",
        failurePolicy: "失败即停止",
        prompt: "读取项目元数据、.gitignore 与路径权限，生成冻结源码清单；排除 docs、测试夹具、二进制和未授权路径。只输出清单与排除原因。",
        rationale: "本地系统步骤，不经过模型；先冻结范围，避免后续分片越界。",
      },
      {
        id: "map",
        kind: "execution",
        title: "生成模块地图",
        desc: "按目录、入口和依赖建立业务域分组；只读清单，不改文件。",
        depends: ["freeze"],
        cli: "Codex",
        model: "Codex 默认（已登记）",
        permission: "只读",
        inputScope: "冻结源码清单、允许读取的目录元数据、入口与依赖证据",
        timeout: "20 分钟",
        retry: "1 次",
        prompt: "调研 `src-tauri` 与 `src` 的目录、入口和依赖关系，按业务域整理模块地图。只做调研，不改文件；保留原始路径，列出证据路径和不确定项。",
        rationale: "主要负责仓库结构与依赖阅读，选择 Codex 默认模型；当前不需要长上下文。",
        spec: spec(
          "只读调研 `src-tauri` 与 `src` 的目录、入口和依赖关系，产出业务域分组候选；本节点不修改文件。",
          "冻结源码清单、允许读取的目录元数据、入口与依赖证据。",
          ["按业务域分组，不按文件数量拆节点。", "保留 `src-tauri`、`src` 等原始路径，只引用冻结清单内的证据。", "明确区分事实、推断和未知项。"],
          ["不得修改任何文件或生成正式需求。", "不得把“调研”改成“修改”，也不得扩大源码范围。"],
          "业务域候选表：名称、证据路径、入口／依赖摘要、未知项。",
          "每个业务域至少有一条清单内证据；未覆盖路径写明原因。"
        ),
      },
      {
        id: "reverse-branch",
        kind: "branch",
        title: "按业务域分流",
        desc: deep ? "按模块地图把四个业务域拆成并行分析分片；全部完成后汇聚。" : "按模块地图把两个业务域拆成并行分析分片；全部完成后汇聚。",
        depends: ["map"],
        branchStrategy: "按业务域与路径",
        branches: selectedShards.map(shard => ({ label: shard.branchLabel, condition: shard.condition })),
        branchGroup,
        mergeId,
        rationale: "各分片证据范围相对独立，适合并行读取；汇聚节点等待全部完成后再合并。",
      },
      ...selectedShards.map(shard => ({
        ...shard,
        kind: "execution",
        depends: ["reverse-branch"],
        permission: "只读",
        inputScope: `模块地图、冻结源码清单中属于${shard.branchLabel}范围的只读文件`,
        timeout: "20 分钟",
        retry: "1 次",
        parallelGroup: branchGroup,
      })),
      {
        id: mergeId,
        kind: "merge",
        title: deep ? "合并四路业务能力与场景" : "合并业务能力与场景",
        desc: "等待全部分片完成，去重、对齐证据并标出冲突；不补齐无证据结论。",
        depends: selectedShards.map(shard => shard.id),
        mergeMode: "模型汇总",
        cli: "Codex",
        model: "Codex 长上下文（已登记）",
        mergeStrategy: "按证据去重",
        conflictPolicy: "保留双方证据",
        waitAll: true,
        outputFormat: "业务能力、场景、证据矩阵、冲突与未知项",
        prompt: "等待全部分片完成，合并业务能力与场景；按证据去重，保留冲突和未知项。只读，不修改文件，不补造无证据事实。",
        rationale: "需要同时持有全部分片摘要，选择 Codex 长上下文模型；覆盖不足时保留未知。",
        branchId: "reverse-branch",
      },
      {
        id: "verify",
        kind: "review",
        title: "校验覆盖与证据",
        desc: "独立评审覆盖、证据与未知项；发现缺口只报告，不自动补齐。",
        depends: [mergeId],
        reviewMode: "独立 CLI 复核",
        reviewerCli: "Claude",
        reviewerModel: "Claude Sonnet（已登记）",
        maxRounds: "1 轮",
        reviewRules: "对照冻结源码清单校验候选覆盖、证据路径和未知项；检查路径、行段与冲突。发现缺口只报告，不补齐、不改文件。",
        passCriteria: "每项候选都能回溯到冻结清单证据；冲突、未覆盖范围和未知项明确。",
        failureAction: "退回合并节点补充证据",
        prompt: "对照冻结源码清单校验本次候选的覆盖与证据，检查路径、行段和未知项。",
        rationale: "使用与规划不同的 Claude 做交叉评审，降低同源盲点；最终仍由人工门确认。",
      },
      {
        id: "review",
        kind: "human",
        title: "人工审核候选",
        desc: "由用户核对范围、排除、证据和未知项；审核前不接纳、不执行后续任务。",
        depends: ["verify"],
        approver: "任务发起人",
        approvalScope: "冻结范围、排除项、证据路径、冲突、未知项与候选结论",
        passRule: "仅在你的明确确认后接纳候选；不得由 AI 自动代替。",
        timeoutAction: "保持等待",
        prompt: "核对冻结范围、排除项、证据路径、冲突和未知项；仅在你的明确确认后接纳候选。",
        rationale: "最后一道人工门，防止 AI 自动接纳或扩权。",
      },
    ];

    if (limit === "minimal") {
      const minimalVerify = clone(nodes.find(node => node.id === "verify"));
      minimalVerify.depends = ["map"];
      const minimalHuman = clone(nodes.find(node => node.id === "review"));
      minimalHuman.depends = ["verify"];
      return [
        clone(nodes[0]),
        clone(nodes[1]),
        minimalVerify,
        minimalHuman,
      ];
    }
    return nodes;
  }

  function forwardPreset(limit = "standard") {
    const nodes = [
      {
        id: "f-snapshot",
        kind: "system",
        title: "冻结需求与验收",
        desc: "锁定本次 Story、验收标准、依赖和排除范围；后续节点只读快照。",
        depends: [],
        cli: "—",
        model: "本地规则",
        permission: "只读",
        systemAction: "冻结需求快照",
        systemInput: "Story、验收标准、依赖与排除范围",
        systemOutput: "只读需求快照与版本",
        failurePolicy: "失败即停止",
        prompt: "冻结本次 Story、验收标准、依赖与排除范围，生成只读需求快照；不启动任务。",
        rationale: "先冻结范围，后续执行和验证共用同一份输入。",
      },
      {
        id: "f-implement",
        kind: "execution",
        title: "实现已确认范围",
        desc: "按冻结需求修改工作区并记录改动；不扩展验收范围。",
        depends: ["f-snapshot"],
        cli: "Codex",
        model: "Codex 默认（已登记）",
        permission: "工作区写入",
        inputScope: "冻结 Story、验收标准、依赖与允许修改的文件范围",
        timeout: "30 分钟",
        retry: "1 次",
        prompt: "按冻结需求与验收标准实现本次范围，记录改动和验证入口。不要修改范围外文件，不更新未授权需求。",
        rationale: "编码与跨文件修改为主，选择 Codex 默认模型；写入权仅限工作区。",
        spec: spec(
          "按冻结需求实现本次范围，保持改动最小并能对应验收标准。",
          "冻结 Story、验收标准、依赖、允许修改的文件范围。",
          ["每项改动可对应验收标准。", "保留既有授权和排除范围。", "记录验证入口。"],
          ["不得修改范围外文件。", "不得把“已实现”写成“已验收”。"],
          "改动摘要、文件清单、验证命令与未完成项。",
          "范围内实现完成，验证入口可执行，未验项明确。"
        ),
      },
      {
        id: "f-verify",
        kind: "review",
        title: "独立复核验证证据",
        desc: "用另一 CLI 复核实现、测试和验收证据；不只跑构建就宣称业务通过。",
        depends: ["f-implement"],
        reviewMode: "独立 CLI 复核",
        reviewerCli: "Claude",
        reviewerModel: "Claude Sonnet（已登记）",
        maxRounds: "1 轮",
        reviewRules: "核对改动与验收标准，检查构建、测试、回归、失败与未验项；不以构建成功替代业务验收。",
        passCriteria: "每项验收标准有结果或明确未验原因；失败没有伪装成通过。",
        failureAction: "退回实现节点补充证据",
        prompt: "运行已登记的构建、测试和适用回归，核对验收标准；失败保留原始输出，不把未执行项写成通过。",
        rationale: "由独立 CLI 复核证据，减少实现阶段同源盲点；结论仍要用户验收。",
      },
      {
        id: "f-sync",
        kind: "execution",
        title: "同步文档与状态",
        desc: "同步需求、设计、验证记录与状态；不擅自升级验收结论。",
        depends: ["f-verify"],
        cli: "Claude",
        model: "Claude Sonnet（已登记）",
        permission: "工作区写入",
        inputScope: "实现结果、验证输出、现有需求和设计文档",
        timeout: "20 分钟",
        retry: "1 次",
        prompt: "同步需求、设计、验证记录与状态；保留未验项和用户验收边界，不擅自升级完成状态。",
        rationale: "文档整理与一致性核对为主，选择 Claude Sonnet；写权限限于已授权文档。",
        spec: spec(
          "同步本次实现涉及的需求、设计与验证记录，保持事实一致。",
          "实现结果、验证输出、现有需求和设计文档。",
          ["事实与计划分开。", "未验项保留。", "用户验收与自动验证分开。"],
          ["不得改写实际结果或删除历史证据。", "不得把待验收写成已完成。"],
          "同步文件清单、状态变化、剩余风险。",
          "相关文档与验证结果一致，遗留项有归属。"
        ),
      },
      {
        id: "f-review",
        kind: "human",
        title: "人工验收",
        desc: "由用户核对实际结果与视觉；确认前不标记完成、不发布。",
        depends: ["f-sync"],
        approver: "任务发起人",
        approvalScope: "实际结果、验收标准、视觉对照、遗留项与发布范围",
        passRule: "仅在明确确认后标记完成；技术验证通过不等于用户已验收。",
        timeoutAction: "保持等待",
        prompt: "核对实际结果、验收标准、视觉与遗留项；仅在明确确认后标记完成。",
        rationale: "最终业务验收必须由用户确认。",
      },
    ];

    if (limit === "minimal") {
      const minimalVerify = clone(nodes.find(node => node.id === "f-verify"));
      minimalVerify.depends = ["f-implement"];
      const minimalHuman = clone(nodes.find(node => node.id === "f-review"));
      minimalHuman.depends = ["f-verify"];
      return [
        clone(nodes[0]),
        clone(nodes[1]),
        minimalVerify,
        minimalHuman,
      ];
    }

    if (limit === "deep") {
      const risk = {
        id: "f-risk",
        kind: "review",
        title: "风险与回归复核",
        desc: "独立复核风险、异常路径和关键回归；只报告，不修改源码。",
        depends: ["f-sync"],
        reviewMode: "独立 CLI 复核",
        reviewerCli: "Grok",
        reviewerModel: "Grok Code（已登记）",
        maxRounds: "1 轮",
        reviewRules: "复核本次改动的风险、异常路径和关键回归，交叉检查验证证据；只报告。",
        passCriteria: "高风险项有结论或明确转人工；未验证范围不被隐藏。",
        failureAction: "转人工门决定",
        prompt: "复核本次改动的风险、异常路径和关键回归，交叉检查验证证据。",
        rationale: "独立风险复核使用另一 CLI，避免与实现阶段同源盲点；保持只读。",
      };
      const docCheck = {
        id: "f-doc-check",
        kind: "execution",
        title: "文档一致性复核",
        desc: "复核需求、设计、验证和状态是否互相矛盾；只报告差异。",
        depends: ["f-risk"],
        cli: "Claude",
        model: "Claude Sonnet（已登记）",
        permission: "只读",
        inputScope: "同步后的文档、验证日志和实现摘要",
        timeout: "20 分钟",
        retry: "1 次",
        prompt: "复核需求、设计、验证和状态是否一致，列出矛盾与缺失证据。只报告，不直接修改文档。",
        rationale: "长文本一致性核对适合 Claude Sonnet；只读复核，修改仍回到人工决定。",
        spec: spec(
          "复核需求、设计、验证记录与状态的一致性，列出差异。",
          "同步后的文档、验证日志和实现摘要。",
          ["按事实链核对。", "区分缺失和矛盾。", "保留历史记录。"],
          ["不得擅自改写文档。", "不得删除未验项。"],
          "一致项、矛盾项、缺失项和建议处理入口。",
          "所有差异可定位并有处理建议。"
        ),
      };
      const reviewIndex = nodes.findIndex(node => node.id === "f-review");
      nodes.splice(reviewIndex, 0, risk, docCheck);
      nodes.find(node => node.id === "f-review").depends = ["f-doc-check"];
    }
    return nodes;
  }

  function makeDraft(direction, limit = "standard", origin = "ai") {
    const nodes = direction === "forward" ? forwardPreset(limit) : reversePreset(limit);
    return {
      direction,
      nodes,
      phase: "draft",
      origin,
      nodeLimit: limit,
      consent: false,
      beforeGenerate: null,
      generationTimer: null,
      _staticGenerating: false,
      promptUndos: {},
    };
  }

  function makeEmptyDraft(direction, phase = "empty") {
    return {
      direction,
      nodes: [],
      phase,
      origin: "none",
      nodeLimit: "standard",
      consent: false,
      beforeGenerate: null,
      generationTimer: null,
      _staticGenerating: false,
      promptUndos: {},
    };
  }

  const state = {
    direction: initialDirection,
    theme: initialTheme,
    readonly: false,
    noCli: false,
    staticGenerating: false,
    nodeSeq: 0,
    zoom: 100,
    toastTimer: null,
    drafts: {},
    addMenu: { open: false, anchorId: null },
    drawer: { open: false, nodeId: null, draft: null, errors: {}, promptReview: null, promptUndo: null, typeChanged: false },
  };

  state.drafts[initialDirection] = makeDraft(initialDirection);
  const otherDirection = initialDirection === "reverse" ? "forward" : "reverse";
  state.drafts[otherDirection] = makeDraft(otherDirection);

  const initialDraft = state.drafts[initialDirection];
  if (fixture === "empty") {
    state.drafts[initialDirection] = makeEmptyDraft(initialDirection, "empty");
  } else if (fixture === "generating") {
    state.drafts[initialDirection] = makeEmptyDraft(initialDirection, "generating");
    state.staticGenerating = true;
    state.drafts[initialDirection]._staticGenerating = true;
  } else if (fixture === "failed") {
    state.drafts[initialDirection] = makeEmptyDraft(initialDirection, "failed");
  } else if (fixture === "no-cli" || fixture === "nocli") {
    state.noCli = true;
    state.drafts[initialDirection] = makeEmptyDraft(initialDirection, "blocked");
  } else if (fixture === "readonly") {
    state.readonly = true;
  } else if (fixture === "modified") {
    initialDraft.phase = "modified";
  } else if (fixture === "confirmed") {
    initialDraft.phase = "confirmed";
  } else if (fixture === "running") {
    initialDraft.phase = "running";
    initialDraft.consent = true;
  }

  const els = {
    pageTitle: $("#pageTitle"),
    pageSub: $("#pageSub"),
    directionButtons: $$("[data-direction]"),
    railItems: $$(".rail-item[data-direction]"),
    planStrip: $("#planStrip"),
    planStatus: $("#planStatus"),
    planTitle: $("#planTitle"),
    planMeta: $("#planMeta"),
    planHash: $("#planHash"),
    flowSummary: $("#flowSummary"),
    zoomLabel: $("#zoomLabel"),
    executorSummary: $("#executorSummary"),
    generateBtn: $("#generateBtn"),
    saveBtn: $("#saveBtn"),
    confirmBtn: $("#confirmBtn"),
    flowLane: $("#flowLane"),
    emptyState: $("#emptyState"),
    flowScroll: $("#flowScroll"),
    consentWrap: $("#consentWrap"),
    consent: $("#consent"),
    sendConfirm: $("#sendConfirm"),
    sendSummary: $("#sendSummary"),
    sendTargets: $("#sendTargets"),
    startBtn: $("#startBtn"),
    footStatus: $("#footStatus"),
    scopeLabel: $("#scopeLabel"),
    scopeCount: $("#scopeCount"),
    budgetText: $("#budgetText"),
    themeBtn: $("#themeBtn"),
    generateModal: $("#generateModal"),
    generateForm: $("#generateModal form"),
    plannerModel: $("#plannerModel"),
    nodeLimit: $("#nodeLimit"),
    addMenu: $("#addMenu"),
    addMenuScrim: $("#addMenuScrim"),
    configDrawer: $("#configDrawer"),
    drawerScrim: $("#drawerScrim"),
    drawerContent: $("#drawerContent"),
    toast: $("#toast"),
  };

  const currentDraft = () => state.drafts[state.direction];
  const currentNodes = () => currentDraft().nodes;
  const nodeById = id => currentNodes().find(node => node.id === id) || null;
  const isLocked = draft => state.readonly || draft.phase === "running";
  const defaultCli = draft => {
    const counts = executorCounts(draft);
    return [...counts.keys()].find(name => CLI_OPTIONS.includes(name)) || "Codex";
  };

  function showToast(message) {
    clearTimeout(state.toastTimer);
    els.toast.textContent = message;
    els.toast.hidden = false;
    state.toastTimer = setTimeout(() => {
      els.toast.hidden = true;
    }, 2600);
  }

  function applyTheme() {
    document.documentElement.dataset.theme = state.theme;
    els.themeBtn.textContent = state.theme === "dark" ? "☀" : "◐";
    els.themeBtn.setAttribute("aria-label", state.theme === "dark" ? "切换浅色主题" : "切换深色主题");
    els.themeBtn.title = state.theme === "dark" ? "切换浅色主题" : "切换深色主题";
  }

  function phaseInfo(draft) {
    if (state.readonly) return { label: "只读 · 无编辑权限", tone: "invalid" };
    if (state.noCli) return { ...PHASE_META.blocked };
    if (draft.phase === "draft" || draft.phase === "modified") {
      const base = PHASE_META[draft.phase];
      const prefix = draft.origin === "manual" ? "手动草稿" : "AI 草稿";
      return { ...base, label: draft.phase === "modified" ? base.label : `${prefix} · ${base.label}` };
    }
    return PHASE_META[draft.phase] || PHASE_META.empty;
  }

  function planMetaText(draft) {
    if (state.readonly) return "你只有查看权限；不能修改、确认或启动。";
    if (state.noCli) return "没有已安装、已启用且验证通过的 CLI；请先在设置中处理。";
    if (draft.phase === "generating") return "规划模型只读取项目元数据与源码清单，不读取正文、不执行。";
    if (draft.phase === "failed") return "生成失败，没有创建运行，也没有发送源码；可重试或手动新建。";
    if (draft.phase === "modified") return "草稿已改变，原确认失效；请复核后重新确认。";
    if (draft.phase === "confirmed") return "计划已冻结；还需单独确认源码发送，才会启用开始按钮。";
    if (draft.phase === "running") return "演示停在创建运行；未启动 CLI、未读取源码正文、未发送模型请求。";
    if (draft.phase === "empty") return "尚未生成节点；AI 生成、保存、确认都不会启动任务。";
    return draft.direction === "reverse"
      ? "只读取源码清单，未读取正文；尚未创建运行。"
      : "只读取冻结需求和验收；尚未创建运行。";
  }

  function planTitleText(draft) {
    if (!draft.nodes.length) return draft.phase === "failed" ? "没有生成计划" : "尚未创建编排";
    const prefix = draft.origin === "manual" ? "手动草稿" : "AI 生成";
    return `${prefix} ${draft.nodes.length} 个节点`;
  }

  function planHashValue(draft) {
    const payload = JSON.stringify(draft.nodes.map(node => ({
      id: node.id,
      kind: node.kind,
      title: node.title,
      desc: node.desc,
      depends: [...(node.depends || [])].sort(),
      cli: node.cli,
      model: node.model,
      permission: node.permission,
      prompt: node.prompt,
      reviewMode: node.reviewMode,
      reviewerCli: node.reviewerCli,
      reviewerModel: node.reviewerModel,
      reviewRules: node.reviewRules,
      maxRounds: node.maxRounds,
      passCriteria: node.passCriteria,
      failureAction: node.failureAction,
      branchStrategy: node.branchStrategy,
      branches: node.branches,
      mergeMode: node.mergeMode,
      mergeStrategy: node.mergeStrategy,
      conflictPolicy: node.conflictPolicy,
      waitAll: node.waitAll,
      outputFormat: node.outputFormat,
      approver: node.approver,
      approvalScope: node.approvalScope,
      passRule: node.passRule,
      timeoutAction: node.timeoutAction,
      systemAction: node.systemAction,
      systemInput: node.systemInput,
      systemOutput: node.systemOutput,
      failurePolicy: node.failurePolicy,
    })));
    let hash = 2166136261;
    for (const char of payload) {
      hash ^= char.charCodeAt(0);
      hash = Math.imul(hash, 16777619);
    }
    const result = (hash >>> 0).toString(16).padStart(8, "0");
    return `${result.slice(0, 4)}…${result.slice(4)}`;
  }

  function executorCounts(draft) {
    const counts = new Map();
    for (const node of draft.nodes) {
      if (node.kind === "execution" && node.cli && node.cli !== "—") {
        counts.set(node.cli, (counts.get(node.cli) || 0) + 1);
      } else if (node.kind === "review" && node.reviewerCli && node.reviewerCli !== "—") {
        counts.set(node.reviewerCli, (counts.get(node.reviewerCli) || 0) + 1);
      } else if (node.kind === "merge" && node.mergeMode !== "本地规则汇总" && node.cli && node.cli !== "—") {
        counts.set(node.cli, (counts.get(node.cli) || 0) + 1);
      }
    }
    const humanCount = draft.nodes.filter(node => node.kind === "human").length;
    if (humanCount) counts.set("人工门", humanCount);
    return counts;
  }

  function executorText(draft) {
    const counts = executorCounts(draft);
    if (!counts.size) return "执行器：尚未选择";
    return `执行器：${[...counts.entries()].map(([name, count]) => `${name} × ${count}`).join(" · ")}`;
  }

  function renderDirection() {
    const reverse = state.direction === "reverse";
    els.pageTitle.textContent = reverse ? "源码逆向" : "正向开发";
    els.pageSub.textContent = reverse
      ? "AI 生成可编辑草稿；你确认后，才按节点所选 CLI 执行。"
      : "从冻结需求生成可编辑草稿；你确认后，才按节点所选 CLI 执行。";
    for (const button of els.directionButtons) {
      if (button.classList.contains("rail-item")) {
        button.classList.toggle("is-active", button.dataset.direction === state.direction);
      } else {
        button.setAttribute("aria-pressed", String(button.dataset.direction === state.direction));
      }
    }
    els.scopeLabel.textContent = reverse ? "只读源码范围" : "冻结需求范围";
    els.scopeCount.textContent = reverse ? "1,284 个文件" : "3 个故事 · 96 条 AC";
    els.budgetText.textContent = reverse ? "4 个分析分片 · 最长 20 分钟" : "3 个执行节点 · 最长 20 分钟";
  }

  function renderPlan() {
    const draft = currentDraft();
    const info = phaseInfo(draft);
    const locked = isLocked(draft);
    const confirmedLike = draft.phase === "confirmed" || draft.phase === "running";
    const invalidLike = ["modified", "failed", "blocked"].includes(draft.phase) || state.readonly;
    els.planStrip.classList.toggle("is-confirmed", !state.readonly && confirmedLike);
    els.planStrip.classList.toggle("is-invalid", invalidLike);
    els.planStatus.textContent = info.label;
    els.planTitle.textContent = planTitleText(draft);
    els.planMeta.textContent = planMetaText(draft);
    els.planHash.textContent = `plan: ${planHashValue(draft)}`;
    els.executorSummary.textContent = executorText(draft);

    const generating = draft.phase === "generating";
    els.generateBtn.textContent = generating ? "生成中…" : "AI 生成编排";
    els.generateBtn.disabled = locked || state.noCli || generating;
    els.saveBtn.disabled = !draft.nodes.length || locked || generating || ["confirmed", "failed", "blocked"].includes(draft.phase);
    els.confirmBtn.disabled = locked || state.noCli || generating || !["draft", "modified"].includes(draft.phase);
    els.confirmBtn.textContent = draft.phase === "modified"
      ? "重新确认"
      : confirmedLike
        ? "已确认"
        : "确认计划";

    const executionCount = draft.nodes.filter(node => node.kind === "execution").length;
    const reviewCount = draft.nodes.filter(node => node.kind === "review").length;
    const branchCount = draft.nodes.filter(node => node.kind === "branch").length;
    const parallelCount = draft.nodes.filter(node => node.parallelGroup).length;
    const humanCount = draft.nodes.filter(node => node.kind === "human").length;
    els.flowSummary.textContent = draft.nodes.length
      ? `${draft.nodes.length} 个节点 · ${executionCount} 个执行 · ${reviewCount} 个评审${branchCount ? ` · ${parallelCount} 路并行` : ""}${humanCount ? " · 人工门收尾" : ""}`
      : "还没有节点；AI 可以生成草稿，也可以手动新建";

    const consentVisible = confirmedLike && !state.readonly;
    els.consentWrap.hidden = !consentVisible;
    els.sendConfirm.hidden = !consentVisible;
    els.consent.disabled = locked || draft.phase === "running";
    if (!consentVisible) draft.consent = false;
    els.consent.checked = Boolean(consentVisible && draft.consent);

    const canStart = draft.phase === "confirmed" && draft.consent && !locked && !state.noCli;
    els.startBtn.disabled = !canStart;
    els.startBtn.textContent = state.readonly
      ? "无权限启动"
      : draft.phase === "running"
        ? "运行已创建"
        : draft.direction === "reverse"
          ? "开始逆向"
          : "开始正向";

    if (consentVisible) {
      const targets = [...new Set(draft.nodes.flatMap(node => {
        if (node.kind === "review" && node.reviewerCli) return [`${node.reviewerCli} / ${shortModel(node.reviewerModel)}`];
        if (node.kind === "execution" || (node.kind === "merge" && node.mergeMode === "模型汇总")) {
          return [`${node.cli} / ${shortModel(node.model)} / ${effortLabel(node.effort)}`];
        }
        return [];
      }))];
      els.sendTargets.innerHTML = targets.length
        ? targets.map(name => `<span class="send-target">${esc(name)}</span>`).join("")
        : '<span class="send-target">无执行 CLI</span>';
      els.sendSummary.textContent = draft.direction === "reverse"
        ? "确认本次允许的源码范围与执行目标；节点上下文由 CLI 管理。"
        : "只发送冻结 Story、验收标准与依赖；不读取范围外源码，不扩展任务权限。";
    }

    const foot = state.readonly
      ? "只读"
      : draft.phase === "running"
        ? "运行已创建（演示）"
        : draft.phase === "confirmed"
          ? "待发送确认"
          : draft.phase === "modified"
            ? "修改未确认"
            : draft.phase === "generating"
              ? "生成中"
              : draft.phase === "failed"
                ? "生成失败"
                : draft.phase === "blocked"
                  ? "无可用 CLI"
                  : draft.nodes.length
                    ? "未执行"
                    : "未生成";
    els.footStatus.textContent = foot;
  }

  function nodeCanDelete(node) {
    if (!node || isLocked(currentDraft())) return false;
    if (node.kind === "merge") return false;
    if (node.parallelGroup) return false;
    if (node.kind === "branch") return true;
    return currentNodes().length > 1;
  }

  function nodeTags(node) {
    const tags = [`<span class="tag kind">${esc(KIND[node.kind]?.label || "节点")}</span>`];
    if (node.kind === "execution") {
      tags.push(`<span class="tag cli">${esc(node.cli || "未选 CLI")}</span>`);
      tags.push(`<span class="tag model" title="${esc(node.model)}">${esc(shortModel(node.model))}</span>`);
      tags.push(`<span class="tag permission">${esc(node.permission || "只读")}</span>`);
      if (node.parallelGroup) tags.push(`<span class="tag">分片 ${esc(node.branch || "")}</span>`);
    } else if (node.kind === "review") {
      tags.push(`<span class="tag cli">${esc(node.reviewMode || "独立复核")}</span>`);
      if (node.reviewMode !== "规则校验") tags.push(`<span class="tag model">${esc(node.reviewerCli || "—")}</span>`);
      tags.push(`<span class="tag">${esc(node.maxRounds || "1 轮")}</span>`);
    } else if (node.kind === "branch") {
      tags.push(`<span class="tag">${(node.branches || []).length} 条分支</span>`);
      tags.push(`<span class="tag">${esc(node.branchStrategy || "按条件分流")}</span>`);
    } else if (node.kind === "merge") {
      tags.push(`<span class="tag">${(node.depends || []).length} 路输入</span>`);
      tags.push(`<span class="tag">${esc(node.mergeMode || "本地规则汇总")}</span>`);
      tags.push(`<span class="tag">${esc(node.mergeStrategy || "按证据去重")}</span>`);
    } else if (node.kind === "human") {
      tags.push(`<span class="tag human">必须人工确认</span>`);
      tags.push(`<span class="tag">${esc(node.approver || "任务发起人")}</span>`);
    } else {
      tags.push(`<span class="tag">本地规则</span>`);
      tags.push(`<span class="tag">不调用模型</span>`);
    }
    tags.push(`<span class="tag">${(node.depends || []).length} 个前置</span>`);
    return tags.join("");
  }

  function nodeSummary(node) {
    if (node.kind === "execution") return `${node.cli || "未选 CLI"} · ${shortModel(node.model)}`;
    if (node.kind === "review") return `${node.reviewMode || "独立复核"} · ${node.reviewerCli || "规则校验"}`;
    if (node.kind === "branch") return `${(node.branches || []).map(branch => branch.label).join(" / ") || "待配置分支"}`;
    if (node.kind === "merge") return `${node.mergeMode || "本地规则汇总"} · ${node.mergeStrategy || "按证据去重"}`;
    if (node.kind === "human") return `${node.approver || "任务发起人"} · 确认后才接纳`;
    return `${node.systemAction || "本地动作"} · ${node.systemOutput || "输出待补充"}`;
  }

  function nodeWrapHTML(node, compact = false, locked = false) {
    const info = KIND[node.kind] || KIND.execution;
    const selected = state.drawer.open && state.drawer.nodeId === node.id;
    const canDelete = nodeCanDelete(node);
    const canNormalize = node.kind === "execution" && !locked;
    const quickNormalize = canNormalize
      ? `<button class="node-tool wand" type="button" data-normalize-node="${esc(node.id)}" title="规范提示词" aria-label="规范「${esc(node.title)}」的提示词">${ICON.wand}</button>`
      : "";
    const deleteButton = canDelete
      ? `<button class="node-tool danger" type="button" data-delete-node="${esc(node.id)}" title="删除节点" aria-label="删除「${esc(node.title)}」">${ICON.trash}</button>`
      : "";
    return `
      <div class="node-wrap${compact ? " is-compact" : ""}">
        <article class="node-card kind-${esc(node.kind)}${selected ? " is-selected" : ""}" data-node-id="${esc(node.id)}" data-kind="${esc(node.kind)}" role="button" tabindex="0" aria-label="${esc(info.label)}：${esc(node.title)}">
          <span class="node-accent" aria-hidden="true"></span>
          <header class="node-head">
            <span class="node-type-icon" aria-hidden="true">${info.icon}</span>
            <span class="node-head-copy"><small>${esc(info.kicker)}</small><strong>${esc(node.title)}</strong></span>
            <span class="node-head-actions">${quickNormalize}${deleteButton}</span>
          </header>
          <p class="node-desc">${esc(node.desc)}</p>
          <div class="node-tags">${nodeTags(node)}</div>
          <footer class="node-foot">
            <span class="node-foot-text">${esc(nodeSummary(node))}</span>
            <span class="node-open">配置 ${ICON.chevron}</span>
          </footer>
        </article>
      </div>`;
  }

  function connectorHTML(anchorId, locked = false) {
    return `
      <div class="flow-link${anchorId && !locked ? "" : " is-plain"}">
        <span class="flow-line" aria-hidden="true"></span>
        ${anchorId && !locked ? `<button class="flow-insert" type="button" data-insert-after="${esc(anchorId)}" aria-label="在此节点后添加节点" title="添加节点">${ICON.plus}</button>` : ""}
        <span class="flow-arrow" aria-hidden="true"></span>
      </div>`;
  }

  function branchBlockHTML(group, locked) {
    const count = group.length;
    return `
      <div class="branch-frame" style="--branch-count:${count}" aria-label="并行分支">
        <span class="branch-stem top" aria-hidden="true"></span>
        <span class="branch-label"><b>并行分支</b>${count} 路<small>全部完成后汇聚</small></span>
        <div class="branch-grid">
          ${group.map(({ node }) => `
            <div class="branch-col">
              <div class="branch-col-head"><span>${esc(node.branch || "")}</span><b>${esc(node.branchLabel || node.title)}</b></div>
              ${nodeWrapHTML(node, true, locked)}
            </div>`).join("")}
        </div>
        <span class="branch-stem bottom" aria-hidden="true"></span>
      </div>`;
  }

  function endLabel(draft) {
    if (draft.phase === "running") return "运行已创建（演示）";
    if (draft.phase === "confirmed") return "待确认源码发送";
    if (draft.phase === "modified") return "有修改，重新确认后继续";
    return "草稿结束 · 等待确认";
  }

  function renderFlow() {
    const draft = currentDraft();
    const hasNodes = draft.nodes.length > 0;
    els.flowLane.hidden = !hasNodes;
    els.emptyState.hidden = hasNodes;
    if (!hasNodes) {
      renderEmpty();
      return;
    }

    const locked = isLocked(draft);
    const items = [];
    let index = 0;
    while (index < draft.nodes.length) {
      const node = draft.nodes[index];
      if (node.parallelGroup) {
        const group = [];
        const groupName = node.parallelGroup;
        while (index < draft.nodes.length && draft.nodes[index].parallelGroup === groupName) {
          group.push({ node: draft.nodes[index], index });
          index += 1;
        }
        items.push({ type: "branch", group });
        continue;
      }
      items.push({ type: "node", node, index });
      index += 1;
    }

    const parts = [
      `<div class="flow-start"><span class="flow-start-dot">✓</span><span class="flow-start-copy"><b>开始</b><small>${draft.direction === "reverse" ? "只读源码清单" : "冻结需求快照"}</small></span></div>`,
    ];
    items.forEach((item, itemIndex) => {
      if (item.type === "branch") {
        parts.push(branchBlockHTML(item.group, locked));
      } else {
        parts.push(nodeWrapHTML(item.node, false, locked));
      }
      if (itemIndex < items.length - 1) {
        const next = items[itemIndex + 1];
        const currentIsBranchNode = item.type === "node" && item.node.kind === "branch";
        const nextIsBranchGroup = next.type === "branch";
        const plain = item.type === "branch" || (currentIsBranchNode && nextIsBranchGroup);
        const anchor = plain ? null : item.node.id;
        parts.push(connectorHTML(anchor, locked));
      }
    });
    const lastNode = [...items].reverse().find(item => item.type === "node")?.node || null;
    parts.push(connectorHTML(lastNode?.id || null, locked));
    parts.push(`
      <div class="flow-end">
        <span class="flow-end-dot" aria-hidden="true"></span>
        <b>结束</b>
        <small>${esc(endLabel(draft))}</small>
      </div>`);
    els.flowLane.innerHTML = parts.join("");
  }

  function generationEmptyHTML() {
    return `
      <div class="empty-mark loading-mark" aria-hidden="true"><span class="spinner-ring"></span></div>
      <h2>AI 正在评估 CLI、模型与节点结构</h2>
      <p>只分析项目元数据和源码清单；不会读取源码正文、不会创建运行。</p>
      <div class="generation-steps" aria-label="生成进度">
        <div class="generation-step done"><i></i>读取项目能力与已登记 CLI</div>
        <div class="generation-step on"><i></i>评估业务域、评审点与分支</div>
        <div class="generation-step"><i></i>选择执行模型与权限</div>
        <div class="generation-step"><i></i>生成可编辑草稿，等待你确认</div>
      </div>
      <div class="empty-note">生成结束后仍是草稿：保存和确认都不会启动任务。</div>`;
  }

  function renderEmpty() {
    const draft = currentDraft();
    let className = "empty-state";
    let mark = "AI";
    let content = "";

    if (draft.phase === "generating") {
      els.emptyState.className = "empty-state";
      els.emptyState.innerHTML = generationEmptyHTML();
      return;
    }

    if (draft.phase === "failed") {
      className += " is-error";
      mark = "!";
      content = `
        <h2>生成编排失败，没有创建运行</h2>
        <p>规划模型没有返回可用的节点契约。源码未发送，CLI 未启动；可以重试，或手动搭一个最小草稿。</p>
        <div class="empty-actions">
          <button class="btn primary" type="button" data-action="retry-generate">重试生成</button>
          <button class="btn" type="button" data-action="manual-draft">手动新建</button>
        </div>
        <div class="empty-note">失败不会自动改用其它 CLI，也不会静默降级。</div>`;
    } else if (draft.phase === "blocked" || state.noCli) {
      className += " is-error";
      mark = "!";
      content = `
        <h2>没有可用 CLI</h2>
        <p>需要至少一个已安装、已启用且验证通过的 CLI。这里不会自动回退到未验证执行器。</p>
        <div class="empty-actions">
          <button class="btn primary" type="button" data-action="open-cli-settings">查看 CLI 设置</button>
          <button class="btn" type="button" data-action="manual-draft">先手动新建</button>
        </div>
        <div class="empty-note">手动草稿在 CLI 恢复前不能确认执行。</div>`;
    } else if (state.readonly) {
      className += " is-readonly";
      mark = "只读";
      content = `
        <h2>暂无可编辑编排草稿</h2>
        <p>当前账号只有查看权限。已有计划可查看，但不能生成、修改、确认或启动。</p>
        <div class="empty-note">需要编辑权限时，请联系项目管理员。</div>`;
    } else {
      content = `
        <h2>让 AI 先给一份编排草稿</h2>
        <p>它只读取项目元数据和源码清单，评估可用 CLI、模型和业务域后拆节点。你可以修改任何一项，确认后才执行。</p>
        <div class="empty-actions">
          <button class="btn primary" type="button" data-action="generate">AI 生成编排</button>
          <button class="btn" type="button" data-action="manual-draft">手动新建</button>
        </div>
        <div class="empty-note">不会读取源码正文 · 不会发送模型请求 · 不会启动任务</div>`;
    }

    els.emptyState.className = className;
    els.emptyState.innerHTML = `
      <div class="empty-mark" aria-hidden="true">${esc(mark)}</div>
      ${content}`;
  }

  function addMenuOptions(anchor) {
    const options = ["execution", "review", "system", "human"];
    const nodes = currentNodes();
    const index = nodes.findIndex(node => node.id === anchor.id);
    const following = index >= 0 ? nodes[index + 1] : null;
    const structuralBlocked = Boolean(
      anchor.parallelGroup ||
      ["branch", "merge"].includes(anchor.kind) ||
      (following && (following.parallelGroup || ["branch", "merge"].includes(following.kind)))
    );
    if (!structuralBlocked) {
      options.splice(2, 0, "branch", "merge");
    }
    return options;
  }

  function positionAddMenu() {
    if (!state.addMenu.open) return;
    if (innerWidth <= 720) {
      els.addMenu.style.left = "";
      els.addMenu.style.top = "";
      return;
    }
    const anchor = [...document.querySelectorAll("[data-insert-after]")]
      .find(element => element.dataset.insertAfter === state.addMenu.anchorId);
    if (!anchor) return;
    const rect = anchor.getBoundingClientRect();
    const menuRect = els.addMenu.getBoundingClientRect();
    const width = menuRect.width || 382;
    const height = menuRect.height || 300;
    let left = rect.right + 14;
    if (left + width > innerWidth - 14) left = rect.left - width - 14;
    left = Math.max(14, Math.min(left, innerWidth - width - 14));
    let top = rect.top - 18;
    top = Math.max(68, Math.min(top, innerHeight - height - 14));
    els.addMenu.style.left = `${left}px`;
    els.addMenu.style.top = `${top}px`;
  }

  function renderAddMenu() {
    if (!state.addMenu.open) {
      els.addMenu.hidden = true;
      els.addMenuScrim.hidden = true;
      els.addMenu.innerHTML = "";
      return;
    }
    const anchor = nodeById(state.addMenu.anchorId);
    if (!anchor) {
      state.addMenu.open = false;
      renderAddMenu();
      return;
    }
    const options = addMenuOptions(anchor);
    els.addMenu.innerHTML = `
      <div class="add-menu-head">
        <div>
          <b>添加节点</b>
          <p>在「${esc(anchor.title)}」之后插入</p>
        </div>
        <button class="add-menu-close" type="button" data-add-menu-close aria-label="关闭节点类型选择">×</button>
      </div>
      <div class="add-menu-grid">
        ${options.map(kind => {
          const info = KIND[kind];
          return `<button class="type-option kind-${esc(kind)}" type="button" data-add-kind="${esc(kind)}">
            <span class="type-option-icon" aria-hidden="true">${info.icon}</span>
            <span class="type-option-copy"><b>${esc(info.label)}</b><small>${esc(info.picker)}</small></span>
          </button>`;
        }).join("")}
      </div>
      <div class="add-menu-foot">选中后立即插入一个空节点并打开配置抽屉；不会执行，也不会自动确认。分支会同时生成并行列和汇聚节点。</div>`;
    els.addMenu.hidden = false;
    els.addMenuScrim.hidden = false;
    positionAddMenu();
  }

  function closeAddMenu() {
    state.addMenu.open = false;
    state.addMenu.anchorId = null;
    renderAddMenu();
  }

  function openAddMenu(anchorId) {
    const draft = currentDraft();
    if (isLocked(draft) || !nodeById(anchorId)) return;
    state.addMenu.open = true;
    state.addMenu.anchorId = anchorId;
    renderAddMenu();
  }

  function optionHTML(values, selected) {
    return values.map(value => `<option value="${esc(value)}" ${value === selected ? "selected" : ""}>${esc(value)}</option>`).join("");
  }

  function drawerKinds(draft) {
    const structural = ["branch", "merge"].includes(draft.kind);
    return KIND_ORDER.map(kind => {
      const info = KIND[kind];
      const disabled = structural ? kind !== draft.kind : !LEAF_KINDS.includes(kind);
      const current = kind === draft.kind;
      const title = disabled && !current ? "分支与汇聚需要从画布连线的「＋」插入，避免破坏结构" : "";
      return `<button class="kind-chip kind-${esc(kind)}${current ? " is-current" : ""}" type="button" data-drawer-kind="${esc(kind)}" ${disabled ? "disabled" : ""} title="${esc(title)}">${info.icon}${esc(info.label)}</button>`;
    }).join("");
  }

  function drawerTypeSection(draft, locked) {
    const structural = ["branch", "merge"].includes(draft.kind);
    return `
      <section class="drawer-section">
        <div class="section-head"><h3>节点类型</h3><span>${structural ? "结构类型由画布维护" : "切换后保留名称与前置"}</span></div>
        <div class="kind-picker">${drawerKinds(draft)}</div>
        <p class="field-help">${structural
          ? "分支与汇聚由结构自动生成；删除整条分支或重新插入即可调整。"
          : "执行、评审、系统步骤和人工门共用同一套配置抽屉，只替换类型专属字段。分支与汇聚需从连线「＋」插入。"}</p>
      </section>`;
  }

  function drawerBasicSection(draft, errors, locked, disabled) {
    return `
      <section class="drawer-section">
        <div class="section-head"><h3>基本信息</h3><span>${esc(KIND[draft.kind]?.kicker || "")}</span></div>
        <div class="field">
          <label for="drawerName">节点名称</label>
          <input id="drawerName" data-drawer-field="title" value="${esc(draft.title)}" ${disabled} class="${errors.title ? "is-invalid" : ""}" aria-invalid="${Boolean(errors.title)}">
          ${errors.title ? `<span class="error-text">${esc(errors.title)}</span>` : ""}
        </div>
        <div class="field">
          <label for="drawerDesc">节点说明</label>
          <textarea id="drawerDesc" data-drawer-field="desc" ${disabled}>${esc(draft.desc)}</textarea>
          <small>只用于画布摘要和审核；不会替代提示词或执行配置。</small>
        </div>
      </section>`;
  }

  function drawerDependencySection(draft, locked, disabled) {
    const nodes = currentNodes();
    if (["branch", "merge"].includes(draft.kind)) {
      const chips = (draft.depends || []).map(id => nodes.find(node => node.id === id)).filter(Boolean)
        .map(node => `<span class="chip">${esc(node.title)}</span>`).join("");
      return `
        <section class="drawer-section">
          <div class="section-head"><h3>${draft.kind === "merge" ? "上游输入" : "分支入口"}</h3><span>由结构自动维护</span></div>
          <div class="chip-list">${chips || '<span class="chip">尚未连接</span>'}</div>
          <p class="field-help">${draft.kind === "merge" ? "汇聚节点会等待全部上游完成后再继续。" : "分支节点从前置节点接收输入，再分发到各分支列。"}</p>
        </section>`;
    }
    const options = nodes.filter(node => node.id !== draft.id);
    return `
      <section class="drawer-section">
        <div class="section-head"><h3>前置节点</h3><span>可多选</span></div>
        <div class="field">
          <select id="drawerDepends" data-drawer-field="depends" multiple ${disabled}>
            ${options.map(node => `<option value="${esc(node.id)}" ${(draft.depends || []).includes(node.id) ? "selected" : ""}>${esc(node.title)}</option>`).join("") || '<option value="" disabled>没有可选前置节点</option>'}
          </select>
          <small>修改依赖会改变执行顺序；保存后计划确认失效。</small>
        </div>
      </section>`;
  }

  function drawerEffortField(draft, disabled, errors) {
    const selected = draft.effort || "";
    const options = ["", ...effortOptionsFor(draft.cli, draft.model || "")];
    const stale = !options.includes(selected);
    return `<div class="field">
      <label for="drawerEffort">思考等级</label>
      <select id="drawerEffort" data-drawer-field="effort" ${disabled} aria-invalid="${stale}">
        ${stale ? `<option value="${esc(selected)}" disabled selected>${esc(selected)}（已失效）</option>` : ""}
        ${options.map(option => `<option value="${esc(option)}" ${selected === option ? "selected" : ""}>${esc(effortLabel(option))}</option>`).join("")}
      </select>
      ${errors.effort || stale ? '<span class="error-text">当前模型不支持此档位，请重新选择。</span>' : options.length === 1 ? '<small>所选模型没有可配置档位。</small>' : ""}
    </div>`;
  }

  function drawerExecutionSection(draft, errors, disabled) {
    const models = modelOptionsFor(draft.cli);
    if (!models.includes(draft.model)) models.push(draft.model || "未选择");
    return `
      <section class="drawer-section">
        <div class="section-head"><h3>执行配置</h3><span class="section-badge">交给 CLI</span></div>
        <div class="form-grid">
          <div class="field">
            <label for="drawerCli">CLI</label>
            <select id="drawerCli" data-drawer-field="cli" ${disabled} class="${errors.cli ? "is-invalid" : ""}">
              ${optionHTML(CLI_OPTIONS, draft.cli)}
            </select>
            ${errors.cli ? `<span class="error-text">${esc(errors.cli)}</span>` : ""}
          </div>
          <div class="field">
            <label for="drawerModel">模型</label>
            <select id="drawerModel" data-drawer-field="model" ${disabled} class="${errors.model ? "is-invalid" : ""}">
              ${optionHTML(models, draft.model)}
            </select>
            ${errors.model ? `<span class="error-text">${esc(errors.model)}</span>` : ""}
          </div>
        </div>
        ${drawerEffortField(draft, disabled, errors)}
        <p class="field-help">上下文由所选 CLI 管理。上游产物按引用交接，CLI 按需读取。</p>
      </section>`;
  }

  function drawerExecutionControls(draft, disabled) {
    return `
      <details class="drawer-section execution-advanced">
        <summary>流程设置（高级）</summary>
        <div class="form-grid">
          <div class="field">
            <label for="drawerPermission">权限</label>
            <select id="drawerPermission" data-drawer-field="permission" ${disabled}>
              ${optionHTML(PERMISSIONS, draft.permission)}
            </select>
          </div>
          <div class="field">
            <label for="drawerTimeout">超时</label>
            <select id="drawerTimeout" data-drawer-field="timeout" ${disabled}>
              ${optionHTML(TIMEOUTS, draft.timeout || "20 分钟")}
            </select>
          </div>
        </div>
        <div class="form-grid">
          <div class="field">
            <label for="drawerInputScope">固定输入</label>
            <input id="drawerInputScope" data-drawer-field="inputScope" value="${esc(draft.inputScope || "")}" ${disabled}>
          </div>
          <div class="field">
            <label for="drawerRetry">失败重试</label>
            <select id="drawerRetry" data-drawer-field="retry" ${disabled}>
              ${optionHTML(RETRIES, draft.retry || "1 次")}
            </select>
          </div>
        </div>
        <div class="field">
          <label for="drawerRationale">AI 选择理由</label>
          <textarea id="drawerRationale" data-drawer-field="rationale" ${disabled}>${esc(draft.rationale || "")}</textarea>
          <small>只用于审阅，不参与模型上下文管理。</small>
        </div>
      </details>`;
  }

  function drawerPromptSection(draft, errors, locked, disabled) {
    const review = state.drawer.promptReview;
    const undo = state.drawer.promptUndo;
    const buttonLabel = draft.prompt.trim() ? "规范提示词" : "生成提示词";
    return `
      <section class="drawer-section">
        <div class="section-head">
          <h3>提示词</h3>
          <button class="text-action" type="button" data-drawer-action="normalize" ${disabled || review ? "disabled" : ""}>${ICON.wand}${esc(buttonLabel)}</button>
        </div>
        <div class="field">
          <textarea id="drawerPrompt" class="prompt-area ${errors.prompt ? "is-invalid" : ""}" data-drawer-field="prompt" ${disabled || review ? "disabled" : ""}>${esc(draft.prompt)}</textarea>
          ${errors.prompt ? `<span class="error-text">${esc(errors.prompt)}</span>` : `<small>规范只生成候选，不直接覆盖原稿；采用前请核对否定、范围、顺序与技术字面量。本演示为本地确定性整理，不调用模型。</small>`}
        </div>
        ${review ? promptReviewHTML(review) : ""}
        ${undo && !review ? `
          <div class="inline-note">
            <b>已采用整理候选</b>
            保存节点后写入草稿；撤销会恢复采用前的原稿。
            <button type="button" data-drawer-action="undo-prompt" ${disabled ? "disabled" : ""}>撤销本次规范</button>
          </div>` : ""}
      </section>`;
  }

  function promptReviewHTML(review) {
    return `
      <div class="prompt-review" aria-label="提示词原稿与候选">
        <div class="prompt-review-head"><b>提示词候选</b><span>候选 v${review.round} · 未采用</span></div>
        <div class="prompt-panes">
          <div class="prompt-pane"><span>原稿</span><div class="prompt-text">${esc(review.original || "（空）")}</div></div>
          <div class="prompt-pane candidate"><span>候选 · 保留路径、数字、否定与范围</span><div class="prompt-text">${esc(review.candidate)}</div></div>
        </div>
        <div class="prompt-actions">
          <button class="btn primary small" type="button" data-drawer-action="adopt-prompt">采用候选</button>
          <button class="btn small" type="button" data-drawer-action="keep-prompt">保留原稿</button>
          <button class="btn ghost small" type="button" data-drawer-action="regenerate-prompt">再整理一次</button>
        </div>
      </div>`;
  }

  function drawerReviewSection(draft, errors, disabled) {
    const reviewers = draft.reviewerCli || "Claude";
    const models = modelOptionsFor(reviewers);
    if (!models.includes(draft.reviewerModel)) models.push(draft.reviewerModel || "未选择");
    return `
      <section class="drawer-section">
        <div class="section-head"><h3>评审配置</h3><span class="section-badge">独立复核</span></div>
        <div class="form-grid">
          <div class="field">
            <label for="drawerReviewMode">评审方式</label>
            <select id="drawerReviewMode" data-drawer-field="reviewMode" ${disabled}>
              ${optionHTML(["独立 CLI 复核", "第二模型复核", "规则校验"], draft.reviewMode)}
            </select>
          </div>
          <div class="field">
            <label for="drawerRounds">最大轮次</label>
            <select id="drawerRounds" data-drawer-field="maxRounds" ${disabled}>
              ${optionHTML(["1 轮", "2 轮", "3 轮"], draft.maxRounds || "1 轮")}
            </select>
          </div>
        </div>
        ${draft.reviewMode !== "规则校验" ? `
          <div class="form-grid">
            <div class="field">
              <label for="drawerReviewerCli">复核 CLI</label>
              <select id="drawerReviewerCli" data-drawer-field="reviewerCli" ${disabled} class="${errors.reviewerCli ? "is-invalid" : ""}">
                ${optionHTML(CLI_OPTIONS, reviewers)}
              </select>
              ${errors.reviewerCli ? `<span class="error-text">${esc(errors.reviewerCli)}</span>` : ""}
            </div>
            <div class="field">
              <label for="drawerReviewerModel">复核模型</label>
              <select id="drawerReviewerModel" data-drawer-field="reviewerModel" ${disabled} class="${errors.reviewerModel ? "is-invalid" : ""}">
                ${optionHTML(models, draft.reviewerModel)}
              </select>
              ${errors.reviewerModel ? `<span class="error-text">${esc(errors.reviewerModel)}</span>` : ""}
            </div>
          </div>` : ""}
        <div class="field">
          <label for="drawerReviewRules">评审规则</label>
          <textarea id="drawerReviewRules" data-drawer-field="reviewRules" ${disabled} class="${errors.reviewRules ? "is-invalid" : ""}">${esc(draft.reviewRules || "")}</textarea>
          ${errors.reviewRules ? `<span class="error-text">${esc(errors.reviewRules)}</span>` : `<small>只报告问题，不直接修改源码；发现冲突时保留证据。</small>`}
        </div>
        <div class="field">
          <label for="drawerPassCriteria">通过条件</label>
          <textarea id="drawerPassCriteria" data-drawer-field="passCriteria" ${disabled} class="${errors.passCriteria ? "is-invalid" : ""}">${esc(draft.passCriteria || "")}</textarea>
          ${errors.passCriteria ? `<span class="error-text">${esc(errors.passCriteria)}</span>` : ""}
        </div>
        <div class="field">
          <label for="drawerFailureAction">不通过时</label>
          <select id="drawerFailureAction" data-drawer-field="failureAction" ${disabled}>
            ${optionHTML(["退回上游补充证据", "转人工门决定", "停止流程"], draft.failureAction || "退回上游补充证据")}
          </select>
        </div>
      </section>`;
  }

  function drawerBranchSection(draft, errors, disabled) {
    const branches = draft.branches || [];
    return `
      <section class="drawer-section">
        <div class="section-head"><h3>分支条件</h3><span>至少 2 条</span></div>
        <div class="field" style="margin-bottom:8px">
          <label for="drawerBranchStrategy">分流策略</label>
          <input id="drawerBranchStrategy" data-drawer-field="branchStrategy" value="${esc(draft.branchStrategy || "")}" ${disabled}>
        </div>
        <div class="branch-rows">
          ${branches.map((branch, index) => `
            <div class="branch-row">
              <span class="branch-letter">${LETTERS[index] || index + 1}</span>
              <input data-branch-field="label" data-branch-index="${index}" value="${esc(branch.label)}" placeholder="分支名称" ${disabled} class="${errors[`branch-${index}`] ? "is-invalid" : ""}">
              <input data-branch-field="condition" data-branch-index="${index}" value="${esc(branch.condition)}" placeholder="进入条件" ${disabled} class="${errors[`branch-${index}`] ? "is-invalid" : ""}">
              <button class="remove-branch" type="button" data-drawer-action="remove-branch" data-branch-index="${index}" ${disabled || branches.length <= 2 ? "disabled" : ""} aria-label="删除分支 ${LETTERS[index] || index + 1}">×</button>
            </div>
            ${errors[`branch-${index}`] ? `<span class="error-text">${esc(errors[`branch-${index}`])}</span>` : ""}`).join("")}
        </div>
        ${errors.branches ? `<span class="error-text">${esc(errors.branches)}</span>` : ""}
        <button class="add-branch" type="button" data-drawer-action="add-branch" ${disabled || branches.length >= 6 ? "disabled" : ""}>＋ 添加分支</button>
        <p class="field-help">每条分支生成一列并行节点；保存后会自动补齐或移除对应的执行节点与汇聚输入。</p>
      </section>`;
  }

  function drawerMergeSection(draft, errors, disabled) {
    const nodes = currentNodes();
    const upstream = (draft.depends || []).map(id => nodes.find(node => node.id === id)).filter(Boolean);
    const models = modelOptionsFor(draft.cli);
    if (!models.includes(draft.model)) models.push(draft.model || "未选择");
    return `
      <section class="drawer-section">
        <div class="section-head"><h3>汇聚配置</h3><span class="section-badge">等待全部上游</span></div>
        <div class="field">
          <span class="field-label">上游输入</span>
          <div class="chip-list">${upstream.map(node => `<span class="chip">${esc(node.title)}</span>`).join("") || '<span class="chip">尚未连接</span>'}</div>
        </div>
        <div class="form-grid">
          <div class="field">
            <label for="drawerMergeMode">合并方式</label>
            <select id="drawerMergeMode" data-drawer-field="mergeMode" ${disabled}>
              ${optionHTML(["模型汇总", "本地规则汇总"], draft.mergeMode || "模型汇总")}
            </select>
          </div>
          <div class="field">
            <label>等待策略</label>
            <label class="checkline"><input type="checkbox" data-drawer-field="waitAll" ${draft.waitAll ? "checked" : ""} ${disabled}>等待全部上游完成</label>
          </div>
        </div>
        ${draft.mergeMode === "模型汇总" ? `
          <div class="form-grid">
            <div class="field">
              <label for="drawerMergeCli">汇总 CLI</label>
              <select id="drawerMergeCli" data-drawer-field="cli" ${disabled}>
                ${optionHTML(CLI_OPTIONS, draft.cli)}
              </select>
            </div>
            <div class="field">
              <label for="drawerMergeModel">汇总模型</label>
              <select id="drawerMergeModel" data-drawer-field="model" ${disabled}>
                ${optionHTML(models, draft.model)}
              </select>
            </div>
          </div>${drawerEffortField(draft, disabled, errors)}` : ""}
        <div class="form-grid">
          <div class="field">
            <label for="drawerMergeStrategy">合并策略</label>
            <select id="drawerMergeStrategy" data-drawer-field="mergeStrategy" ${disabled}>
              ${optionHTML(["按证据去重", "按主题归并", "保留全部结果"], draft.mergeStrategy || "按证据去重")}
            </select>
          </div>
          <div class="field">
            <label for="drawerConflictPolicy">冲突处理</label>
            <select id="drawerConflictPolicy" data-drawer-field="conflictPolicy" ${disabled}>
              ${optionHTML(["保留双方证据", "标记冲突待人工", "较新结果优先"], draft.conflictPolicy || "保留双方证据")}
            </select>
          </div>
        </div>
        <div class="field">
          <label for="drawerOutputFormat">输出格式</label>
          <input id="drawerOutputFormat" data-drawer-field="outputFormat" value="${esc(draft.outputFormat || "")}" ${disabled}>
        </div>
        <div class="field">
          <label for="drawerMergePrompt">汇总说明</label>
          <textarea id="drawerMergePrompt" data-drawer-field="prompt" ${disabled}>${esc(draft.prompt || "")}</textarea>
          <small>汇聚节点的说明会随计划一起冻结；不会启动额外任务。</small>
        </div>
      </section>`;
  }

  function drawerHumanSection(draft, errors, disabled) {
    return `
      <section class="drawer-section">
        <div class="section-head"><h3>人工门配置</h3><span class="section-badge">AI 不代替</span></div>
        <div class="form-grid">
          <div class="field">
            <label for="drawerApprover">确认人</label>
            <input id="drawerApprover" data-drawer-field="approver" value="${esc(draft.approver || "")}" ${disabled} class="${errors.approver ? "is-invalid" : ""}">
            ${errors.approver ? `<span class="error-text">${esc(errors.approver)}</span>` : ""}
          </div>
          <div class="field">
            <label for="drawerTimeoutAction">超时处理</label>
            <select id="drawerTimeoutAction" data-drawer-field="timeoutAction" ${disabled}>
              ${optionHTML(["保持等待", "超时提醒", "超时后结束并标记未完成"], draft.timeoutAction || "保持等待")}
            </select>
          </div>
        </div>
        <div class="field">
          <label for="drawerApprovalScope">核对范围</label>
          <textarea id="drawerApprovalScope" data-drawer-field="approvalScope" ${disabled}>${esc(draft.approvalScope || "")}</textarea>
        </div>
        <div class="field">
          <label for="drawerPassRule">通过规则</label>
          <textarea id="drawerPassRule" data-drawer-field="passRule" ${disabled} class="${errors.passRule ? "is-invalid" : ""}">${esc(draft.passRule || "")}</textarea>
          ${errors.passRule ? `<span class="error-text">${esc(errors.passRule)}</span>` : ""}
        </div>
        <div class="field">
          <label for="drawerHumanPrompt">人工核对清单</label>
          <textarea id="drawerHumanPrompt" data-drawer-field="prompt" ${disabled}>${esc(draft.prompt || "")}</textarea>
        </div>
      </section>`;
  }

  function drawerSystemSection(draft, errors, disabled) {
    return `
      <section class="drawer-section">
        <div class="section-head"><h3>本地动作</h3><span class="section-badge">不调用模型</span></div>
        <div class="form-grid">
          <div class="field">
            <label for="drawerSystemAction">动作类型</label>
            <select id="drawerSystemAction" data-drawer-field="systemAction" ${disabled} class="${errors.systemAction ? "is-invalid" : ""}">
              ${optionHTML(["生成只读清单", "冻结需求快照", "校验范围", "同步状态", "其他本地动作"], draft.systemAction || "其他本地动作")}
            </select>
            ${errors.systemAction ? `<span class="error-text">${esc(errors.systemAction)}</span>` : ""}
          </div>
          <div class="field">
            <label for="drawerFailurePolicy">失败处理</label>
            <select id="drawerFailurePolicy" data-drawer-field="failurePolicy" ${disabled}>
              ${optionHTML(["失败即停止", "重试后停止", "记录并继续"], draft.failurePolicy || "失败即停止")}
            </select>
          </div>
        </div>
        <div class="field">
          <label for="drawerSystemInput">输入</label>
          <input id="drawerSystemInput" data-drawer-field="systemInput" value="${esc(draft.systemInput || "")}" ${disabled}>
        </div>
        <div class="field">
          <label for="drawerSystemOutput">输出</label>
          <input id="drawerSystemOutput" data-drawer-field="systemOutput" value="${esc(draft.systemOutput || "")}" ${disabled} class="${errors.systemOutput ? "is-invalid" : ""}">
          ${errors.systemOutput ? `<span class="error-text">${esc(errors.systemOutput)}</span>` : ""}
        </div>
        <div class="field">
          <label for="drawerSystemPrompt">执行说明</label>
          <textarea id="drawerSystemPrompt" data-drawer-field="prompt" ${disabled}>${esc(draft.prompt || "")}</textarea>
          <small>系统步骤由本地规则执行，不进入模型工具循环。</small>
        </div>
      </section>`;
  }

  function drawerSecurityNote(draft) {
    return `
      <section class="drawer-section">
        <div class="inline-note">
          <b>保存只更新草稿</b>
          保存节点、切换类型或修改提示词都会让计划确认失效；但不会执行、不会发送源码，也不会创建运行。
        </div>
      </section>`;
  }

  function renderDrawer(focusTitle = false) {
    const drawer = state.drawer;
    if (!drawer.open || !drawer.draft) {
      els.configDrawer.hidden = true;
      els.drawerScrim.hidden = true;
      els.drawerContent.innerHTML = "";
      document.body.classList.remove("drawer-open");
      return;
    }
    const draft = drawer.draft;
    const previousBody = $(".drawer-body");
    const previousScrollTop = previousBody ? previousBody.scrollTop : 0;
    const locked = isLocked(currentDraft());
    const disabled = locked ? "disabled" : "";
    const errors = drawer.errors || {};
    const info = KIND[draft.kind] || KIND.execution;
    els.configDrawer.className = `config-drawer kind-${draft.kind}`;
    els.configDrawer.hidden = false;
    els.drawerScrim.hidden = false;
    document.body.classList.add("drawer-open");
    els.drawerContent.innerHTML = `
      <header class="drawer-head">
        <div class="drawer-title-row">
          <span class="drawer-kind-icon" aria-hidden="true">${info.icon}</span>
          <div class="drawer-title-copy">
            <span class="drawer-kicker">${esc(info.label)} · 节点配置</span>
            <h2 id="drawerTitle">${esc(draft.title || "未命名节点")}</h2>
            <p class="drawer-sub">节点 ID：${esc(draft.id)} · 前置 ${(draft.depends || []).length} 个 · 修改只影响草稿</p>
          </div>
          <button class="drawer-close" type="button" data-drawer-action="close" aria-label="关闭节点配置">×</button>
        </div>
        ${locked ? '<div class="drawer-note"><strong>只读或运行已创建：</strong>当前节点配置不可修改。</div>' : ""}
      </header>
      <div class="drawer-body">
        ${drawerTypeSection(draft, locked)}
        ${drawerBasicSection(draft, errors, locked, disabled)}
        ${draft.kind === "execution" ? drawerExecutionSection(draft, errors, disabled) : ""}
        ${draft.kind === "execution" ? drawerPromptSection(draft, errors, locked, disabled) : ""}
        ${draft.kind === "execution" || (draft.kind === "merge" && draft.mergeMode === "模型汇总") ? drawerExecutionControls(draft, disabled) : ""}
        ${draft.kind === "review" ? drawerReviewSection(draft, errors, disabled) : ""}
        ${draft.kind === "branch" ? drawerBranchSection(draft, errors, disabled) : ""}
        ${draft.kind === "merge" ? drawerMergeSection(draft, errors, disabled) : ""}
        ${draft.kind === "human" ? drawerHumanSection(draft, errors, disabled) : ""}
        ${draft.kind === "system" ? drawerSystemSection(draft, errors, disabled) : ""}
        ${drawerDependencySection(draft, locked, disabled)}
        ${drawerSecurityNote(draft)}
      </div>
      <footer class="drawer-foot">
        <button class="delete-link" type="button" data-drawer-action="delete" ${nodeCanDelete(nodeById(draft.id)) ? "" : "disabled"}>删除节点</button>
        <span class="drawer-foot-spacer"></span>
        <button class="btn" type="button" data-drawer-action="cancel">取消</button>
        <button class="btn primary" type="button" data-drawer-action="save" ${locked ? "disabled" : ""}>保存节点</button>
      </footer>`;
    if (focusTitle) {
      requestAnimationFrame(() => {
        const titleInput = $("#drawerName");
        if (titleInput) titleInput.focus();
      });
    }
    requestAnimationFrame(() => {
      const body = $(".drawer-body");
      if (body) body.scrollTop = previousScrollTop;
    });
    positionAddMenu();
  }

  function openDrawer(nodeId, options = {}) {
    const node = nodeById(nodeId);
    if (!node) return;
    closeAddMenu();
    state.drawer = {
      open: true,
      nodeId,
      draft: clone(node),
      errors: {},
      promptReview: null,
      promptUndo: currentDraft().promptUndos[node.id] ? clone(currentDraft().promptUndos[node.id]) : null,
      typeChanged: false,
    };
    renderAll();
    if (options.normalizePrompt && node.kind === "execution") openPromptReview(true);
    renderDrawer(true);
  }

  function closeDrawer() {
    const previousId = state.drawer.nodeId;
    state.drawer = { open: false, nodeId: null, draft: null, errors: {}, promptReview: null, promptUndo: null, typeChanged: false };
    renderDrawer();
    renderFlow();
    if (previousId) {
      requestAnimationFrame(() => {
        const card = [...document.querySelectorAll("[data-node-id]")].find(element => element.dataset.nodeId === previousId);
        if (card) card.focus();
      });
    }
  }

  function syncDrawerDraft(field, value) {
    if (!state.drawer.open || !state.drawer.draft) return;
    state.drawer.draft[field] = value;
  }

  function switchDrawerKind(kind) {
    const drawer = state.drawer;
    if (!drawer.open || !drawer.draft) return;
    if (isLocked(currentDraft())) return;
    if (["branch", "merge"].includes(drawer.draft.kind)) return;
    if (!LEAF_KINDS.includes(kind) || kind === drawer.draft.kind) return;
    drawer.draft.kind = kind;
    drawer.typeChanged = true;
    drawer.promptReview = null;
    fillKindDefaults(drawer.draft, kind);
    renderDrawer();
  }

  function fillKindDefaults(draft, kind) {
    if (kind === "execution") {
      if (!CLI_OPTIONS.includes(draft.cli)) draft.cli = "Codex";
      if (!modelOptionsFor(draft.cli).includes(draft.model)) draft.model = modelOptionsFor(draft.cli)[0];
      if (!PERMISSIONS.includes(draft.permission)) draft.permission = "只读";
      draft.inputScope = draft.inputScope || "冻结范围与当前节点证据";
      draft.timeout = draft.timeout || "20 分钟";
      draft.retry = draft.retry || "1 次";
      draft.rationale = draft.rationale || "用户改为执行节点；CLI、模型与权限仍需最终确认。";
    } else if (kind === "review") {
      draft.reviewMode = draft.reviewMode || "独立 CLI 复核";
      draft.reviewerCli = CLI_OPTIONS.includes(draft.reviewerCli) ? draft.reviewerCli : "Claude";
      draft.reviewerModel = modelOptionsFor(draft.reviewerCli).includes(draft.reviewerModel) ? draft.reviewerModel : modelOptionsFor(draft.reviewerCli)[0];
      draft.maxRounds = draft.maxRounds || "1 轮";
      draft.reviewRules = draft.reviewRules || "核对范围、证据、异常路径与未验项；只报告，不修改源码。";
      draft.passCriteria = draft.passCriteria || "通过项有证据，失败与未验项明确。";
      draft.failureAction = draft.failureAction || "退回上游补充证据";
    } else if (kind === "system") {
      draft.cli = "—";
      draft.model = "本地规则";
      draft.permission = "只读";
      draft.systemAction = draft.systemAction || "其他本地动作";
      draft.systemInput = draft.systemInput || "当前节点输入与冻结范围";
      draft.systemOutput = draft.systemOutput || "结构化结果与执行记录";
      draft.failurePolicy = draft.failurePolicy || "失败即停止";
    } else if (kind === "human") {
      draft.cli = "—";
      draft.model = "—";
      draft.permission = "人工确认";
      draft.approver = draft.approver || "任务发起人";
      draft.approvalScope = draft.approvalScope || "范围、证据、冲突与未知项";
      draft.passRule = draft.passRule || "仅在明确确认后继续；AI 不得自动代替。";
      draft.timeoutAction = draft.timeoutAction || "保持等待";
    }
  }

  function structuralPrompt(node) {
    const definition = node.spec || spec(
      `完成“${node.title}”对应的只读分析，并把结果整理成可审核候选。`,
      "冻结范围、允许读取的证据和当前节点目标。",
      ["保留原稿中的路径、命令、URL、数字、版本号和技术标识。", "事实、推断和未知项分开记录。", "范围不清楚时保留待确认，不自行扩大授权。"],
      ["不得修改文件、启动任务或越过当前权限。", "不得把调研写成修改，也不得把未知写成已知。"],
      "目标结果、证据路径、未知项和建议下一步。",
      "结果可回溯到允许证据；未完成项和待确认项明确。"
    );
    const rules = [...(definition.rules || []), "原稿中的路径、命令、URL、数字、版本号和否定条件逐字保留，不得改写授权强度。"];
    const lines = [
      `目标：${definition.goal}`,
      `输入：${definition.input}`,
      "必须遵守：",
      ...rules.map((rule, index) => `${index + 1}. ${rule}`),
      "禁止事项：",
      ...(definition.forbidden || []).map((rule, index) => `${index + 1}. ${rule}`),
      `输出格式：${definition.output}`,
      `完成判定：${definition.done}`,
    ];
    if (node.prompt.trim()) lines.push("原稿补充（逐字保留；若与上述冲突，以原稿为准）：", node.prompt.trim());
    return lines.join("\n");
  }

  function openPromptReview(fromCard = false) {
    const drawer = state.drawer;
    if (!drawer.open || !drawer.draft || drawer.draft.kind !== "execution" || isLocked(currentDraft())) return;
    drawer.promptReview = {
      original: drawer.draft.prompt,
      candidate: structuralPrompt(drawer.draft),
      round: 1,
    };
    renderDrawer();
    setTimeout(() => {
      const review = $(".prompt-review");
      if (review) review.scrollIntoView({ block: "nearest", behavior: fromCard ? "smooth" : "auto" });
    }, 0);
  }

  function adoptPrompt() {
    const drawer = state.drawer;
    if (!drawer.open || !drawer.draft || !drawer.promptReview || isLocked(currentDraft())) return;
    drawer.promptUndo = { prompt: drawer.draft.prompt, rationale: drawer.draft.rationale };
    drawer.draft.prompt = drawer.promptReview.candidate;
    drawer.promptReview = null;
    renderDrawer();
    showToast("已采用候选；保存节点后生效，可撤销本次规范。");
  }

  function keepPrompt() {
    const drawer = state.drawer;
    if (!drawer.promptReview) return;
    drawer.promptReview = null;
    renderDrawer();
    showToast("已保留原稿，当前节点没有改变。");
  }

  function regeneratePrompt() {
    const drawer = state.drawer;
    if (!drawer.promptReview || !drawer.draft) return;
    drawer.promptReview.round += 1;
    drawer.promptReview.candidate = structuralPrompt(drawer.draft);
    renderDrawer();
    showToast("已重新整理候选；语义校验项保持不变。");
  }

  function undoPrompt() {
    const drawer = state.drawer;
    if (!drawer.open || !drawer.draft || !drawer.promptUndo || isLocked(currentDraft())) return;
    drawer.draft.prompt = drawer.promptUndo.prompt;
    drawer.draft.rationale = drawer.promptUndo.rationale;
    drawer.promptUndo = null;
    drawer.promptReview = null;
    renderDrawer();
    showToast("已撤销本次提示词规范，恢复原稿。");
  }

  function validateDrawer() {
    const draft = state.drawer.draft;
    const errors = {};
    if ((draft.kind === "execution" || (draft.kind === "merge" && draft.mergeMode === "模型汇总")) && draft.effort && !effortOptionsFor(draft.cli, draft.model || "").includes(draft.effort)) {
      errors.effort = "当前模型不支持此档位，请重新选择。";
    }
    if (!draft.title.trim()) errors.title = "请输入节点名称。";
    if (draft.kind === "execution") {
      if (!draft.cli) errors.cli = "请选择 CLI。";
      if (!draft.model) errors.model = "请选择模型。";
      if (!draft.prompt.trim()) errors.prompt = "执行节点需要提示词。";
    } else if (draft.kind === "review") {
      if (draft.reviewMode !== "规则校验") {
        if (!draft.reviewerCli) errors.reviewerCli = "请选择复核 CLI。";
        if (!draft.reviewerModel) errors.reviewerModel = "请选择复核模型。";
      }
      if (!(draft.reviewRules || "").trim()) errors.reviewRules = "请填写评审规则。";
      if (!(draft.passCriteria || "").trim()) errors.passCriteria = "请填写通过条件。";
    } else if (draft.kind === "branch") {
      const branches = draft.branches || [];
      if (branches.length < 2) errors.branches = "分支至少需要 2 条。";
      branches.forEach((branch, index) => {
        if (!branch.label.trim() || !branch.condition.trim()) errors[`branch-${index}`] = "请填写分支名称和进入条件。";
      });
    } else if (draft.kind === "merge") {
      if (!draft.mergeStrategy) errors.mergeStrategy = "请选择合并策略。";
      if (!(draft.depends || []).length) errors.depends = "汇聚节点至少需要一个上游。";
    } else if (draft.kind === "human") {
      if (!(draft.approver || "").trim()) errors.approver = "请填写确认人。";
      if (!(draft.passRule || "").trim()) errors.passRule = "请填写通过规则。";
    } else if (draft.kind === "system") {
      if (!draft.systemAction) errors.systemAction = "请选择本地动作。";
      if (!(draft.systemOutput || "").trim()) errors.systemOutput = "请填写输出。";
    }
    return errors;
  }

  function saveDrawer() {
    const drawer = state.drawer;
    if (!drawer.open || !drawer.draft || isLocked(currentDraft())) return;
    const errors = validateDrawer();
    if (Object.keys(errors).length) {
      drawer.errors = errors;
      renderDrawer();
      requestAnimationFrame(() => {
        const first = $(".drawer-body .is-invalid, .drawer-body [aria-invalid='true']");
        if (first) first.focus();
      });
      showToast(`还有 ${Object.keys(errors).length} 项需要补充。`);
      return;
    }
    const draft = currentDraft();
    const index = draft.nodes.findIndex(node => node.id === drawer.nodeId);
    if (index < 0) {
      closeDrawer();
      return;
    }
    const original = draft.nodes[index];
    const next = clone(drawer.draft);
    next.id = original.id;
    if (original.parallelGroup) {
      next.parallelGroup = original.parallelGroup;
      next.branch = original.branch;
      next.branchLabel = original.branchLabel;
    }
    if (original.kind === "branch") {
      next.branchGroup = original.branchGroup;
      next.mergeId = original.mergeId;
    }
    draft.nodes[index] = next;
    if (next.kind === "branch") syncBranchStructure(next);
    if (drawer.promptUndo) {
      draft.promptUndos[next.id] = clone(drawer.promptUndo);
    } else if (next.prompt === original.prompt) {
      delete draft.promptUndos[next.id];
    }
    markModified();
    closeDrawer();
    renderAll();
    showToast(`已保存「${next.title}」；计划确认已失效，尚未执行。`);
  }

  function syncBranchStructure(branchNode) {
    const draft = currentDraft();
    const group = branchNode.branchGroup || `branch-${branchNode.id}`;
    const merge = draft.nodes.find(node => node.id === branchNode.mergeId || (node.kind === "merge" && node.branchId === branchNode.id));
    const children = draft.nodes.filter(node => node.parallelGroup === group);
    const branches = branchNode.branches || [];
    children.forEach((child, index) => {
      if (branches[index]) {
        child.branch = LETTERS[index] || String(index + 1);
        child.branchLabel = branches[index].label;
      }
    });
    if (branches.length > children.length) {
      const anchor = children[children.length - 1];
      const insertAt = anchor ? draft.nodes.findIndex(node => node.id === anchor.id) + 1 : draft.nodes.findIndex(node => node.id === branchNode.id) + 1;
      const additions = [];
      for (let index = children.length; index < branches.length; index += 1) {
        state.nodeSeq += 1;
        const cli = defaultCli(draft);
        const letter = LETTERS[index] || String(index + 1);
        additions.push({
          id: `branch-${branchNode.id}-${state.nodeSeq}`,
          kind: "execution",
          title: `分支 ${letter} · ${branches[index].label || "分析步骤"}`,
          desc: "新增分支的默认执行步骤；请补充范围、证据和完成条件。",
          depends: [branchNode.id],
          cli,
          model: modelOptionsFor(cli)[0],
          permission: "只读",
          inputScope: `冻结源码清单中属于${branches[index].label || "本分支"}范围的只读文件`,
          timeout: "20 分钟",
          retry: "1 次",
          prompt: `分析${branches[index].label || "本分支"}范围内的证据与未知项；只读，不修改文件。保留来源路径并列出完成判定。`,
          rationale: "用户新增分支；执行配置等待复核。",
          parallelGroup: group,
          branch: letter,
          branchLabel: branches[index].label,
        });
      }
      draft.nodes.splice(insertAt, 0, ...additions);
      if (merge) merge.depends = draft.nodes.filter(node => node.parallelGroup === group).map(node => node.id);
    } else if (branches.length < children.length) {
      const removable = new Set(children.slice(branches.length).map(node => node.id));
      draft.nodes = draft.nodes.filter(node => !removable.has(node.id));
      if (merge) merge.depends = draft.nodes.filter(node => node.parallelGroup === group).map(node => node.id);
    } else if (merge) {
      merge.depends = children.map(node => node.id);
    }
  }

  function markModified() {
    const draft = currentDraft();
    if (isLocked(draft)) return;
    draft.phase = "modified";
    draft.consent = false;
  }

  function createNode(kind, anchor) {
    state.nodeSeq += 1;
    const draft = currentDraft();
    const cli = defaultCli(draft);
    const base = {
      id: `custom-${state.nodeSeq}`,
      kind,
      title: "补充节点",
      desc: "请补充节点目标、范围和完成条件；保存后仍需重新确认计划。",
      depends: anchor ? [anchor.id] : [],
      cli: "—",
      model: "—",
      permission: "只读",
      prompt: "",
      rationale: "用户手动添加；AI 建议只作为草稿，不自动执行。",
    };
    if (kind === "execution") return {
      ...base,
      title: `补充执行 ${state.nodeSeq}`,
      desc: "补充一个 CLI 执行步骤；请选择模型、权限并填写提示词。",
      cli,
      model: modelOptionsFor(cli)[0],
      inputScope: "冻结范围与当前节点证据",
      timeout: "20 分钟",
      retry: "1 次",
    };
    if (kind === "review") return {
      ...base,
      title: "补充独立评审",
      desc: "对上游结果做独立复核；只报告，不直接修改。",
      reviewMode: "独立 CLI 复核",
      reviewerCli: CLI_OPTIONS.includes("Claude") ? "Claude" : cli,
      reviewerModel: modelOptionsFor(CLI_OPTIONS.includes("Claude") ? "Claude" : cli)[0],
      maxRounds: "1 轮",
      reviewRules: "核对证据、范围和未验项；发现冲突只报告。",
      passCriteria: "通过项有证据，失败与未验项明确。",
      failureAction: "退回上游补充证据",
    };
    if (kind === "system") return {
      ...base,
      title: "补充本地步骤",
      desc: "本地确定性动作；不进入模型工具循环。",
      model: "本地规则",
      systemAction: "其他本地动作",
      systemInput: "当前节点输入与冻结范围",
      systemOutput: "结构化结果与执行记录",
      failurePolicy: "失败即停止",
    };
    if (kind === "human") return {
      ...base,
      title: "补充人工门",
      desc: "必须由人确认后才继续；AI 不得自动代替。",
      model: "—",
      permission: "人工确认",
      approver: "任务发起人",
      approvalScope: "范围、证据、冲突与未知项",
      passRule: "仅在明确确认后继续；AI 不得自动代替。",
      timeoutAction: "保持等待",
      prompt: "核对范围、证据、冲突和未知项；仅在明确确认后继续。",
    };
    return base;
  }

  function createBranchCluster(anchor) {
    state.nodeSeq += 1;
    const seq = state.nodeSeq;
    const cli = defaultCli(currentDraft());
    const branchId = `branch-${seq}`;
    const group = `branch-${branchId}`;
    const mergeId = `merge-${seq}`;
    const labels = ["分支 A", "分支 B"];
    const branchNode = {
      id: branchId,
      kind: "branch",
      title: "新增并行分支",
      desc: "按两个条件拆分并行分析；全部完成后由汇聚节点合并。",
      depends: [anchor.id],
      branchStrategy: "按条件分流",
      branches: labels.map(label => ({ label, condition: "请补充进入条件" })),
      branchGroup: group,
      mergeId,
      rationale: "用户手动插入分支；请复核条件与分支配置。",
    };
    const children = labels.map((label, index) => ({
      id: `${branchId}-${LETTERS[index]}`,
      kind: "execution",
      title: `分支 ${LETTERS[index]} · ${label}`,
      desc: "分支内的默认执行步骤；请补充范围、证据和完成条件。",
      depends: [branchId],
      cli,
      model: modelOptionsFor(cli)[0],
      permission: "只读",
      inputScope: `冻结源码清单中属于${label}范围的只读文件`,
      timeout: "20 分钟",
      retry: "1 次",
      prompt: `分析${label}范围内的证据与未知项；只读，不修改文件。保留来源路径并列出完成判定。`,
      rationale: "用户新增分支；执行配置等待复核。",
      parallelGroup: group,
      branch: LETTERS[index],
      branchLabel: label,
    }));
    const mergeNode = {
      id: mergeId,
      kind: "merge",
      title: "汇聚分支结果",
      desc: "等待两条分支完成，按证据去重并保留冲突。",
      depends: children.map(child => child.id),
      mergeMode: "本地规则汇总",
      cli: "—",
      model: "—",
      mergeStrategy: "按证据去重",
      conflictPolicy: "保留双方证据",
      waitAll: true,
      outputFormat: "合并结果、冲突与未知项",
      prompt: "等待全部分支完成，按证据去重并保留冲突；不补造无证据结论。",
      rationale: "分支结构自带的汇聚节点；不会启动额外任务。",
      branchId,
    };
    return { branchNode, children, mergeNode };
  }

  function insertNodeAfter(anchorId, kind) {
    const draft = currentDraft();
    if (isLocked(draft)) return;
    const anchorIndex = draft.nodes.findIndex(node => node.id === anchorId);
    if (anchorIndex < 0) return;
    const anchor = draft.nodes[anchorIndex];
    const successors = draft.nodes.filter(node => (node.depends || []).includes(anchor.id));
    let focusId = null;
    if (kind === "branch") {
      if (anchor.parallelGroup || ["branch", "merge"].includes(anchor.kind)) {
        showToast("分支只能插入在主干节点之后。");
        return;
      }
      const following = draft.nodes[anchorIndex + 1];
      if (following && (following.parallelGroup || ["branch", "merge"].includes(following.kind))) {
        showToast("此位置已连接分支结构，请先在已有分支中编辑。");
        return;
      }
      const { branchNode, children, mergeNode } = createBranchCluster(anchor);
      draft.nodes.splice(anchorIndex + 1, 0, branchNode, ...children, mergeNode);
      for (const node of successors) {
        if (node.id === branchNode.id || children.some(child => child.id === node.id) || node.id === mergeNode.id) continue;
        node.depends = (node.depends || []).map(id => id === anchor.id ? mergeNode.id : id);
      }
      focusId = branchNode.id;
      showToast("已插入并行分支、2 个分支节点和汇聚节点；尚未执行。");
    } else if (kind === "merge") {
      state.nodeSeq += 1;
      const mergeNode = {
        id: `merge-${state.nodeSeq}`,
        kind: "merge",
        title: "汇聚检查点",
        desc: "等待上游完成后再继续；可在配置中改为模型汇总。",
        depends: [anchor.id],
        mergeMode: "本地规则汇总",
        cli: "—",
        model: "—",
        mergeStrategy: "按证据去重",
        conflictPolicy: "保留双方证据",
        waitAll: true,
        outputFormat: "上游结果与冲突项",
        prompt: "等待上游完成，整理结果与冲突；不补造无证据结论。",
        rationale: "用户手动插入汇聚节点；不会启动额外任务。",
      };
      draft.nodes.splice(anchorIndex + 1, 0, mergeNode);
      for (const node of successors) {
        if (node.id === mergeNode.id) continue;
        node.depends = (node.depends || []).map(id => id === anchor.id ? mergeNode.id : id);
      }
      focusId = mergeNode.id;
      showToast("已插入汇聚节点；尚未执行。");
    } else {
      const node = createNode(kind, anchor);
      draft.nodes.splice(anchorIndex + 1, 0, node);
      for (const successor of successors) {
        if (successor.id === node.id) continue;
        successor.depends = (successor.depends || []).map(id => id === anchor.id ? node.id : id);
      }
      focusId = node.id;
      showToast(`已插入${KIND[kind]?.label || "节点"}；保存配置后仍需重新确认计划。`);
    }
    markModified();
    closeAddMenu();
    renderAll();
    if (focusId) openDrawer(focusId);
  }

  function deleteNodeById(nodeId) {
    const draft = currentDraft();
    const node = draft.nodes.find(item => item.id === nodeId);
    if (!node || isLocked(draft)) return;
    if (node.kind === "merge") {
      showToast("汇聚节点随分支结构维护，不单独删除。");
      return;
    }
    if (node.parallelGroup) {
      showToast("分支内节点请通过分支配置调整。");
      return;
    }
    if (node.kind === "branch") {
      const group = node.branchGroup || `branch-${node.id}`;
      const merge = draft.nodes.find(item => item.id === node.mergeId || (item.kind === "merge" && item.branchId === node.id));
      const childIds = new Set(draft.nodes.filter(item => item.parallelGroup === group).map(item => item.id));
      const mergeId = merge?.id;
      const reconnectDeps = node.depends || [];
      const externalSuccessors = mergeId
        ? draft.nodes.filter(item => (item.depends || []).includes(mergeId))
        : [];
      const removeIds = new Set([node.id, ...childIds, ...(mergeId ? [mergeId] : [])]);
      draft.nodes = draft.nodes.filter(item => !removeIds.has(item.id));
      for (const successor of externalSuccessors) {
        const deps = (successor.depends || []).filter(id => id !== mergeId);
        for (const dependency of reconnectDeps) {
          if (!deps.includes(dependency) && dependency !== successor.id) deps.push(dependency);
        }
        successor.depends = deps;
      }
      delete draft.promptUndos[node.id];
      if (state.drawer.open && (state.drawer.nodeId === node.id || childIds.has(state.drawer.nodeId) || state.drawer.nodeId === mergeId)) closeDrawer();
      markModified();
      renderAll();
      showToast("已删除整条分支、分支节点和汇聚节点，并更新相关前置。");
      return;
    }
    if (draft.nodes.length <= 1) return;
    const index = draft.nodes.findIndex(item => item.id === node.id);
    const removedDeps = [...(node.depends || [])];
    draft.nodes = draft.nodes.filter(item => item.id !== node.id);
    for (const item of draft.nodes) {
      if (!(item.depends || []).includes(node.id)) continue;
      const merged = item.depends.filter(id => id !== node.id);
      for (const dependency of removedDeps) {
        if (!merged.includes(dependency) && dependency !== item.id) merged.push(dependency);
      }
      item.depends = merged;
    }
    delete draft.promptUndos[node.id];
    if (state.drawer.open && state.drawer.nodeId === node.id) closeDrawer();
    markModified();
    renderAll();
    showToast(`已删除「${node.title}」并更新相关前置。`);
  }

  function manualDraft() {
    if (state.readonly) return;
    closeDrawer();
    closeAddMenu();
    const draft = currentDraft();
    const reverse = draft.direction === "reverse";
    const scopeNode = {
      id: "manual-scope",
      kind: "system",
      title: reverse ? "定义只读输入范围" : "定义需求范围",
      desc: reverse ? "指定允许读取的目录与排除项；不读取正文。" : "锁定本次需求与验收范围；不启动任务。",
      depends: [],
      cli: "—",
      model: "本地规则",
      permission: "只读",
      systemAction: reverse ? "生成只读清单" : "冻结需求快照",
      systemInput: reverse ? "允许读取的目录、排除项" : "需求、验收标准与排除项",
      systemOutput: reverse ? "只读源码范围" : "只读需求快照",
      failurePolicy: "失败即停止",
      prompt: reverse ? "指定允许读取的目录、排除项与快照版本；不读取正文。" : "锁定本次需求、验收和不包含项；不启动任务。",
      rationale: "手动草稿的最小开始节点。",
    };
    const stepNode = {
      id: "manual-step-1",
      kind: "execution",
      title: reverse ? "自定义分析步骤" : "自定义执行步骤",
      desc: "补充目标、证据范围和完成条件；确认后才会执行。",
      depends: ["manual-scope"],
      cli: "Codex",
      model: "Codex 默认（已登记）",
      permission: reverse ? "只读" : "工作区写入",
      inputScope: reverse ? "冻结源码清单与当前节点证据" : "冻结需求、验收标准与允许修改范围",
      timeout: "20 分钟",
      retry: "1 次",
      prompt: "",
      rationale: "用户手动创建，等待补充提示词和选择理由。",
    };
    draft.nodes = [scopeNode, stepNode];
    draft.phase = "draft";
    draft.origin = "manual";
    draft.consent = false;
    draft.promptUndos = {};
    renderAll();
    openDrawer("manual-step-1");
    showToast("已手动新建 2 个节点；生成、保存、确认都不会启动任务。");
  }

  function generateDraft(limit = "standard") {
    const draft = currentDraft();
    if (state.readonly || state.noCli) return;
    closeDrawer();
    closeAddMenu();
    clearTimeout(draft.generationTimer);
    draft.beforeGenerate = draft.nodes.length
      ? { nodes: clone(draft.nodes), phase: draft.phase, origin: draft.origin }
      : null;
    draft.nodes = [];
    draft.phase = "generating";
    draft.origin = "ai";
    draft.nodeLimit = limit;
    draft.consent = false;
    draft.promptUndos = {};
    renderAll();
    if (draft._staticGenerating) return;

    draft.generationTimer = setTimeout(() => {
      const generated = makeDraft(draft.direction, limit, "ai");
      draft.nodes = generated.nodes;
      draft.phase = "draft";
      draft.origin = "ai";
      draft.nodeLimit = limit;
      draft.consent = false;
      draft.promptUndos = {};
      draft.beforeGenerate = null;
      draft.generationTimer = null;
      if (state.direction === draft.direction) {
        renderAll();
        showToast(`AI 已生成 ${draft.nodes.length} 个节点草稿；尚未确认、尚未执行。`);
      }
    }, 1050);
  }

  function validatePlan(draft) {
    if (!draft.nodes.length) return "至少需要一个节点。";
    const missingTitle = draft.nodes.find(node => !node.title.trim());
    if (missingTitle) return "节点名称不能为空。";
    for (const node of draft.nodes) {
      if (node.kind === "execution" && (!node.cli || !node.model || !(node.prompt || "").trim())) {
        return `执行节点「${node.title}」还缺 CLI、模型或提示词。`;
      }
      if (node.kind === "review") {
        if (node.reviewMode !== "规则校验" && (!node.reviewerCli || !node.reviewerModel)) return `评审节点「${node.title}」还缺复核 CLI 或模型。`;
        if (!(node.reviewRules || "").trim() || !(node.passCriteria || "").trim()) return `评审节点「${node.title}」还缺评审规则或通过条件。`;
      }
      if (node.kind === "branch") {
        const branches = node.branches || [];
        if (branches.length < 2) return `分支「${node.title}」至少需要 2 条分支。`;
        if (branches.some(branch => !branch.label.trim() || !branch.condition.trim())) return `分支「${node.title}」还有未填写的条件。`;
      }
      if (node.kind === "merge") {
        if (!(node.depends || []).length) return `汇聚「${node.title}」至少需要一个上游。`;
        if (node.mergeMode === "模型汇总" && (!node.cli || !node.model)) return `汇聚「${node.title}」还缺汇总 CLI 或模型。`;
      }
      if (node.kind === "human" && (!(node.approver || "").trim() || !(node.passRule || "").trim())) {
        return `人工门「${node.title}」还缺确认人或通过规则。`;
      }
      if (node.kind === "system" && (!(node.systemAction || "").trim() || !(node.systemOutput || "").trim())) {
        return `系统步骤「${node.title}」还缺动作或输出。`;
      }
    }
    return "";
  }

  function confirmPlan() {
    const draft = currentDraft();
    if (isLocked(draft) || state.noCli || !["draft", "modified"].includes(draft.phase)) return;
    const error = validatePlan(draft);
    if (error) {
      showToast(error);
      return;
    }
    closeDrawer();
    closeAddMenu();
    draft.phase = "confirmed";
    draft.consent = false;
    renderAll();
    showToast("计划已确认，但尚未开始；请勾选源码发送确认。");
  }

  function startRun() {
    const draft = currentDraft();
    if (draft.phase !== "confirmed" || !draft.consent || isLocked(draft) || state.noCli) return;
    draft.phase = "running";
    renderAll();
    showToast("演示：已创建运行记录，但没有启动 CLI、没有发送源码。");
  }

  function switchDirection(direction) {
    if (!["forward", "reverse"].includes(direction) || direction === state.direction) return;
    closeDrawer();
    closeAddMenu();
    state.direction = direction;
    if (!state.drafts[direction]) state.drafts[direction] = makeDraft(direction);
    renderAll();
    showToast(`已切换到${direction === "reverse" ? "源码逆向" : "正向开发"}；同一编排器只更换方向预设。`);
  }

  function openGenerateModal() {
    if (state.readonly || state.noCli || isLocked(currentDraft())) return;
    if (!els.generateModal.open) els.generateModal.showModal();
  }

  function applyZoom() {
    const percent = Math.max(55, Math.min(130, state.zoom));
    els.flowLane.style.zoom = String(percent / 100);
    els.zoomLabel.textContent = `${percent}%`;
  }

  function setZoom(percent, announce = false) {
    state.zoom = Math.max(55, Math.min(130, Math.round(percent / 5) * 5));
    applyZoom();
    if (announce) showToast(`画布缩放 ${state.zoom}%`);
  }

  function fitCanvas() {
    if (!currentDraft().nodes.length) return;
    els.flowLane.style.zoom = "1";
    const available = Math.max(240, els.flowScroll.clientWidth - 48);
    const content = Math.max(els.flowLane.scrollWidth, els.flowLane.getBoundingClientRect().width);
    const percent = Math.floor((available / Math.max(content, 1)) * 100);
    setZoom(percent, true);
  }

  function renderAll() {
    applyTheme();
    renderDirection();
    renderPlan();
    renderFlow();
    renderAddMenu();
    renderDrawer();
    applyZoom();
  }

  document.addEventListener("click", event => {
    const zoomButton = event.target.closest("[data-zoom]");
    if (zoomButton) {
      if (zoomButton.dataset.zoom === "in") setZoom(state.zoom + 10, true);
      else if (zoomButton.dataset.zoom === "out") setZoom(state.zoom - 10, true);
      else if (zoomButton.dataset.zoom === "fit") fitCanvas();
      return;
    }

    const drawerAction = event.target.closest("[data-drawer-action]");
    if (drawerAction) {
      if (drawerAction.disabled) return;
      const action = drawerAction.dataset.drawerAction;
      if (action === "close" || action === "cancel") closeDrawer();
      else if (action === "save") saveDrawer();
      else if (action === "delete") {
        const nodeId = state.drawer.nodeId;
        closeDrawer();
        deleteNodeById(nodeId);
      } else if (action === "normalize") openPromptReview();
      else if (action === "adopt-prompt") adoptPrompt();
      else if (action === "keep-prompt") keepPrompt();
      else if (action === "regenerate-prompt") regeneratePrompt();
      else if (action === "undo-prompt") undoPrompt();
      else if (action === "add-branch") {
        const branches = state.drawer.draft.branches || [];
        if (branches.length < 6) {
          branches.push({ label: `分支 ${LETTERS[branches.length] || branches.length + 1}`, condition: "请补充进入条件" });
          renderDrawer();
        }
      } else if (action === "remove-branch") {
        const branches = state.drawer.draft.branches || [];
        const index = Number(drawerAction.dataset.branchIndex);
        if (branches.length > 2 && Number.isInteger(index)) {
          branches.splice(index, 1);
          renderDrawer();
        }
      }
      return;
    }

    const drawerKind = event.target.closest("[data-drawer-kind]");
    if (drawerKind) {
      if (!drawerKind.disabled) switchDrawerKind(drawerKind.dataset.drawerKind);
      return;
    }

    const addKind = event.target.closest("[data-add-kind]");
    if (addKind) {
      insertNodeAfter(state.addMenu.anchorId, addKind.dataset.addKind);
      return;
    }

    const addMenuClose = event.target.closest("[data-add-menu-close]");
    if (addMenuClose || event.target === els.addMenuScrim) {
      closeAddMenu();
      return;
    }

    const insertButton = event.target.closest("[data-insert-after]");
    if (insertButton) {
      openAddMenu(insertButton.dataset.insertAfter);
      return;
    }

    const directionButton = event.target.closest("[data-direction]");
    if (directionButton) {
      switchDirection(directionButton.dataset.direction);
      return;
    }

    const normalizeButton = event.target.closest("[data-normalize-node]");
    if (normalizeButton) {
      openDrawer(normalizeButton.dataset.normalizeNode, { normalizePrompt: true });
      return;
    }

    const deleteButton = event.target.closest("[data-delete-node]");
    if (deleteButton) {
      deleteNodeById(deleteButton.dataset.deleteNode);
      return;
    }

    const nodeCard = event.target.closest("[data-node-id]");
    if (nodeCard) {
      openDrawer(nodeCard.dataset.nodeId);
      return;
    }

    if (event.target === els.drawerScrim) {
      closeDrawer();
      return;
    }

    const actionButton = event.target.closest("[data-action]");
    if (!actionButton || actionButton.disabled) {
      const nav = event.target.closest("[data-nav]");
      if (nav && nav.dataset.nav === "records") showToast("设计演示聚焦编排；派发记录保持现有页面。");
      return;
    }
    const action = actionButton.dataset.action;
    if (action === "generate") openGenerateModal();
    else if (action === "manual-draft") manualDraft();
    else if (action === "retry-generate") generateDraft(currentDraft().nodeLimit || "standard");
    else if (action === "open-cli-settings") showToast("演示：实际产品应跳到 CLI 设置，不会自动选择未验证执行器。");
  });

  document.addEventListener("input", event => {
    const branchField = event.target.closest("[data-branch-field]");
    if (branchField && state.drawer.open && state.drawer.draft) {
      const index = Number(branchField.dataset.branchIndex);
      const branch = state.drawer.draft.branches?.[index];
      if (branch) branch[branchField.dataset.branchField] = branchField.value;
      return;
    }
    const control = event.target.closest("[data-drawer-field]");
    if (!control || !state.drawer.open || !state.drawer.draft) return;
    if (control.dataset.drawerField === "depends") return;
    if (control.type === "checkbox") syncDrawerDraft(control.dataset.drawerField, control.checked);
    else syncDrawerDraft(control.dataset.drawerField, control.value);
  });

  document.addEventListener("change", event => {
    const control = event.target.closest("[data-drawer-field]");
    if (!control || !state.drawer.open || !state.drawer.draft || isLocked(currentDraft())) return;
    const field = control.dataset.drawerField;
    if (field === "depends") {
      state.drawer.draft.depends = [...control.selectedOptions].map(option => option.value).filter(Boolean);
      return;
    }
    if (field === "cli" || field === "model") {
      if (field === "cli") {
        state.drawer.draft.cli = control.value;
        state.drawer.draft.model = modelOptionsFor(control.value)[0];
      } else {
        state.drawer.draft.model = control.value;
      }
      state.drawer.draft.effort = "";
      renderDrawer();
      return;
    }
    if (field === "reviewMode") {
      state.drawer.draft.reviewMode = control.value;
      renderDrawer();
      return;
    }
    if (field === "reviewerCli") {
      state.drawer.draft.reviewerCli = control.value;
      state.drawer.draft.reviewerModel = modelOptionsFor(control.value)[0];
      renderDrawer();
      return;
    }
    if (field === "mergeMode") {
      state.drawer.draft.mergeMode = control.value;
      if (control.value === "本地规则汇总") {
        state.drawer.draft.cli = "—";
        state.drawer.draft.model = "—";
      } else {
        if (!CLI_OPTIONS.includes(state.drawer.draft.cli)) state.drawer.draft.cli = "Codex";
        state.drawer.draft.model = modelOptionsFor(state.drawer.draft.cli)[0];
      }
      state.drawer.draft.effort = "";
      renderDrawer();
      return;
    }
    if (control.type === "checkbox") syncDrawerDraft(field, control.checked);
    else syncDrawerDraft(field, control.value);
  });

  document.addEventListener("keydown", event => {
    if (event.key === "Enter" || event.key === " ") {
      const card = event.target.closest?.("[data-node-id]");
      if (card && !event.target.closest("button, input, select, textarea")) {
        event.preventDefault();
        openDrawer(card.dataset.nodeId);
        return;
      }
    }
    if (event.key !== "Escape") return;
    if (state.drawer.open) {
      if (state.drawer.promptReview) {
        state.drawer.promptReview = null;
        renderDrawer();
        showToast("已关闭候选对照，原稿未改变。");
      } else {
        closeDrawer();
      }
      return;
    }
    if (state.addMenu.open) {
      closeAddMenu();
      return;
    }
    if (els.generateModal.open) return;
  });

  els.themeBtn.addEventListener("click", () => {
    state.theme = state.theme === "dark" ? "light" : "dark";
    applyTheme();
  });

  els.generateBtn.addEventListener("click", openGenerateModal);
  els.saveBtn.addEventListener("click", () => {
    if (els.saveBtn.disabled) return;
    showToast("草稿已保存（演示）；仍未确认，也未创建运行。");
  });
  els.confirmBtn.addEventListener("click", confirmPlan);
  els.startBtn.addEventListener("click", startRun);
  els.consent.addEventListener("change", () => {
    const draft = currentDraft();
    if (draft.phase !== "confirmed" || isLocked(draft)) return;
    draft.consent = els.consent.checked;
    renderPlan();
  });

  els.generateForm.addEventListener("submit", event => {
    if (event.submitter?.value !== "default") return;
    event.preventDefault();
    const limit = els.nodeLimit.value || "standard";
    els.generateModal.close();
    generateDraft(limit);
  });

  window.addEventListener("resize", () => {
    positionAddMenu();
  });

  renderAll();
})();
