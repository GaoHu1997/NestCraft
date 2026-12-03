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

  const CLI_MODELS = {
    "Codex": ["Codex 默认（已登记）", "Codex 长上下文（已登记）", "GPT-5.2 Codex（已登记）"],
    "Claude": ["Claude Sonnet（已登记）", "Claude Opus（已登记）"],
    "Grok": ["Grok Code（已登记）"],
    "栖造 runtime": ["平台默认（已登记）", "平台长上下文（已登记）"],
  };
  const CLI_OPTIONS = Object.keys(CLI_MODELS);
  const PERMISSIONS = ["只读", "工作区写入", "完全访问"];
  const KIND_LABEL = { execution: "执行节点", system: "系统步骤", human: "人工门" };
  const KIND_ICON = { execution: "AI", system: "SYS", human: "人" };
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

  const clone = value => JSON.parse(JSON.stringify(value));

  function reversePreset(limit = "standard") {
    const nodes = [
      {
        id: "freeze",
        kind: "system",
        title: "冻结源码清单",
        desc: "按项目权限固定路径、排除规则与快照版本；后续节点只读此清单。",
        cli: "—",
        model: "本地规则",
        permission: "只读",
        depends: [],
        prompt: "读取项目元数据、.gitignore 与路径权限，生成冻结源码清单；排除 docs、测试夹具、二进制和未授权路径。只输出清单与排除原因。",
        rationale: "本地系统步骤，不经过模型；先冻结范围，避免后续分片越界。",
      },
      {
        id: "map",
        kind: "execution",
        title: "生成模块地图",
        desc: "按目录、入口和依赖建立业务域分组；只读清单，不改文件。",
        cli: "Codex",
        model: "Codex 默认（已登记）",
        permission: "只读",
        depends: ["freeze"],
        prompt: "调研 `src-tauri` 与 `src` 的目录、入口和依赖关系，按业务域整理模块地图。只做调研，不改文件；保留原始路径，列出证据路径和不确定项。",
        rationale: "主要负责仓库结构与依赖阅读，选择 Codex 默认模型；当前不需要长上下文。",
        spec: {
          goal: "只读调研 `src-tauri` 与 `src` 的目录、入口和依赖关系，产出业务域分组候选；本节点不修改文件。",
          input: "冻结源码清单、允许读取的目录元数据、入口与依赖证据。",
          rules: [
            "按业务域分组，不按文件数量拆节点。",
            "保留 `src-tauri`、`src` 等原始路径，只引用冻结清单内的证据。",
            "明确区分事实、推断和未知项。",
          ],
          forbidden: [
            "不得修改任何文件或生成正式需求。",
            "不得把“调研”改成“修改”，也不得扩大源码范围。",
          ],
          output: "业务域候选表：名称、证据路径、入口／依赖摘要、未知项。",
          done: "每个业务域至少有一条清单内证据；未覆盖路径写明原因。",
        },
      },
      {
        id: "shard-space",
        kind: "execution",
        title: "并行分片 A · 项目空间",
        desc: "调查项目、空间、元数据与文件定位；与分片 B 同时执行，不改文件。",
        cli: "Codex",
        model: "Codex 默认（已登记）",
        permission: "只读",
        depends: ["map"],
        parallelGroup: "reverse-shards",
        branch: "A",
        prompt: "并行分析分片 A：调研项目、空间、元数据与文件定位相关目录；只读，不修改。保留 `src-tauri` 路径，输出证据路径、候选能力与未知项。",
        rationale: "分片 A 聚焦项目空间；与分片 B 独立，可并行缩短读取时间。",
        spec: {
          goal: "只读调研项目、空间、元数据与文件定位相关实现，产出候选能力和证据路径。",
          input: "模块地图、冻结源码清单中属于项目空间范围的只读文件。",
          rules: [
            "只处理分片 A 的路径范围。",
            "保留原路径、命令、错误码与版本号。",
            "事实与推断分开记录。",
          ],
          forbidden: [
            "不得读取分片 B 的专属范围。",
            "不得修改文件或补写缺失证据。",
          ],
          output: "候选能力、场景、证据路径、未知项的紧凑清单。",
          done: "分片范围内关键入口与数据流有证据，未知项可定位。",
        },
      },
      {
        id: "shard-orchestration",
        kind: "execution",
        title: "并行分片 B · 任务编排",
        desc: "调查任务、编排、运行与执行账本；与分片 A 同时执行，不改文件。",
        cli: "Codex",
        model: "Codex 默认（已登记）",
        permission: "只读",
        depends: ["map"],
        parallelGroup: "reverse-shards",
        branch: "B",
        prompt: "并行分析分片 B：调研任务、编排、运行、派发与执行账本相关目录；只读，不修改。保留 `src-tauri` 路径，输出证据路径、候选能力与未知项。",
        rationale: "分片 B 聚焦任务与执行；与分片 A 无重复读取，适合并行。",
        spec: {
          goal: "只读调研任务、编排、运行、派发与执行账本相关实现，产出候选能力和证据路径。",
          input: "模块地图、冻结源码清单中属于任务编排范围的只读文件。",
          rules: [
            "只处理分片 B 的路径范围。",
            "保留原路径、命令、错误码与版本号。",
            "事实与推断分开记录。",
          ],
          forbidden: [
            "不得读取分片 A 的专属范围。",
            "不得修改文件或启动任何任务。",
          ],
          output: "候选能力、场景、证据路径、未知项的紧凑清单。",
          done: "分片范围内关键入口与数据流有证据，未知项可定位。",
        },
      },
      {
        id: "merge",
        kind: "execution",
        title: "合并业务能力与场景",
        desc: "等待全部分片完成，去重、对齐证据并标出冲突；不补齐无证据结论。",
        cli: "Codex",
        model: "Codex 长上下文（已登记）",
        permission: "只读",
        depends: ["shard-space", "shard-orchestration"],
        prompt: "等待全部分片完成，合并业务能力与场景；按证据去重，保留冲突和未知项。只读，不修改文件，不补造无证据事实。",
        rationale: "需要同时持有全部分片摘要，选择 Codex 长上下文模型；覆盖不足时保留未知。",
        spec: {
          goal: "等待全部分片完成，合并业务能力与场景候选，去重并按证据对齐。",
          input: "全部分片的候选能力、场景、证据路径和未知项。",
          rules: [
            "先等待全部分片完成，不提前合并。",
            "冲突保留双方证据，不自行选边。",
            "候选按业务成果聚合，不按文件机械拼接。",
          ],
          forbidden: [
            "不得补齐无证据结论或生成正式需求。",
            "不得修改源码，也不得把未知项写成已知。",
          ],
          output: "合并后的业务能力、场景、证据矩阵、冲突与未知项。",
          done: "每项候选可回溯到分片证据；冲突和未覆盖范围明确。",
        },
      },
      {
        id: "verify",
        kind: "execution",
        title: "校验覆盖与证据",
        desc: "对照冻结清单检查覆盖与证据路径；发现缺口只报告，不自动补齐。",
        cli: "Codex",
        model: "Codex 默认（已登记）",
        permission: "只读",
        depends: ["merge"],
        prompt: "对照冻结源码清单校验本次候选的覆盖与证据，检查路径、行段和未知项。发现缺口只报告，不补齐、不改文件。",
        rationale: "校验以规则核对为主，使用 Codex 默认模型；仍需人工终审。",
        spec: {
          goal: "对照冻结清单校验候选覆盖、证据路径和未知项，输出可复核的缺口清单。",
          input: "合并后的候选、冻结源码清单、全部分片证据。",
          rules: [
            "逐项核对证据路径与冻结版本。",
            "覆盖不足必须显式列出。",
            "只报告，不通过生成补齐。",
          ],
          forbidden: [
            "不得修改候选事实或源码。",
            "不得把“未读取”写成“未实现”。",
          ],
          output: "通过项、缺口项、冲突项及对应证据路径。",
          done: "每项候选都有覆盖结论；所有缺口和未知项有明确去向。",
        },
      },
      {
        id: "review",
        kind: "human",
        title: "人工审核候选",
        desc: "由用户核对范围、排除、证据和未知项；审核前不接纳、不执行后续任务。",
        cli: "—",
        model: "—",
        permission: "人工确认",
        depends: ["verify"],
        prompt: "核对冻结范围、排除项、证据路径、冲突和未知项；仅在你的明确确认后接纳候选。",
        rationale: "最后一道人工门，防止 AI 自动接纳或扩权。",
      },
    ];

    if (limit === "minimal") {
      const kept = nodes.filter(node => !node.parallelGroup);
      const merge = kept.find(node => node.id === "merge");
      merge.title = "合并模块地图与未知项";
      merge.desc = "基于模块地图合并业务域与未知项；不补齐无证据结论。";
      merge.depends = ["map"];
      merge.model = "Codex 默认（已登记）";
      merge.prompt = "基于模块地图合并业务域、证据和未知项；只读，不修改文件，不补造无证据事实。";
      merge.spec.goal = "基于模块地图合并业务域、证据和未知项，输出可审核候选。";
      merge.spec.input = "模块地图、清单内证据和未知项。";
      merge.spec.rules = ["保留证据路径与未知项。", "冲突不自行选边。", "按业务成果聚合。"];
      return kept;
    }

    if (limit === "deep") {
      const extra = [
        {
          id: "shard-knowledge",
          kind: "execution",
          title: "并行分片 C · 知识与模型",
          desc: "调查知识库、模型与上下文能力；与其它分片同时执行，只读。",
          cli: "Claude",
          model: "Claude Sonnet（已登记）",
          permission: "只读",
          depends: ["map"],
          parallelGroup: "reverse-shards",
          branch: "C",
          prompt: "并行分析分片 C：调研知识库、模型与上下文相关目录；只读，不修改。保留原文路径与配置键，输出证据、候选能力与未知项。",
          rationale: "知识库与模型配置文本较多，选择 Claude Sonnet 做结构化归纳；仍限定只读范围。",
          spec: {
            goal: "只读调研知识库、模型与上下文相关实现，输出候选能力与证据。",
            input: "模块地图和冻结清单中属于知识与模型范围的只读文件。",
            rules: ["只处理分片 C。", "保留配置键、路径和版本号。", "事实与推断分开。"],
            forbidden: ["不得读取私有资料或未授权路径。", "不得修改配置或提示词。"],
            output: "候选能力、证据、未知项的紧凑清单。",
            done: "关键入口、配置边界和数据流有证据；未知项可定位。",
          },
        },
        {
          id: "shard-session",
          kind: "execution",
          title: "并行分片 D · 会话与运行",
          desc: "调查会话、CLI、运行事件与归档；与其它分片同时执行，只读。",
          cli: "Grok",
          model: "Grok Code（已登记）",
          permission: "只读",
          depends: ["map"],
          parallelGroup: "reverse-shards",
          branch: "D",
          prompt: "并行分析分片 D：调研会话、CLI、运行事件与归档相关目录；只读，不修改。保留事件名、状态码和路径，输出证据与未知项。",
          rationale: "会话与运行链路事件较多，选择 Grok Code 做快速事件梳理；仅限只读。",
          spec: {
            goal: "只读调研会话、CLI、运行事件与归档相关实现，输出候选能力与证据。",
            input: "模块地图和冻结清单中属于会话与运行范围的只读文件。",
            rules: ["只处理分片 D。", "保留事件名、状态码与路径。", "事实与推断分开。"],
            forbidden: ["不得创建会话、启动 CLI 或重放运行。", "不得修改任何文件。"],
            output: "候选能力、事件链、证据和未知项。",
            done: "关键事件链有证据，失败与未知状态不被伪造成成功。",
          },
        },
      ];
      const mergeIndex = nodes.findIndex(node => node.id === "merge");
      nodes.splice(mergeIndex, 0, ...extra.map(clone));
      const merge = nodes.find(node => node.id === "merge");
      merge.depends = nodes.filter(node => node.parallelGroup).map(node => node.id);
      merge.title = "合并四路业务能力与场景";
      merge.prompt = "等待四路分片全部完成，合并业务能力与场景；按证据去重，保留冲突和未知项。只读，不修改文件，不补造无证据事实。";
      merge.spec.goal = "等待四路分片完成，合并业务能力与场景，去重并按证据对齐。";
      merge.spec.input = "四路分片的候选能力、场景、证据路径和未知项。";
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
        cli: "—",
        model: "本地规则",
        permission: "只读",
        depends: [],
        prompt: "冻结本次 Story、验收标准、依赖与排除范围，生成只读需求快照；不启动任务。",
        rationale: "先冻结范围，后续执行和验证共用同一份输入。",
      },
      {
        id: "f-implement",
        kind: "execution",
        title: "实现已确认范围",
        desc: "按冻结需求修改工作区并记录改动；不扩展验收范围。",
        cli: "Codex",
        model: "Codex 默认（已登记）",
        permission: "工作区写入",
        depends: ["f-snapshot"],
        prompt: "按冻结需求与验收标准实现本次范围，记录改动和验证入口。不要修改范围外文件，不更新未授权需求。",
        rationale: "编码与跨文件修改为主，选择 Codex 默认模型；写入权仅限工作区。",
        spec: {
          goal: "按冻结需求实现本次范围，保持改动最小并能对应验收标准。",
          input: "冻结 Story、验收标准、依赖、允许修改的文件范围。",
          rules: ["每项改动可对应验收标准。", "保留既有授权和排除范围。", "记录验证入口。"],
          forbidden: ["不得修改范围外文件。", "不得把“已实现”写成“已验收”。"],
          output: "改动摘要、文件清单、验证命令与未完成项。",
          done: "范围内实现完成，验证入口可执行，未验项明确。",
        },
      },
      {
        id: "f-verify",
        kind: "execution",
        title: "运行验证与回归",
        desc: "执行已登记的构建、测试与适用回归；失败保留原始结果。",
        cli: "Codex",
        model: "Codex 默认（已登记）",
        permission: "只读",
        depends: ["f-implement"],
        prompt: "运行已登记的构建、测试和适用回归，核对验收标准。失败保留原始输出，不把未执行项写成通过。",
        rationale: "验证需要读取改动并执行命令，选择 Codex 默认模型；不修改源码。",
        spec: {
          goal: "执行适用验证并逐项报告结果，不以构建成功替代业务验收。",
          input: "改动摘要、验证命令、验收标准和环境限制。",
          rules: ["记录实际命令与退出状态。", "失败和未执行分开。", "保留可复核输出。"],
          forbidden: ["不得修改测试迎合结果。", "不得宣称未运行的验证已通过。"],
          output: "逐项验证结果、失败原因、未验项和证据位置。",
          done: "每项验收标准有结果或明确未验原因。",
        },
      },
      {
        id: "f-sync",
        kind: "execution",
        title: "同步文档与状态",
        desc: "同步需求、设计、验证记录与状态；不擅自升级验收结论。",
        cli: "Claude",
        model: "Claude Sonnet（已登记）",
        permission: "工作区写入",
        depends: ["f-verify"],
        prompt: "同步需求、设计、验证记录与状态；保留未验项和用户验收边界，不擅自升级完成状态。",
        rationale: "文档整理与一致性核对为主，选择 Claude Sonnet；写权限限于已授权文档。",
        spec: {
          goal: "同步本次实现涉及的需求、设计与验证记录，保持事实一致。",
          input: "实现结果、验证输出、现有需求和设计文档。",
          rules: ["事实与计划分开。", "未验项保留。", "用户验收与自动验证分开。"],
          forbidden: ["不得改写实际结果或删除历史证据。", "不得把待验收写成已完成。"],
          output: "同步文件清单、状态变化、剩余风险。",
          done: "相关文档与验证结果一致，遗留项有归属。",
        },
      },
      {
        id: "f-review",
        kind: "human",
        title: "人工验收",
        desc: "由用户核对实际结果与视觉；确认前不标记完成、不发布。",
        cli: "—",
        model: "—",
        permission: "人工确认",
        depends: ["f-sync"],
        prompt: "核对实际结果、验收标准、视觉与遗留项；仅在明确确认后标记完成。",
        rationale: "最终业务验收必须由用户确认。",
      },
    ];

    if (limit === "minimal") {
      const kept = nodes.filter(node => node.id !== "f-sync");
      const review = kept.find(node => node.id === "f-review");
      review.depends = ["f-verify"];
      return kept;
    }

    if (limit === "deep") {
      const extra = [
        {
          id: "f-risk",
          kind: "execution",
          title: "风险与回归复核",
          desc: "在文档同步后复核风险、异常路径和关键回归；只报告。",
          cli: "Grok",
          model: "Grok Code（已登记）",
          permission: "只读",
          depends: ["f-sync"],
          prompt: "复核本次改动的风险、异常路径和关键回归，交叉检查验证证据。只报告，不修改源码。",
          rationale: "独立风险复核使用另一 CLI，避免与实现阶段同源盲点；保持只读。",
          spec: {
            goal: "独立复核风险、异常路径与关键回归，确认没有把未验项当成通过。",
            input: "实现摘要、验证结果、同步后的文档。",
            rules: ["使用独立视角。", "检查异常和回退路径。", "证据不足列为缺口。"],
            forbidden: ["不得修改实现或测试。", "不得替代用户验收。"],
            output: "风险清单、证据交叉核对、未关闭项。",
            done: "高风险项有结论或明确转人工。",
          },
        },
        {
          id: "f-doc-check",
          kind: "execution",
          title: "文档一致性复核",
          desc: "复核需求、设计、验证和状态是否互相矛盾；只报告差异。",
          cli: "Claude",
          model: "Claude Sonnet（已登记）",
          permission: "只读",
          depends: ["f-risk"],
          prompt: "复核需求、设计、验证和状态是否一致，列出矛盾与缺失证据。只报告，不直接修改文档。",
          rationale: "长文本一致性核对适合 Claude Sonnet；只读复核，修改仍回到人工决定。",
          spec: {
            goal: "复核需求、设计、验证记录与状态的一致性，列出差异。",
            input: "同步后的文档、验证日志和实现摘要。",
            rules: ["按事实链核对。", "区分缺失和矛盾。", "保留历史记录。"],
            forbidden: ["不得擅自改写文档。", "不得删除未验项。"],
            output: "一致项、矛盾项、缺失项和建议处理入口。",
            done: "所有差异可定位并有处理建议。",
          },
        },
      ];
      const reviewIndex = nodes.findIndex(node => node.id === "f-review");
      nodes.splice(reviewIndex, 0, ...extra.map(clone));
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
      selectedId: nodes.find(node => node.kind === "execution")?.id || nodes[0]?.id || null,
      promptReview: null,
      promptUndos: {},
      consent: false,
      beforeGenerate: null,
      generationTimer: null,
      _staticGenerating: false,
    };
  }

  function makeEmptyDraft(direction, phase = "empty") {
    return {
      direction,
      nodes: [],
      phase,
      origin: "none",
      nodeLimit: "standard",
      selectedId: null,
      promptReview: null,
      promptUndos: {},
      consent: false,
      beforeGenerate: null,
      generationTimer: null,
      _staticGenerating: false,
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
  };

  state.drafts[initialDirection] = makeDraft(initialDirection);
  state.drafts[initialDirection === "reverse" ? "forward" : "reverse"] =
    makeDraft(initialDirection === "reverse" ? "forward" : "reverse");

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
    planStrip: $("#planStrip"),
    planStatus: $("#planStatus"),
    planTitle: $("#planTitle"),
    planMeta: $("#planMeta"),
    flowSummary: $("#flowSummary"),
    zoomLabel: $("#zoomLabel"),
    planHash: $("#planHash"),
    executorSummary: $("#executorSummary"),
    generateBtn: $("#generateBtn"),
    saveBtn: $("#saveBtn"),
    confirmBtn: $("#confirmBtn"),
    flowLane: $("#flowLane"),
    emptyState: $("#emptyState"),
    flowScroll: $("#flowScroll"),
    inspectorContent: $("#inspectorContent"),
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
    toast: $("#toast"),
  };

  const currentDraft = () => state.drafts[state.direction];
  const currentNodes = () => currentDraft().nodes;
  const currentSelectedNode = () => {
    const draft = currentDraft();
    return draft.nodes.find(node => node.id === draft.selectedId) || null;
  };
  const isLocked = draft => state.readonly || draft.phase === "running";
  const modelOptionsFor = cli => CLI_MODELS[cli] || [cli === "—" ? "—" : `${cli} 默认（已登记）`];
  const shortModel = model => String(model || "—").replace("（已登记）", "");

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
      cli: node.cli,
      model: node.model,
      permission: node.permission,
      depends: [...(node.depends || [])].sort(),
      prompt: node.prompt,
      rationale: node.rationale,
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
      if (node.kind !== "execution") continue;
      const key = node.cli || "未选择";
      counts.set(key, (counts.get(key) || 0) + 1);
    }
    const humanCount = draft.nodes.filter(node => node.kind === "human").length;
    if (humanCount) counts.set("人工审核", humanCount);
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
      ? "同一编排器：AI 生成可编辑草稿；你确认后，才按所选 CLI 执行。"
      : "同一编排器：从冻结需求生成可编辑草稿；你确认后，才按所选 CLI 执行。";
    for (const button of els.directionButtons) {
      const active = button.dataset.direction === state.direction;
      button.setAttribute("aria-pressed", String(active));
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

    const humanCount = draft.nodes.filter(node => node.kind === "human").length;
    const parallelCount = draft.nodes.filter(node => node.parallelGroup).length;
    els.flowSummary.textContent = draft.nodes.length
      ? `${draft.nodes.length} 个节点${parallelCount ? ` · ${parallelCount} 个并行分析分片` : ""}${humanCount ? " · 人工审核收尾" : ""}`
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
      const counts = executorCounts(draft);
      const targets = [...counts.keys()].filter(name => name !== "人工审核");
      els.sendTargets.innerHTML = targets.length
        ? targets.map(name => `<span class="send-target">${esc(name)}</span>`).join("")
        : '<span class="send-target">无执行 CLI</span>';
      els.sendSummary.textContent = draft.direction === "reverse"
        ? "只发送本次冻结清单内允许的源码；排除 docs、测试夹具、二进制与未授权路径。"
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

  function nodeCardHTML(node, index, selected) {
    const kind = KIND_LABEL[node.kind] || "执行节点";
    const headLabel = node.kind === "execution" ? "AI 执行" : node.kind === "human" ? "人工门" : "系统步骤";
    const headMeta = node.kind === "execution"
      ? `${node.branch ? `分片 ${node.branch} · ` : ""}${node.cli || "未选择 CLI"} · ${node.permission}`
      : node.kind === "human"
        ? "需要你确认"
        : "本地规则 · 只读";
    const metaTags = node.kind === "execution"
      ? `<span class="node-tag ai">AI 建议</span>
         <span class="node-tag model" title="${esc(node.model)}">${esc(shortModel(node.model))}</span>
         <span class="node-tag readonly">${esc(node.permission)}</span>
         <span class="node-tag">#${index + 1}${esc(node.branch || "")}</span>`
      : node.kind === "human"
        ? '<span class="node-tag human">人工确认</span><span class="node-tag">不可自动代替</span>'
        : '<span class="node-tag system">本地动作</span><span class="node-tag">不调用模型</span>';
    const reason = node.rationale ? esc(node.rationale) : "";
    const reasonLabel = node.kind === "execution" ? "AI 选择" : node.kind === "human" ? "门禁" : "规则";
    return `
      <button class="node-card workflow-node kind-${esc(node.kind)}${selected ? " is-selected" : ""}" type="button" data-node-id="${esc(node.id)}" aria-pressed="${selected}" aria-label="${esc(kind)}：${esc(node.title)}">
        <span class="workflow-node-head"><b>${esc(headLabel)}</b><small>${esc(headMeta)}</small></span>
        <span class="workflow-node-body">
          <span class="workflow-node-title">${esc(node.title)}</span>
          <span class="workflow-node-summary">${esc(node.desc)}</span>
          <span class="workflow-node-meta">${metaTags}</span>
          ${reason ? `<span class="workflow-node-decision"><b>${esc(reasonLabel)}</b> · ${reason}</span>` : ""}
        </span>
      </button>`;
  }

  function endLabel(draft) {
    if (draft.phase === "running") return "运行已创建（演示）";
    if (draft.phase === "confirmed") return "待确认源码发送";
    if (draft.phase === "modified") return "有修改，重新确认后继续";
    return "草稿结束 · 等待确认";
  }

  function branchBlockHTML(group, draft) {
    const count = group.length;
    return `
      <div class="parallel-frame" style="--branch-count:${count}" aria-label="并行分析分片">
        <span class="branch-stem top" aria-hidden="true"></span>
        <span class="parallel-label"><b>并行分片</b>${count} 路 · 全部完成后合并</span>
        <div class="parallel-grid">
          ${group.map(({ node, index }) => `
            <div class="branch-column">
              ${nodeCardHTML(node, index, draft.selectedId === node.id)}
            </div>`).join("")}
        </div>
        <span class="branch-stem bottom" aria-hidden="true"></span>
      </div>`;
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

    const parts = [];
    items.forEach((item, itemIndex) => {
      const first = itemIndex === 0;
      if (item.type === "branch") {
        parts.push(branchBlockHTML(item.group, draft));
      } else {
        parts.push(`
          <div class="workflow-node-wrap${first ? " is-start" : ""}">
            ${nodeCardHTML(item.node, item.index, draft.selectedId === item.node.id)}
          </div>`);
      }
      if (itemIndex < items.length - 1) {
        const canInsert = item.type === "node" && item.node.kind !== "human";
        parts.push(`
          <div class="flow-link${canInsert ? "" : " is-plain"}">
            ${canInsert ? `<button class="flow-insert" type="button" data-insert-after="${esc(item.node.id)}" aria-label="在“${esc(item.node.title)}”之后添加节点" title="在此后添加节点">＋</button>` : ""}
          </div>`);
      }
    });
    parts.push(`
      <div class="flow-link is-plain"></div>
      <div class="workflow-end">
        <span class="workflow-end-dot" aria-hidden="true"></span>
        <b>草稿结束</b>
        <small>${esc(endLabel(draft))}</small>
      </div>`);
    els.flowLane.innerHTML = parts.join("");
  }

  function generationEmptyHTML() {
    return `
      <div class="empty-mark loading-mark" aria-hidden="true"><span class="spinner-ring"></span></div>
      <h2>AI 正在评估 CLI、模型与分片</h2>
      <p>只分析项目元数据和源码清单；不会读取源码正文、不会创建运行。</p>
      <div class="generation-steps" aria-label="生成进度">
        <div class="generation-step done"><i></i>读取项目能力与已登记 CLI</div>
        <div class="generation-step on"><i></i>评估业务域与并行分片</div>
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
        <p>它只读取项目元数据和源码清单，选择已安装的 CLI／模型并拆节点。你可以修改任何一项，确认后才执行。</p>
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

  function tagsHTML(node) {
    const kindClass = node.kind === "human" ? "human" : node.kind === "system" ? "system" : "ai";
    const parts = [`<span class="node-tag ${kindClass}">${esc(KIND_LABEL[node.kind])}</span>`];
    if (node.kind === "execution") {
      parts.push(`<span class="node-tag cli">${esc(node.cli)}</span>`);
      parts.push(`<span class="node-tag model">${esc(shortModel(node.model))}</span>`);
    }
    if (node.parallelGroup) parts.push('<span class="node-tag">并行分片</span>');
    parts.push(`<span class="node-tag">${(node.depends || []).length} 个前置</span>`);
    return parts.join("");
  }

  function promptReviewHTML(node, review) {
    return `
      <div class="prompt-review" aria-label="提示词原稿与候选">
        <div class="prompt-review-head">
          <b>提示词候选</b>
          <span>候选 v${review.round} · 未采用</span>
        </div>
        <div class="prompt-panes">
          <div class="prompt-pane">
            <span>原稿</span>
            <p>${esc(review.original || "（空）")}</p>
          </div>
          <div class="prompt-pane candidate">
            <span>候选 · 保留路径、数字、否定与范围</span>
            <p>${esc(review.candidate)}</p>
          </div>
        </div>
        <div class="prompt-review-actions">
          <button class="btn primary small" type="button" data-action="adopt-prompt">采用候选</button>
          <button class="btn small" type="button" data-action="keep-prompt">保留原稿</button>
          <button class="btn ghost small" type="button" data-action="regenerate-prompt">再整理一次</button>
        </div>
      </div>`;
  }

  function renderInspector() {
    const draft = currentDraft();
    const locked = isLocked(draft);
    const node = currentSelectedNode();
    if (!node) {
      els.inspectorContent.innerHTML = `
        <div class="inspector-head">
          <h2>节点属性</h2>
          <p>选择左侧节点查看可修改项</p>
        </div>
        <div class="inspector-scroll">
          <div class="readonly-note">${draft.nodes.length ? "尚未选择节点。" : "当前还没有编排草稿。"}</div>
        </div>
        <div class="inspector-footer">节点属性只影响草稿，不会自动执行。</div>`;
      return;
    }

    const isExecution = node.kind === "execution";
    const promptReview = draft.promptReview?.nodeId === node.id ? draft.promptReview : null;
    const undo = draft.promptUndos[node.id];
    const promptDisabled = locked || node.kind === "system" || Boolean(promptReview);
    const deleteDisabled = locked || draft.nodes.length <= 1;
    const nameLabel = node.kind === "execution" ? "提示词" : node.kind === "human" ? "人工核对要求" : "系统步骤说明";
    const normalizeLabel = node.prompt.trim() ? "规范提示词" : "生成提示词";
    const modelOptions = modelOptionsFor(node.cli, node.model);
    if (!modelOptions.includes(node.model)) modelOptions.push(node.model);
    const permissionOptions = [...new Set([node.permission, ...PERMISSIONS, "人工确认"])];
    const dependencyOptions = draft.nodes
      .filter(item => item.id !== node.id)
      .map(item => `<option value="${esc(item.id)}" ${(node.depends || []).includes(item.id) ? "selected" : ""}>${esc(item.title)}</option>`)
      .join("");

    els.inspectorContent.innerHTML = `
      <div class="inspector-head">
        <div class="inspector-head-row">
          <div>
            <h2 id="inspectorTitle">${esc(node.title)}</h2>
            <p>${esc(KIND_LABEL[node.kind])} · 修改只会更新草稿</p>
          </div>
          <button class="btn small" type="button" data-action="add-node" ${locked ? "disabled" : ""}>＋ 节点</button>
        </div>
        <div class="inspector-tags">${tagsHTML(node)}</div>
      </div>
      <div class="inspector-scroll">
        ${locked ? '<div class="readonly-note">当前计划已创建运行或为只读，节点属性不可修改。</div>' : ""}
        <div class="field">
          <label for="nodeName">节点名称</label>
          <input id="nodeName" data-field="title" value="${esc(node.title)}" ${locked ? "disabled" : ""}>
        </div>
        <div class="field-row">
          <div class="field">
            <label for="nodeKind">节点类型</label>
            <select id="nodeKind" data-field="kind" ${locked ? "disabled" : ""}>
              ${Object.entries(KIND_LABEL).map(([value, label]) => `<option value="${value}" ${node.kind === value ? "selected" : ""}>${label}</option>`).join("")}
            </select>
          </div>
          <div class="field">
            <label for="nodePermission">权限</label>
            <select id="nodePermission" data-field="permission" ${locked || !isExecution ? "disabled" : ""}>
              ${permissionOptions.map(value => `<option value="${esc(value)}" ${node.permission === value ? "selected" : ""}>${esc(value)}</option>`).join("")}
            </select>
          </div>
        </div>
        <div class="field-row">
          <div class="field">
            <label for="nodeCli">CLI</label>
            <select id="nodeCli" data-field="cli" ${locked || !isExecution ? "disabled" : ""}>
              ${isExecution ? CLI_OPTIONS.map(value => `<option value="${esc(value)}" ${node.cli === value ? "selected" : ""}>${esc(value)}</option>`).join("") : `<option>${esc(node.cli)}</option>`}
            </select>
          </div>
          <div class="field">
            <label for="nodeModel">模型</label>
            <select id="nodeModel" data-field="model" ${locked || !isExecution ? "disabled" : ""}>
              ${modelOptions.map(value => `<option value="${esc(value)}" ${node.model === value ? "selected" : ""}>${esc(value)}</option>`).join("")}
            </select>
          </div>
        </div>
        <div class="field">
          <label for="nodeDepends">前置节点</label>
          <select id="nodeDepends" data-field="depends" multiple ${locked ? "disabled" : ""}>
            ${dependencyOptions || '<option value="" disabled>没有可选前置节点</option>'}
          </select>
          <small>可多选。合并节点会等待全部前置完成。</small>
        </div>
        <div class="field">
          <div class="prompt-label">
            <label for="nodePrompt">${esc(nameLabel)}</label>
            ${isExecution ? `<button class="normalize-btn" type="button" data-action="normalize-prompt" ${locked || promptReview ? "disabled" : ""}>${esc(normalizeLabel)}</button>` : ""}
          </div>
          <textarea id="nodePrompt" class="prompt-area" data-field="prompt" ${promptDisabled ? "disabled" : ""}>${esc(node.prompt)}</textarea>
          <small>${isExecution
            ? "规范只生成候选，不直接覆盖原稿。采用前请核对否定、范围、顺序与技术字面量。"
            : node.kind === "human"
              ? "人工门不发送提示词；这里只记录核对要求。"
              : "系统步骤不发送提示词，也不会读取源码正文。"}</small>
        </div>
        ${promptReview ? promptReviewHTML(node, promptReview) : ""}
        ${undo && !promptReview ? `
          <div class="callout info">
            <b>已采用整理候选</b>
            <p>原稿只保留在本页内存；刷新或离开演示后恢复为合成样例。</p>
            <button class="inline-action" type="button" data-action="undo-prompt">撤销本次规范</button>
          </div>` : ""}
        ${isExecution ? `
          <div class="field">
            <label for="nodeReason">AI 选择理由</label>
            <textarea id="nodeReason" data-field="rationale" ${locked ? "disabled" : ""}>${esc(node.rationale || "")}</textarea>
            <small>你可以修改理由，也可以直接换 CLI、模型或权限。</small>
          </div>` : `
          <div class="callout">
            <b>${node.kind === "human" ? "人工门" : "系统步骤"}</b>
            <p>${node.kind === "human" ? "必须由你确认，AI 不得自动代替。" : "由本地规则执行，不进入模型工具循环。"}</p>
          </div>`}
        <div class="callout info">
          <b>这里是可编辑草稿</b>
          <p>任何修改都会让原确认失效。保存不会确认，确认也不会启动；源码发送仍需单独勾选。</p>
        </div>
      </div>
      <div class="inspector-footer">
        <div class="node-actions">
          <button class="btn small danger-outline" type="button" data-action="delete-node" ${deleteDisabled ? "disabled" : ""}>删除节点</button>
          <button class="btn small" type="button" data-action="add-node" ${locked ? "disabled" : ""}>添加节点</button>
        </div>
        <div style="margin-top:6px">节点 ID：${esc(node.id)} · 前置 ${node.depends?.length || 0} 个</div>
      </div>`;
  }

  function renderAll() {
    applyTheme();
    renderDirection();
    renderPlan();
    renderFlow();
    renderInspector();
    applyZoom();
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

  function markModified() {
    const draft = currentDraft();
    if (isLocked(draft)) return;
    draft.phase = "modified";
    draft.consent = false;
    draft.promptReview = null;
  }

  function updateNode(node, field, value) {
    if (!node || isLocked(currentDraft())) return;
    if (field === "depends") {
      node.depends = [...value];
    } else {
      node[field] = value;
    }
    draftPromptUndoClear(node.id);
    markModified();
  }

  function draftPromptUndoClear(nodeId) {
    const draft = currentDraft();
    delete draft.promptUndos[nodeId];
  }

  function structuralPrompt(node) {
    const spec = node.spec || {
      goal: `完成“${node.title}”对应的只读分析，并把结果整理成可审核候选。`,
      input: "冻结范围、允许读取的证据和当前节点目标。",
      rules: [
        "保留原稿中的路径、命令、URL、数字、版本号和技术标识。",
        "事实、推断和未知项分开记录。",
        "范围不清楚时保留待确认，不自行扩大授权。",
      ],
      forbidden: [
        "不得修改文件、启动任务或越过当前权限。",
        "不得把调研写成修改，也不得把未知写成已知。",
      ],
      output: "目标结果、证据路径、未知项和建议下一步。",
      done: "结果可回溯到允许证据；未完成项和待确认项明确。",
    };
    const rules = [...(spec.rules || [])];
    rules.push("原稿中的路径、命令、URL、数字、版本号和否定条件逐字保留，不得改写授权强度。");
    const lines = [
      `目标：${spec.goal}`,
      `输入：${spec.input}`,
      "必须遵守：",
      ...rules.map((rule, index) => `${index + 1}. ${rule}`),
      "禁止事项：",
      ...(spec.forbidden || []).map((rule, index) => `${index + 1}. ${rule}`),
      `输出格式：${spec.output}`,
      `完成判定：${spec.done}`,
    ];
    if (node.prompt.trim()) {
      lines.push("原稿补充（逐字保留；若与上述冲突，以原稿为准）：", node.prompt.trim());
    }
    return lines.join("\n");
  }

  function openPromptReview() {
    const draft = currentDraft();
    const node = currentSelectedNode();
    if (!node || node.kind !== "execution" || isLocked(draft)) return;
    draft.promptReview = {
      nodeId: node.id,
      original: node.prompt,
      candidate: structuralPrompt(node),
      round: 1,
    };
    renderInspector();
  }

  function adoptPrompt() {
    const draft = currentDraft();
    const node = currentSelectedNode();
    const review = draft.promptReview;
    if (!node || !review || review.nodeId !== node.id || isLocked(draft)) return;
    draft.promptUndos[node.id] = { prompt: node.prompt, rationale: node.rationale };
    node.prompt = review.candidate;
    draft.promptReview = null;
    markModified();
    renderAll();
    showToast("已采用候选并标记草稿修改；可撤销本次规范。");
  }

  function keepOriginalPrompt() {
    const draft = currentDraft();
    if (!draft.promptReview) return;
    const nodeId = draft.promptReview.nodeId;
    draft.promptReview = null;
    renderInspector();
    const node = currentNodes().find(item => item.id === nodeId);
    showToast(node ? `已保留「${node.title}」的原稿。` : "已保留原稿。");
  }

  function regeneratePrompt() {
    const draft = currentDraft();
    const node = currentSelectedNode();
    const review = draft.promptReview;
    if (!node || !review) return;
    review.round += 1;
    review.candidate = structuralPrompt(node);
    renderInspector();
    showToast("已重新整理候选；语义校验项保持不变。");
  }

  function undoPrompt() {
    const draft = currentDraft();
    const node = currentSelectedNode();
    if (!node || isLocked(draft)) return;
    const undo = draft.promptUndos[node.id];
    if (!undo) return;
    node.prompt = undo.prompt;
    node.rationale = undo.rationale;
    delete draft.promptUndos[node.id];
    markModified();
    renderAll();
    showToast("已撤销本次提示词规范，恢复原稿。");
  }

  function addNode() {
    const draft = currentDraft();
    if (isLocked(draft)) return;
    state.nodeSeq += 1;
    const humanIndex = draft.nodes.findIndex(node => node.kind === "human");
    const insertAt = humanIndex >= 0 ? humanIndex : draft.nodes.length;
    const previousId = draft.nodes[insertAt - 1]?.id;
    const human = humanIndex >= 0 ? draft.nodes[humanIndex] : null;
    const defaultCli = CLI_OPTIONS.find(cli => [...executorCounts(draft).keys()].includes(cli)) || "Codex";
    const node = {
      id: `custom-${state.nodeSeq}`,
      kind: "execution",
      title: `补充步骤 ${state.nodeSeq}`,
      desc: "自定义执行步骤；请补充范围、证据和完成条件，不继承未声明权限。",
      cli: defaultCli,
      model: modelOptionsFor(defaultCli)[0],
      permission: "只读",
      depends: previousId ? [previousId] : [],
      prompt: "",
      rationale: "用户手动添加；AI 建议只作为草稿，不自动执行。",
    };
    draft.nodes.splice(insertAt, 0, node);
    if (human) human.depends = [node.id];
    draft.selectedId = node.id;
    draft.promptReview = null;
    markModified();
    renderAll();
    showToast("已添加执行节点；提示词为空，可从节点内生成候选。");
  }

  function insertNodeAfter(nodeId) {
    const draft = currentDraft();
    if (isLocked(draft)) return;
    const anchorIndex = draft.nodes.findIndex(node => node.id === nodeId);
    if (anchorIndex < 0) return;
    const anchor = draft.nodes[anchorIndex];
    state.nodeSeq += 1;
    const defaultCli = CLI_OPTIONS.find(cli => [...executorCounts(draft).keys()].includes(cli)) || "Codex";
    const node = {
      id: `custom-${state.nodeSeq}`,
      kind: "execution",
      title: `补充步骤 ${state.nodeSeq}`,
      desc: "在当前位置插入的执行步骤；请补充范围、证据和完成条件。",
      cli: defaultCli,
      model: modelOptionsFor(defaultCli)[0],
      permission: "只读",
      depends: [anchor.id],
      prompt: "",
      rationale: "用户手动插入；等待补充提示词与选择理由。",
    };
    for (const item of draft.nodes) {
      if (!(item.depends || []).includes(anchor.id)) continue;
      item.depends = item.depends.map(id => id === anchor.id ? node.id : id);
    }
    draft.nodes.splice(anchorIndex + 1, 0, node);
    draft.selectedId = node.id;
    draft.promptReview = null;
    markModified();
    renderAll();
    showToast(`已在「${anchor.title}」之后插入节点；相关前置已重连。`);
  }

  function deleteNode() {
    const draft = currentDraft();
    const node = currentSelectedNode();
    if (!node || isLocked(draft) || draft.nodes.length <= 1) return;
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
    const next = draft.nodes[index] || draft.nodes[index - 1] || draft.nodes[0];
    draft.selectedId = next?.id || null;
    draft.promptReview = null;
    delete draft.promptUndos[node.id];
    markModified();
    renderAll();
    showToast(`已删除「${node.title}」并更新相关前置。`);
  }

  function manualDraft() {
    if (state.readonly) return;
    const draft = currentDraft();
    const direction = currentDraft().direction;
    const nodes = direction === "reverse"
      ? [
          {
            id: "manual-scope",
            kind: "system",
            title: "定义只读输入范围",
            desc: "指定允许读取的目录与排除项；不读取正文。",
            cli: "—",
            model: "本地规则",
            permission: "只读",
            depends: [],
            prompt: "指定允许读取的目录、排除项与快照版本；不读取正文。",
            rationale: "手动草稿的最小开始节点。",
          },
          {
            id: "manual-step-1",
            kind: "execution",
            title: "自定义分析步骤",
            desc: "补充目标、证据范围和完成条件；确认后才会执行。",
            cli: "Codex",
            model: "Codex 默认（已登记）",
            permission: "只读",
            depends: ["manual-scope"],
            prompt: "",
            rationale: "用户手动创建，等待补充提示词和选择理由。",
          },
        ]
      : [
          {
            id: "manual-snapshot",
            kind: "system",
            title: "定义需求范围",
            desc: "锁定本次需求与验收范围；不启动任务。",
            cli: "—",
            model: "本地规则",
            permission: "只读",
            depends: [],
            prompt: "锁定本次需求、验收和不包含项；不启动任务。",
            rationale: "手动草稿的最小开始节点。",
          },
          {
            id: "manual-step-1",
            kind: "execution",
            title: "自定义执行步骤",
            desc: "补充目标、改动边界和验证入口；确认后才会执行。",
            cli: "Codex",
            model: "Codex 默认（已登记）",
            permission: "工作区写入",
            depends: ["manual-snapshot"],
            prompt: "",
            rationale: "用户手动创建，等待补充提示词和选择理由。",
          },
        ];
    draft.nodes = nodes;
    draft.phase = "draft";
    draft.origin = "manual";
    draft.selectedId = "manual-step-1";
    draft.promptReview = null;
    draft.promptUndos = {};
    draft.consent = false;
    renderAll();
    showToast("已手动新建 2 个节点；生成、保存、确认都不会启动任务。");
  }

  function generateDraft(limit = "standard") {
    const draft = currentDraft();
    if (state.readonly || state.noCli) return;
    clearTimeout(draft.generationTimer);
    draft.beforeGenerate = draft.nodes.length
      ? { nodes: clone(draft.nodes), selectedId: draft.selectedId, phase: draft.phase, origin: draft.origin }
      : null;
    draft.nodes = [];
    draft.phase = "generating";
    draft.origin = "ai";
    draft.nodeLimit = limit;
    draft.selectedId = null;
    draft.promptReview = null;
    draft.promptUndos = {};
    draft.consent = false;
    renderAll();
    if (draft._staticGenerating) return;

    draft.generationTimer = setTimeout(() => {
      const generated = makeDraft(draft.direction, limit, "ai");
      draft.nodes = generated.nodes;
      draft.phase = "draft";
      draft.origin = "ai";
      draft.selectedId = generated.selectedId;
      draft.promptReview = null;
      draft.promptUndos = {};
      draft.consent = false;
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
    const invalidExecution = draft.nodes.find(node => node.kind === "execution" && (
      !node.cli || !node.model || !node.prompt.trim()
    ));
    if (invalidExecution) return `执行节点「${invalidExecution.title}」还缺 CLI、模型或提示词。`;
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
    draft.phase = "confirmed";
    draft.consent = false;
    draft.promptReview = null;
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
    state.direction = direction;
    if (!state.drafts[direction]) state.drafts[direction] = makeDraft(direction);
    renderAll();
    const label = direction === "reverse" ? "源码逆向" : "正向开发";
    showToast(`已切换到${label}；同一编排器只更换方向预设。`);
  }

  function selectNode(nodeId) {
    const draft = currentDraft();
    if (!draft.nodes.some(node => node.id === nodeId)) return;
    if (draft.selectedId !== nodeId) draft.promptReview = null;
    draft.selectedId = nodeId;
    renderFlow();
    renderInspector();
  }

  function openGenerateModal() {
    if (state.readonly || state.noCli || isLocked(currentDraft())) return;
    if (!els.generateModal.open) els.generateModal.showModal();
  }

  function updateFieldFromControl(control) {
    const node = currentSelectedNode();
    const field = control.dataset.field;
    if (!node || !field || isLocked(currentDraft())) return;
    if (field === "depends") {
      const values = [...control.selectedOptions].map(option => option.value).filter(Boolean);
      updateNode(node, field, values);
      return;
    }
    if (field === "kind") {
      node.kind = control.value;
      if (node.kind === "execution") {
        if (!CLI_OPTIONS.includes(node.cli)) node.cli = "Codex";
        if (!modelOptionsFor(node.cli).includes(node.model)) node.model = modelOptionsFor(node.cli)[0];
        if (!PERMISSIONS.includes(node.permission)) node.permission = "只读";
      } else if (node.kind === "system") {
        node.cli = "—";
        node.model = "本地规则";
        node.permission = "只读";
      } else {
        node.cli = "—";
        node.model = "—";
        node.permission = "人工确认";
      }
      markModified();
      return;
    }
    if (field === "cli") {
      node.cli = control.value;
      node.model = modelOptionsFor(node.cli)[0];
      markModified();
      return;
    }
    updateNode(node, field, control.value);
  }

  document.addEventListener("click", event => {
    const zoomButton = event.target.closest("[data-zoom]");
    if (zoomButton) {
      if (zoomButton.dataset.zoom === "in") setZoom(state.zoom + 10, true);
      else if (zoomButton.dataset.zoom === "out") setZoom(state.zoom - 10, true);
      else if (zoomButton.dataset.zoom === "fit") fitCanvas();
      return;
    }

    const insertButton = event.target.closest("[data-insert-after]");
    if (insertButton) {
      insertNodeAfter(insertButton.dataset.insertAfter);
      return;
    }

    const directionButton = event.target.closest("[data-direction]");
    if (directionButton) {
      switchDirection(directionButton.dataset.direction);
      return;
    }

    const nodeCard = event.target.closest("[data-node-id]");
    if (nodeCard) {
      selectNode(nodeCard.dataset.nodeId);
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
    else if (action === "add-node") addNode();
    else if (action === "delete-node") deleteNode();
    else if (action === "normalize-prompt") openPromptReview();
    else if (action === "adopt-prompt") adoptPrompt();
    else if (action === "keep-prompt") keepOriginalPrompt();
    else if (action === "regenerate-prompt") regeneratePrompt();
    else if (action === "undo-prompt") undoPrompt();
  });

  document.addEventListener("input", event => {
    const control = event.target.closest("[data-field]");
    if (!control || !["title", "prompt", "rationale"].includes(control.dataset.field)) return;
    const node = currentSelectedNode();
    if (!node || isLocked(currentDraft())) return;
    if (control.dataset.field === "prompt" && currentDraft().promptReview) return;
    updateNode(node, control.dataset.field, control.value);
    renderFlow();
    renderPlan();
  });

  document.addEventListener("change", event => {
    const control = event.target.closest("[data-field]");
    if (!control) return;
    updateFieldFromControl(control);
    renderAll();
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

  document.addEventListener("keydown", event => {
    if (event.key !== "Escape" || els.generateModal.open) return;
    const draft = currentDraft();
    if (!draft.promptReview) return;
    draft.promptReview = null;
    renderInspector();
    showToast("已关闭候选对照，原稿未改变。");
  });

  renderAll();
})();
