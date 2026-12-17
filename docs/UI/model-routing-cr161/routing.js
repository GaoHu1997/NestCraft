/* UI-CR161-v1：设置中心 · 模型路由与难度分层（纯前端合成演示，不发起真实网络请求） */
(() => {
  const esc = (s) => String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

  const STRATEGIES = [
    { id: 'order', label: '顺序优先', short: '顺序', desc: '每次从首位可用模型开始，失败后按序顺延。' },
    { id: 'rotate', label: '轮流均衡', short: '轮流', desc: '按请求轮转起点，均衡分摊并发与配额。' },
    { id: 'speed', label: '流速优先', short: '流速', desc: '按近期成功输出 token/s 择优；未知流速自然采样。' },
    { id: 'weight', label: '权重分流', short: '权重', desc: '按成员权重（1～100）平滑加权轮询分发请求。' },
  ];

  const EFFORTS = [
    { id: '', label: '跟随会话' },
    { id: 'off', label: 'off（关闭）' },
    { id: 'low', label: 'low（轻量）' },
    { id: 'medium', label: 'medium（均衡）' },
    { id: 'high', label: 'high（深度）' },
    { id: 'max', label: 'max（极致）' },
  ];

  const TIER_META = {
    low: { id: 'low', label: '低难度', short: '低 · 轻快', hint: '问答、翻译、格式整理、轻量补全' },
    medium: { id: 'medium', label: '中难度', short: '中 · 均衡', hint: '常规编码、单模块改造、脚本与单测' },
    high: { id: 'high', label: '高难度', short: '高 · 深度', hint: '架构设计、疑难排障、多文件重构与推理' },
  };

  const PRESETS = {
    eco: { id: 'eco', label: '省流优先', desc: '尽量走低/中档轻量模型，仅明显高难才升旗舰', lowToMedium: 0.24, mediumToHigh: 0.62, conf: 0.65 },
    balanced: { id: 'balanced', label: '均衡默认', desc: '日常研发推荐，简单问答走低档、排障重构升旗舰', lowToMedium: 0.15, mediumToHigh: 0.48, conf: 0.70 },
    quality: { id: 'quality', label: '质量优先', desc: '更积极使用高档模型，优先保障复杂任务一次通过', lowToMedium: 0.06, mediumToHigh: 0.34, conf: 0.75 },
  };

  const RULE_TYPES = [
    { id: 'token_gte', label: '估算长度 ≥', valueKind: 'number', placeholder: '64000', unit: 'tokens' },
    { id: 'has_image', label: '包含图片附件', valueKind: 'none' },
    { id: 'has_tools', label: '包含工具调用', valueKind: 'none' },
    { id: 'tool_errors_gte', label: '工具连续失败 ≥', valueKind: 'number', placeholder: '2', unit: '次' },
    { id: 'keyword_any', label: '文本包含关键词', valueKind: 'text', placeholder: '重构,架构,根因,死锁' },
    { id: 'regex', label: '文本匹配正则', valueKind: 'text', placeholder: '(?i)(migration|schema|concurrency)' },
  ];

  /* 合成夹具：已配置的模型目录（来源：模型管理） */
  const MODEL_CATALOG = [
    { providerId: 'PRV-01', providerName: 'Anthropic Relay', modelId: 'claude-haiku-4.5', displayName: 'Claude Haiku 4.5', protocol: 'anthropic', ctx: 200000, vision: true, tools: true, speed: 148.6, valid: true },
    { providerId: 'PRV-01', providerName: 'Anthropic Relay', modelId: 'claude-sonnet-4.6', displayName: 'Claude Sonnet 4.6', protocol: 'anthropic', ctx: 200000, vision: true, tools: true, speed: 92.4, valid: true },
    { providerId: 'PRV-01', providerName: 'Anthropic Relay', modelId: 'claude-opus-4.6', displayName: 'Claude Opus 4.6', protocol: 'anthropic', ctx: 200000, vision: true, tools: true, speed: 58.2, valid: true },
    { providerId: 'PRV-02', providerName: 'OpenAI Direct', modelId: 'gpt-5-mini', displayName: 'GPT-5 Mini', protocol: 'openai', ctx: 128000, vision: true, tools: true, speed: 162.0, valid: true },
    { providerId: 'PRV-02', providerName: 'OpenAI Direct', modelId: 'gpt-5.3-codex', displayName: 'GPT-5.3 Codex', protocol: 'openai', ctx: 400000, vision: true, tools: true, speed: 74.5, valid: true },
    { providerId: 'PRV-02', providerName: 'OpenAI Direct', modelId: 'gpt-5.4-pro', displayName: 'GPT-5.4 Pro', protocol: 'openai', ctx: 400000, vision: true, tools: true, speed: 46.8, valid: true },
    { providerId: 'PRV-03', providerName: 'DeepSeek Hub', modelId: 'deepseek-chat', displayName: 'DeepSeek V3.2 Chat', protocol: 'openai', ctx: 128000, vision: false, tools: true, speed: 134.2, valid: true },
    { providerId: 'PRV-03', providerName: 'DeepSeek Hub', modelId: 'deepseek-reasoner', displayName: 'DeepSeek Reasoner', protocol: 'openai', ctx: 128000, vision: false, tools: true, speed: 63.1, valid: true },
    { providerId: 'PRV-04', providerName: '已停用供应商', modelId: 'legacy-turbo-01', displayName: 'Legacy Turbo 01', protocol: 'openai', ctx: 32768, vision: false, tools: false, speed: null, valid: false },
  ];

  const modelKey = (m) => `${m.providerId}\0${m.modelId}`;
  const findModel = (m) => MODEL_CATALOG.find((x) => x.providerId === m.providerId && x.modelId === m.modelId);

  const SIM_SAMPLES = [
    {
      id: 'simple',
      label: '低难 · 概念问答',
      prompt: '什么是 HTTP 429 状态码？用两句话解释一下怎么避免触发。',
      tokens: 480,
      hasImage: false,
      hasTools: false,
      toolErrors: 0,
    },
    {
      id: 'medium',
      label: '中难 · 编写组件与测试',
      prompt: '请帮我用 TypeScript 写一个带防抖和取消信号的 fetch 封装函数，并补充 3 条边界单元测试。',
      tokens: 4200,
      hasImage: false,
      hasTools: true,
      toolErrors: 0,
    },
    {
      id: 'high',
      label: '高难 · 并发死锁排障',
      prompt: '线上 Rust SQLite 连接池在知识库后台索引与供应商保存并发时出现 SQLITE_BUSY_SNAPSHOT 死锁。\n请分步骤进行根因分析：1. 对比 DEFERRED 与 IMMEDIATE 事务锁升级路径；2. 给出零数据丢失的重构架构方案与回归验证用例。```rust\nlet tx = conn.transaction()?;\n```',
      tokens: 18500,
      hasImage: false,
      hasTools: true,
      toolErrors: 0,
    },
    {
      id: 'rule-hit',
      label: '规则命中 · 工具连错+长上下文',
      prompt: '继续修复刚才失败的集成测试并核对全仓 12 个依赖模块的调用链。',
      tokens: 72000,
      hasImage: true,
      hasTools: true,
      toolErrors: 2,
    },
  ];

  function initialGroups() {
    return [
      {
        id: 'route-dev-tiered',
        name: '日常编码智能路由',
        description: '简单问答走快模型，常规实现走均衡权重，架构与排障自动升旗舰',
        enabled: true,
        mode: 'tiered',
        strategy: 'order',
        members: [],
        tiers: {
          low: {
            strategy: 'speed',
            defaultEffort: 'low',
            members: [
              { providerId: 'PRV-02', modelId: 'gpt-5-mini', weight: 60 },
              { providerId: 'PRV-03', modelId: 'deepseek-chat', weight: 40 },
            ],
          },
          medium: {
            strategy: 'weight',
            defaultEffort: 'medium',
            members: [
              { providerId: 'PRV-02', modelId: 'gpt-5.3-codex', weight: 65 },
              { providerId: 'PRV-03', modelId: 'deepseek-chat', weight: 35 },
            ],
          },
          high: {
            strategy: 'order',
            defaultEffort: 'high',
            members: [
              { providerId: 'PRV-02', modelId: 'gpt-5.4-pro', weight: 100 },
              { providerId: 'PRV-03', modelId: 'deepseek-reasoner', weight: 100 },
              { providerId: 'PRV-02', modelId: 'gpt-5.3-codex', weight: 100 },
            ],
          },
        },
        fallbackPolicy: {
          escalateOnExhausted: true,
          allowDowngrade: false,
          fallbackMembers: [
            { providerId: 'PRV-02', modelId: 'gpt-5-mini', weight: 100 },
          ],
        },
        classifier: {
          preset: 'balanced',
          lowToMedium: 0.15,
          mediumToHigh: 0.48,
          confidenceThreshold: 0.70,
          ambiguousDefaultTier: 'medium',
          holdTurnsAfterEscalate: 2,
          llmJudge: {
            enabled: false,
            onlyWhenAmbiguous: true,
            providerId: 'PRV-02',
            modelId: 'gpt-5-mini',
            timeoutMs: 1500,
          },
        },
        rules: [
          {
            id: 'rule-long-ctx',
            name: '超长上下文强制高档',
            enabled: true,
            when: { type: 'token_gte', threshold: 64000 },
            action: { kind: 'set_tier', tier: 'high' },
          },
          {
            id: 'rule-tool-err',
            name: '工具连续失败升级排障',
            enabled: true,
            when: { type: 'tool_errors_gte', threshold: 2 },
            action: { kind: 'set_tier', tier: 'high' },
          },
          {
            id: 'rule-arch-kw',
            name: '架构与并发关键词直升高档',
            enabled: true,
            when: { type: 'keyword_any', value: '架构设计,死锁,根因分析,迁移方案' },
            action: { kind: 'set_tier', tier: 'high' },
          },
        ],
      },
      {
        id: 'route-claude-tiered',
        name: 'Anthropic 质量优先分层',
        description: '专供 Claude CLI 与长文评审，含 1 个失效成员告警演示',
        enabled: true,
        mode: 'tiered',
        strategy: 'order',
        members: [],
        tiers: {
          low: {
            strategy: 'order',
            defaultEffort: 'low',
            members: [
              { providerId: 'PRV-01', modelId: 'claude-haiku-4.5', weight: 100 },
            ],
          },
          medium: {
            strategy: 'order',
            defaultEffort: 'medium',
            members: [
              { providerId: 'PRV-01', modelId: 'claude-sonnet-4.6', weight: 100 },
              { providerId: 'PRV-04', modelId: 'legacy-turbo-01', weight: 50 },
            ],
          },
          high: {
            strategy: 'order',
            defaultEffort: 'high',
            members: [
              { providerId: 'PRV-01', modelId: 'claude-opus-4.6', weight: 100 },
              { providerId: 'PRV-01', modelId: 'claude-sonnet-4.6', weight: 100 },
            ],
          },
        },
        fallbackPolicy: {
          escalateOnExhausted: true,
          allowDowngrade: true,
          fallbackMembers: [],
        },
        classifier: {
          preset: 'quality',
          lowToMedium: 0.06,
          mediumToHigh: 0.34,
          confidenceThreshold: 0.75,
          ambiguousDefaultTier: 'medium',
          holdTurnsAfterEscalate: 3,
          llmJudge: { enabled: false, onlyWhenAmbiguous: true, providerId: '', modelId: '', timeoutMs: 1500 },
        },
        rules: [
          {
            id: 'rule-img',
            name: '图片多模态至少中档',
            enabled: true,
            when: { type: 'has_image' },
            action: { kind: 'set_tier', tier: 'medium' },
          },
        ],
      },
      {
        id: 'route-legacy-flat',
        name: '高吞吐快速池（CR-118 兼容）',
        description: '沿用基础负载模式，按近期流速在多个快速模型间自动切换',
        enabled: true,
        mode: 'flat',
        strategy: 'speed',
        members: [
          { providerId: 'PRV-02', modelId: 'gpt-5-mini', weight: 50 },
          { providerId: 'PRV-03', modelId: 'deepseek-chat', weight: 50 },
          { providerId: 'PRV-01', modelId: 'claude-haiku-4.5', weight: 50 },
        ],
        tiers: {
          low: { strategy: 'speed', defaultEffort: 'low', members: [] },
          medium: { strategy: 'order', defaultEffort: '', members: [] },
          high: { strategy: 'order', defaultEffort: 'high', members: [] },
        },
        fallbackPolicy: { escalateOnExhausted: true, allowDowngrade: false, fallbackMembers: [] },
        classifier: {
          preset: 'balanced',
          lowToMedium: 0.15,
          mediumToHigh: 0.48,
          confidenceThreshold: 0.70,
          ambiguousDefaultTier: 'medium',
          holdTurnsAfterEscalate: 2,
          llmJudge: { enabled: false, onlyWhenAmbiguous: true, providerId: '', modelId: '', timeoutMs: 1500 },
        },
        rules: [],
      },
    ];
  }

  function createEmptyGroup() {
    return {
      id: `route-new-${Date.now().toString(36)}`,
      name: '',
      description: '',
      enabled: true,
      mode: 'tiered',
      strategy: 'order',
      members: [],
      tiers: {
        low: { strategy: 'speed', defaultEffort: 'low', members: [] },
        medium: { strategy: 'order', defaultEffort: 'medium', members: [] },
        high: { strategy: 'order', defaultEffort: 'high', members: [] },
      },
      fallbackPolicy: { escalateOnExhausted: true, allowDowngrade: false, fallbackMembers: [] },
      classifier: {
        preset: 'balanced',
        lowToMedium: 0.15,
        mediumToHigh: 0.48,
        confidenceThreshold: 0.70,
        ambiguousDefaultTier: 'medium',
        holdTurnsAfterEscalate: 2,
        llmJudge: { enabled: false, onlyWhenAmbiguous: true, providerId: '', modelId: '', timeoutMs: 1500 },
      },
      rules: [
        {
          id: 'rule-default-ctx',
          name: '超长上下文升至高档',
          enabled: true,
          when: { type: 'token_gte', threshold: 64000 },
          action: { kind: 'set_tier', tier: 'high' },
        },
      ],
    };
  }

  /* =========================================================
     应用状态
     ========================================================= */
  const state = {
    groups: initialGroups(),
    filter: 'all',
    search: '',
    readError: false,
    drawerOpen: false,
    drawerIsNew: false,
    drawerTab: 'tiers',      // 'tiers' | 'rules' | 'simulator'
    activeTier: 'high',      // 'low' | 'medium' | 'high'
    draft: null,
    dirty: false,
    drawerError: '',
    pendingConfirm: null,
    sim: {
      prompt: SIM_SAMPLES[2].prompt,
      tokens: SIM_SAMPLES[2].tokens,
      hasImage: false,
      hasTools: true,
      toolErrors: 0,
      protocol: 'openai',
    },
  };

  /* =========================================================
     本地多维难度评分 & 路由试算内核（与 LLD-CR161 完全对齐）
     ========================================================= */
  function evaluateRule(rule, sim) {
    if (!rule.enabled) return false;
    const w = rule.when || {};
    const text = (sim.prompt || '').toLowerCase();
    switch (w.type) {
      case 'token_gte':
        return Number(sim.tokens || 0) >= Number(w.threshold || 0);
      case 'has_image':
        return Boolean(sim.hasImage);
      case 'has_tools':
        return Boolean(sim.hasTools);
      case 'tool_errors_gte':
        return Number(sim.toolErrors || 0) >= Number(w.threshold || 1);
      case 'keyword_any': {
        const words = String(w.value || '').split(/[,，\n]/).map((s) => s.trim().toLowerCase()).filter(Boolean);
        return words.some((kw) => text.includes(kw));
      }
      case 'regex': {
        const pat = String(w.value || '').trim();
        if (!pat) return false;
        try {
          return new RegExp(pat.replace(/^\(\?i\)/, ''), 'i').test(sim.prompt || '');
        } catch {
          return false;
        }
      }
      default:
        return false;
    }
  }

  function scorePrompt(sim) {
    const raw = String(sim.prompt || '');
    const lower = raw.toLowerCase();
    const countMatches = (arr) => arr.reduce((acc, k) => acc + (lower.includes(k) ? 1 : 0), 0);

    const reasoningHits = countMatches(['证明', '推导', '根因', '架构', '权衡', '死锁', '算法', 'prove', 'theorem', 'root cause', 'architecture', 'deadlock', 'tradeoff']);
    const codeHits = countMatches(['```', 'function', 'class ', 'async', 'interface', 'select ', 'let ', 'const ', 'rust', 'typescript', 'sql', '单元测试', '重构']);
    const multiHits = countMatches(['1.', '2.', '步骤', '首先', '然后', '最后', '分步', '完整', 'step 1', 'end-to-end', '阶段']);
    const domainHits = countMatches(['并发', '事务', '分布式', '编译器', 'lsp', 'sqlite', '内存', '锁', '安全', 'kubernetes', 'concurrency', 'transaction']);
    const constraintHits = countMatches(['严格', '零数据丢失', '兼容', '边界', 'o(', 'json', 'schema', '不超过', '必须']);
    const simpleHits = countMatches(['什么是', '解释一下', '翻译', '润色', '你好', '怎么拼', 'what is', 'define', 'translate', 'hello']);

    const tok = Number(sim.tokens || 0);
    const tokenScore = tok < 800 ? -0.45 : tok < 6000 ? 0.15 : tok < 20000 ? 0.55 : 0.95;

    const dims = [
      { id: 'reasoning', label: '推理与深度分析', weight: 0.22, raw: Math.min(1, reasoningHits * 0.42) },
      { id: 'code_density', label: '代码与工程密度', weight: 0.18, raw: Math.min(1, codeHits * 0.30) },
      { id: 'multi_step', label: '多步规划与拆解', weight: 0.14, raw: Math.min(0.8, multiHits * 0.28) },
      { id: 'token_scale', label: '输入与上下文规模', weight: 0.14, raw: tokenScore },
      { id: 'agentic', label: '工具与代理复杂度', weight: 0.10, raw: sim.hasTools ? (sim.toolErrors > 0 ? 1.0 : 0.65) : 0 },
      { id: 'constraints', label: '约束与格式严格度', weight: 0.08, raw: Math.min(0.7, constraintHits * 0.35) },
      { id: 'domain_tech', label: '领域专业术语', weight: 0.06, raw: Math.min(0.8, domainHits * 0.32) },
      { id: 'simple_signal', label: '简单问答抑制', weight: 0.08, raw: -Math.min(1, simpleHits * 0.55) },
    ];

    const total = dims.reduce((sum, d) => sum + d.weight * d.raw, 0);
    return { total: Number(total.toFixed(3)), dims };
  }

  function simulateRoute(group, sim) {
    const requiredTokens = Math.ceil(Number(sim.tokens || 0) * 1.1);
    const evaluateCandidates = (poolMembers, sourceTag) => {
      const eligible = [];
      const skipped = [];
      for (const mem of poolMembers) {
        const info = findModel(mem);
        if (!info || !info.valid) {
          skipped.push({ label: info ? `${info.providerName} · ${info.displayName}` : mem.modelId, reason: '模型已失效或供应商停用', sourceTag });
          continue;
        }
        if (sim.protocol && sim.protocol !== 'any' && info.protocol !== sim.protocol) {
          skipped.push({ label: `${info.providerName} · ${info.displayName}`, reason: `协议不匹配（${info.protocol}）`, sourceTag });
          continue;
        }
        if (info.ctx < requiredTokens) {
          skipped.push({ label: `${info.providerName} · ${info.displayName}`, reason: `上下文窗口不足（${Math.round(info.ctx / 1000)}K < ${Math.round(requiredTokens / 1000)}K）`, sourceTag });
          continue;
        }
        if (sim.hasImage && !info.vision) {
          skipped.push({ label: `${info.providerName} · ${info.displayName}`, reason: '不支持视觉附件', sourceTag });
          continue;
        }
        if (sim.hasTools && !info.tools) {
          skipped.push({ label: `${info.providerName} · ${info.displayName}`, reason: '不支持工具调用', sourceTag });
          continue;
        }
        eligible.push({ ...mem, info, sourceTag });
      }
      return { eligible, skipped };
    };

    const sortPool = (list, strategy) => {
      const copy = [...list];
      if (strategy === 'speed') {
        copy.sort((a, b) => (b.info.speed || 0) - (a.info.speed || 0));
      } else if (strategy === 'weight') {
        copy.sort((a, b) => (b.weight || 100) - (a.weight || 100));
      }
      return copy;
    };

    if (group.mode === 'flat') {
      const { eligible, skipped } = evaluateCandidates(group.members || [], '基础池');
      const ordered = sortPool(eligible, group.strategy);
      return {
        mode: 'flat',
        tier: null,
        strategy: group.strategy,
        matchedRule: null,
        scoreInfo: null,
        confidence: 1,
        ambiguousFallback: false,
        selected: ordered[0] || null,
        chain: ordered,
        skipped,
        holdNotice: null,
      };
    }

    // 阶段 1：条件规则短路
    const matchedRule = (group.rules || []).find((r) => evaluateRule(r, sim)) || null;
    const scoreInfo = scorePrompt(sim);
    const cls = group.classifier || PRESETS.balanced;
    const presetCfg = PRESETS[cls.preset] || cls;
    const tLow = cls.preset === 'custom' ? Number(cls.lowToMedium) : presetCfg.lowToMedium;
    const tHigh = cls.preset === 'custom' ? Number(cls.mediumToHigh) : presetCfg.mediumToHigh;
    const confThresh = Number(cls.confidenceThreshold ?? presetCfg.conf ?? 0.7);

    let tier = 'medium';
    let confidence = 0.96;
    let ambiguousFallback = false;

    if (matchedRule) {
      tier = matchedRule.action?.tier || 'high';
      confidence = 1.0;
    } else {
      const s = scoreInfo.total;
      let rawTier = s < tLow ? 'low' : s >= tHigh ? 'high' : 'medium';
      const dist = Math.min(Math.abs(s - tLow), Math.abs(s - tHigh));
      confidence = Number((1 / (1 + Math.exp(-10 * dist))).toFixed(2));
      if (confidence < confThresh) {
        tier = cls.ambiguousDefaultTier || 'medium';
        ambiguousFallback = true;
      } else {
        tier = rawTier;
      }
    }

    // 阶段 2：按主档 + 跨档顺延 + 全局兜底组装候选链
    const orderTiers = [tier];
    const fp = group.fallbackPolicy || { escalateOnExhausted: true, allowDowngrade: false, fallbackMembers: [] };
    if (fp.escalateOnExhausted) {
      if (tier === 'low') orderTiers.push('medium', 'high');
      else if (tier === 'medium') orderTiers.push('high');
    }
    if (fp.allowDowngrade && tier === 'high') {
      orderTiers.push('medium');
    }

    const seen = new Set();
    const chain = [];
    const skipped = [];

    for (const tId of orderTiers) {
      const tCfg = group.tiers?.[tId];
      if (!tCfg) continue;
      const res = evaluateCandidates(tCfg.members || [], `${TIER_META[tId].label}档`);
      const sorted = sortPool(res.eligible, tCfg.strategy);
      for (const item of sorted) {
        const k = modelKey(item);
        if (!seen.has(k)) {
          seen.add(k);
          chain.push({ ...item, tierStrategy: tCfg.strategy, defaultEffort: tCfg.defaultEffort });
        }
      }
      skipped.push(...res.skipped);
    }

    if ((fp.fallbackMembers || []).length) {
      const res = evaluateCandidates(fp.fallbackMembers, '全局兜底');
      for (const item of res.eligible) {
        const k = modelKey(item);
        if (!seen.has(k)) {
          seen.add(k);
          chain.push({ ...item, tierStrategy: 'order', defaultEffort: '' });
        }
      }
      skipped.push(...res.skipped);
    }

    const holdNotice = tier === 'high' && Number(cls.holdTurnsAfterEscalate || 0) > 0
      ? `命中高难度后将在当前会话防抖保持 ${cls.holdTurnsAfterEscalate} 轮，避免排障中途降回轻量模型`
      : null;

    return {
      mode: 'tiered',
      tier,
      strategy: group.tiers?.[tier]?.strategy || 'order',
      defaultEffort: group.tiers?.[tier]?.defaultEffort || '',
      matchedRule,
      scoreInfo,
      confidence,
      tLow,
      tHigh,
      confThresh,
      ambiguousFallback,
      selected: chain[0] || null,
      chain,
      skipped,
      holdNotice,
    };
  }

  /* =========================================================
     辅助统计
     ========================================================= */
  function countGroupStats(group) {
    const allMembers = group.mode === 'tiered'
      ? [
          ...(group.tiers?.low?.members || []),
          ...(group.tiers?.medium?.members || []),
          ...(group.tiers?.high?.members || []),
          ...(group.fallbackPolicy?.fallbackMembers || []),
        ]
      : (group.members || []);
    const unique = new Map();
    for (const m of allMembers) unique.set(modelKey(m), m);
    let invalid = 0;
    for (const m of unique.values()) {
      if (!findModel(m)?.valid) invalid++;
    }
    const enabledRules = (group.rules || []).filter((r) => r.enabled).length;
    return { totalModels: unique.size, invalidModels: invalid, enabledRules };
  }

  function showToast(msg) {
    const host = document.getElementById('toast-host');
    const item = document.createElement('div');
    item.className = 'toast-item';
    item.textContent = msg;
    host.appendChild(item);
    setTimeout(() => item.remove(), 2200);
  }

  /* =========================================================
     主列表渲染
     ========================================================= */
  function renderMain() {
    const all = state.groups;
    const tieredCount = all.filter((g) => g.mode === 'tiered').length;
    const flatCount = all.filter((g) => g.mode === 'flat').length;

    document.getElementById('nav-route-count').textContent = String(all.length);
    document.getElementById('count-all').textContent = String(all.length);
    document.getElementById('count-tiered').textContent = String(tieredCount);
    document.getElementById('count-flat').textContent = String(flatCount);

    document.querySelectorAll('.route-tab').forEach((btn) => {
      btn.setAttribute('aria-selected', String(btn.dataset.filter === state.filter));
    });

    const readBanner = document.getElementById('read-error-banner');
    readBanner.hidden = !state.readError;

    const q = state.search.trim().toLowerCase();
    const visible = state.readError ? [] : all.filter((g) => {
      if (state.filter !== 'all' && g.mode !== state.filter) return false;
      if (!q) return true;
      const hay = [
        g.name,
        g.description,
        ...(g.rules || []).map((r) => r.name),
        ...MODEL_CATALOG.filter((m) => JSON.stringify(g).includes(m.modelId)).map((m) => `${m.providerName} ${m.displayName}`),
      ].join(' ').toLowerCase();
      return hay.includes(q);
    });

    const listEl = document.getElementById('route-list');
    const emptyEl = document.getElementById('route-empty');

    if (!visible.length && !state.readError) {
      listEl.innerHTML = '';
      emptyEl.hidden = false;
      const isFiltered = all.length > 0;
      document.getElementById('empty-title').textContent = isFiltered ? '没有匹配的路由组' : '尚无模型路由组';
      document.getElementById('empty-desc').textContent = isFiltered
        ? '尝试调整筛选条件或清空搜索关键词。'
        : '创建路由组后，可在 AI 会话模型选择器的「路由组」下直接使用，系统将按任务难度（高/中/低）与条件规则自动分发请求。';
      document.getElementById('empty-clear-btn').hidden = !isFiltered;
      document.getElementById('empty-new-btn').hidden = isFiltered;
      return;
    }

    emptyEl.hidden = true;
    listEl.innerHTML = visible.map((g) => renderGroupCard(g)).join('');
  }

  function renderGroupCard(g) {
    const stats = countGroupStats(g);
    const stratLabel = (id) => STRATEGIES.find((s) => s.id === id)?.short || id;
    const presetLabel = PRESETS[g.classifier?.preset]?.label || '自定义阈值';

    const bodyHtml = g.mode === 'tiered'
      ? `<div class="tier-matrix">
          ${(['low', 'medium', 'high']).map((tid) => {
            const t = g.tiers[tid];
            const first = t.members[0] ? findModel(t.members[0]) : null;
            const badCount = t.members.filter((m) => !findModel(m)?.valid).length;
            const firstText = first ? first.displayName : (t.members[0]?.modelId || '未配置（将顺延）');
            return `<div class="tier-lane ${tid}" data-act="edit-tier" data-id="${esc(g.id)}" data-tier="${tid}" title="点击直接编辑${TIER_META[tid].label}模型池">
              <div class="tier-lane-top">
                <span class="tier-tag ${tid}">${TIER_META[tid].label}</span>
                <span class="tier-strat">${stratLabel(t.strategy)}${t.defaultEffort ? ` · ${t.defaultEffort}` : ''}</span>
              </div>
              <div class="tier-primary ${t.members.length ? '' : 'empty'}">${esc(firstText)}</div>
              <div class="tier-sub">
                <span>${t.members.length} 个模型</span>
                ${badCount ? `<span class="bad">${badCount} 失效</span>` : `<span>${first?.speed ? `${first.speed.toFixed(0)} tok/s` : '待采样'}</span>`}
              </div>
            </div>`;
          }).join('')}
        </div>`
      : `<div class="flat-strip">
          <div class="flat-models">
            ${(g.members || []).map((m, i) => {
              const info = findModel(m);
              return `<span class="flat-chip ${info?.valid ? '' : 'bad'}">
                <em>#${i + 1}</em> ${esc(info ? info.displayName : m.modelId)}
                ${info?.valid && info.speed ? `<em>${info.speed.toFixed(0)} tok/s</em>` : !info?.valid ? '<em>已失效</em>' : ''}
              </span>`;
            }).join('')}
          </div>
          <button class="btn xs" type="button" data-act="upgrade-tiered" data-id="${esc(g.id)}">升级为高/中/低分层</button>
        </div>`;

    return `<article class="rgroup-card ${g.enabled ? '' : 'is-disabled'} ${stats.invalidModels ? 'has-warning' : ''}" role="listitem" data-group-id="${esc(g.id)}">
      <div class="rgroup-head">
        <div class="rgroup-head-main">
          <div class="rgroup-title-row">
            <h3 class="rgroup-name">${esc(g.name)}</h3>
            <span class="mode-badge ${g.mode}">${g.mode === 'tiered' ? `难度分层 · ${presetLabel}` : `基础负载 · ${stratLabel(g.strategy)}`}</span>
            ${g.mode === 'tiered' && stats.enabledRules > 0 ? `<span class="meta-pill">${stats.enabledRules} 条条件规则</span>` : ''}
            ${g.mode === 'tiered' && g.classifier?.holdTurnsAfterEscalate > 0 ? `<span class="meta-pill">防抖 ${g.classifier.holdTurnsAfterEscalate} 轮</span>` : ''}
            ${stats.invalidModels > 0 ? `<span class="meta-pill warn">⚠ ${stats.invalidModels} 个模型失效</span>` : ''}
          </div>
          <p class="rgroup-desc">${esc(g.description || '在会话模型选择器的「路由组」下选用，自动按规则路由并保持完整上下文。')}</p>
        </div>
        <div class="rgroup-head-ctl">
          <button class="switch" type="button" role="switch" aria-checked="${g.enabled}" aria-label="启用路由组 ${esc(g.name)}" data-act="toggle-group" data-id="${esc(g.id)}"></button>
        </div>
      </div>

      ${bodyHtml}

      <div class="rgroup-foot">
        <div class="rgroup-foot-meta">
          <span>共 ${stats.totalModels} 个模型</span>
          ${g.mode === 'tiered' ? `<span>失败顺延：${g.fallbackPolicy?.escalateOnExhausted ? '低→中→高' : '仅本档'}${g.fallbackPolicy?.allowDowngrade ? ' · 允许高→中降级' : ''}</span>` : '<span>兼容 CR-118 单池策略</span>'}
        </div>
        <div class="rgroup-foot-actions">
          <button class="btn xs ghost" type="button" data-act="sim-group" data-id="${esc(g.id)}">试算</button>
          <button class="btn xs ghost" type="button" data-act="dup-group" data-id="${esc(g.id)}">复制</button>
          <button class="btn xs" type="button" data-act="edit-group" data-id="${esc(g.id)}">配置规则</button>
          <button class="icon-btn danger" type="button" aria-label="删除路由组 ${esc(g.name)}" data-act="del-group" data-id="${esc(g.id)}">×</button>
        </div>
      </div>
    </article>`;
  }

  /* =========================================================
     右侧配置抽屉渲染
     ========================================================= */
  function renderDrawer() {
    const backdrop = document.getElementById('drawer-backdrop');
    backdrop.hidden = !state.drawerOpen || !state.draft;
    if (!state.drawerOpen || !state.draft) return;

    const d = state.draft;
    document.getElementById('drawer-crumb').textContent = state.drawerIsNew ? '模型路由 / 新建路由组' : `模型路由 / 编辑路由组 · ${d.mode === 'tiered' ? '难度分层' : '基础负载'}`;
    document.getElementById('drawer-title').textContent = d.name.trim() || '未命名路由组';
    document.getElementById('drawer-dirty-pill').hidden = !state.dirty;

    const errEl = document.getElementById('drawer-error');
    errEl.hidden = !state.drawerError;
    errEl.textContent = state.drawerError;

    const ruleBadge = document.getElementById('dtab-rule-count');
    ruleBadge.textContent = String((d.rules || []).length);
    ruleBadge.hidden = d.mode === 'flat';

    document.querySelectorAll('.drawer-subtab').forEach((btn) => {
      const tab = btn.dataset.dtab;
      btn.setAttribute('aria-selected', String(tab === state.drawerTab));
      btn.hidden = d.mode === 'flat' && tab === 'rules';
    });

    const body = document.getElementById('drawer-scroll');
    if (state.drawerTab === 'tiers') body.innerHTML = renderDrawerTiersTab(d);
    else if (state.drawerTab === 'rules') body.innerHTML = renderDrawerRulesTab(d);
    else body.innerHTML = renderDrawerSimulatorTab(d);
  }

  function renderMemberRows(members, scopeKey, strategy) {
    if (!members.length) {
      return '<div class="member-empty">尚未添加模型；从上方下拉选择一个已配置的文本模型加入。</div>';
    }
    const totalW = members.reduce((s, m) => s + Math.max(1, Number(m.weight || 100)), 0);
    return members.map((m, idx) => {
      const info = findModel(m);
      const w = Math.max(1, Number(m.weight || 100));
      const pct = Math.round((w / totalW) * 100);
      return `<div class="member-row" role="listitem">
        <span class="member-idx">${idx + 1}</span>
        <div class="member-info">
          <b>${esc(info ? `${info.providerName} · ${info.displayName}` : m.modelId)}</b>
          <small>
            ${info?.valid
              ? `<span>${info.protocol.toUpperCase()}</span><span>${Math.round(info.ctx / 1000)}K 窗口</span><span>${info.speed ? `${info.speed.toFixed(1)} tok/s` : '流速未知'}</span>${info.vision ? '<span>视觉</span>' : ''}`
              : '<span class="bad">已失效，请检查模型管理</span>'}
          </small>
        </div>
        ${strategy === 'weight' ? `<label class="weight-box" title="平滑加权轮询权重（1～100）">
          权重
          <input class="input weight-input" type="number" min="1" max="100" value="${w}" data-mem-weight="${esc(scopeKey)}" data-idx="${idx}" aria-label="成员 ${idx + 1} 权重">
          <span class="mono">${pct}%</span>
        </label>` : ''}
        <div class="member-ops">
          <button class="icon-btn" type="button" data-mem-act="up" data-scope="${esc(scopeKey)}" data-idx="${idx}" ${idx === 0 ? 'disabled' : ''} aria-label="上移模型 ${idx + 1}">↑</button>
          <button class="icon-btn" type="button" data-mem-act="down" data-scope="${esc(scopeKey)}" data-idx="${idx}" ${idx === members.length - 1 ? 'disabled' : ''} aria-label="下移模型 ${idx + 1}">↓</button>
          <button class="icon-btn danger" type="button" data-mem-act="remove" data-scope="${esc(scopeKey)}" data-idx="${idx}" aria-label="移除模型 ${idx + 1}">×</button>
        </div>
      </div>`;
    }).join('');
  }

  function renderModelPicker(existingMembers, selectId, scopeKey) {
    const used = new Set(existingMembers.map(modelKey));
    const opts = MODEL_CATALOG.filter((m) => !used.has(modelKey(m)));
    return `<div class="add-model-row">
      <select class="select sm" id="${esc(selectId)}" aria-label="选择已配置模型">
        <option value="">选择模型管理中已配置的文本模型…</option>
        ${opts.map((m) => `<option value="${esc(m.providerId)}|${esc(m.modelId)}" ${m.valid ? '' : 'disabled'}>${esc(m.providerName)} · ${esc(m.displayName)}（${m.protocol.toUpperCase()} · ${Math.round(m.ctx / 1000)}K）${m.valid ? '' : ' [不可用]'}</option>`).join('')}
      </select>
      <button class="btn sm" type="button" data-mem-add="${esc(scopeKey)}" data-select-id="${esc(selectId)}">＋ 添加</button>
    </div>`;
  }

  function renderDrawerTiersTab(d) {
    const baseSection = `<section class="sec-block">
      <div class="sec-head">
        <h4>基本信息与路由模式</h4>
        <span>组名将显示在会话模型选择器的「路由组」中</span>
      </div>
      <div class="form-grid-2">
        <label class="field">
          <span>路由组名称 *</span>
          <input class="input sm" data-draft-field="name" value="${esc(d.name)}" maxlength="80" placeholder="例如：日常编码智能路由" aria-label="路由组名称">
        </label>
        <label class="field">
          <span>说明（可选）</span>
          <input class="input sm" data-draft-field="description" value="${esc(d.description || '')}" maxlength="120" placeholder="简述该路由组的适用场景" aria-label="路由组说明">
        </label>
      </div>
      <div class="mode-picker" role="radiogroup" aria-label="路由模式">
        <button type="button" class="mode-opt ${d.mode === 'tiered' ? 'active' : ''}" data-set-mode="tiered" role="radio" aria-checked="${d.mode === 'tiered'}">
          <b>按任务难度分层（推荐） <span>高 / 中 / 低</span></b>
          <span>按复杂度自动把简单/常规/复杂任务分发到对应模型池，支持条件规则覆写与防抖。</span>
        </button>
        <button type="button" class="mode-opt ${d.mode === 'flat' ? 'active' : ''}" data-set-mode="flat" role="radio" aria-checked="${d.mode === 'flat'}">
          <b>基础负载池（CR-118） <span>单池</span></b>
          <span>所有请求共享一个模型池，按顺序 / 轮流 / 流速 / 权重直接分发与故障切换。</span>
        </button>
      </div>
    </section>`;

    if (d.mode === 'flat') {
      const strat = STRATEGIES.find((s) => s.id === d.strategy) || STRATEGIES[0];
      return `${baseSection}
      <section class="sec-block">
        <div class="sec-head">
          <h4>基础负载模型池</h4>
          <span>${d.members.length} 个成员</span>
        </div>
        <label class="field">
          <span>池内负载策略</span>
          <select class="select sm" data-draft-field="strategy" aria-label="池内负载策略">
            ${STRATEGIES.map((s) => `<option value="${s.id}" ${s.id === d.strategy ? 'selected' : ''}>${s.label} — ${s.desc}</option>`).join('')}
          </select>
          <small>${esc(strat.desc)}</small>
        </label>
        ${renderModelPicker(d.members, 'add-flat-model', 'flat')}
        <div class="member-list" role="list" aria-label="基础池模型成员">
          ${renderMemberRows(d.members, 'flat', d.strategy)}
        </div>
      </section>`;
    }

    const active = state.activeTier;
    const tCfg = d.tiers[active];
    const strat = STRATEGIES.find((s) => s.id === tCfg.strategy) || STRATEGIES[0];

    return `${baseSection}
    <section class="sec-block">
      <div class="sec-head">
        <h4>高 / 中 / 低三档模型池</h4>
        <span>点击切换难度档，各档独立配置模型与负载策略</span>
      </div>
      <div class="tier-switcher" role="tablist" aria-label="选择要编辑的难度档位">
        ${(['low', 'medium', 'high']).map((tid) => {
          const item = d.tiers[tid];
          const sLabel = STRATEGIES.find((s) => s.id === item.strategy)?.short || item.strategy;
          return `<button type="button" class="tier-sw-btn ${tid} ${active === tid ? 'active' : ''}" role="tab" aria-selected="${active === tid}" data-select-tier="${tid}">
            <span class="sw-top">
              <span class="tier-tag ${tid}">${TIER_META[tid].short}</span>
              <span class="sw-cnt">${item.members.length} 模型 · ${sLabel}</span>
            </span>
            <span class="sw-hint">${TIER_META[tid].hint}</span>
          </button>`;
        }).join('')}
      </div>

      <div class="tier-pool-box ${active}">
        <div class="form-grid-2">
          <label class="field">
            <span>${TIER_META[active].label}档内负载策略</span>
            <select class="select sm" data-tier-field="strategy" data-tier="${active}" aria-label="${TIER_META[active].label}负载策略">
              ${STRATEGIES.map((s) => `<option value="${s.id}" ${s.id === tCfg.strategy ? 'selected' : ''}>${s.label}</option>`).join('')}
            </select>
            <small>${esc(strat.desc)}</small>
          </label>
          <label class="field">
            <span>默认思考强度建议</span>
            <select class="select sm" data-tier-field="defaultEffort" data-tier="${active}" aria-label="${TIER_META[active].label}思考强度">
              ${EFFORTS.map((e) => `<option value="${e.id}" ${e.id === (tCfg.defaultEffort || '') ? 'selected' : ''}>${e.label}</option>`).join('')}
            </select>
            <small>会话未手选思考档时应用，不覆盖用户显式手选。</small>
          </label>
        </div>

        ${renderModelPicker(tCfg.members, `add-tier-model-${active}`, `tier:${active}`)}

        <div class="member-list" role="list" aria-label="${TIER_META[active].label}模型成员">
          ${renderMemberRows(tCfg.members, `tier:${active}`, tCfg.strategy)}
        </div>
      </div>
    </section>

    <section class="sec-block">
      <div class="sec-head">
        <h4>跨档回退与全局兜底</h4>
        <span>仅在首个输出前触发自动切换</span>
      </div>
      <div class="policy-row">
        <div>
          <b>本档全不可用时向上升档（低 → 中 → 高）</b>
          <span>低档或中档限流/不可用时自动交给更高档位承接，避免任务中断。</span>
        </div>
        <button class="switch" type="button" role="switch" aria-checked="${Boolean(d.fallbackPolicy.escalateOnExhausted)}" data-policy-toggle="escalateOnExhausted" aria-label="允许向上升档"></button>
      </div>
      <div class="policy-row">
        <div>
          <b>高档全不可用时允许降档保可用（高 → 中）</b>
          <span>默认关闭，以防高难度任务静默降级；开启后优先保证响应成功率。</span>
        </div>
        <button class="switch" type="button" role="switch" aria-checked="${Boolean(d.fallbackPolicy.allowDowngrade)}" data-policy-toggle="allowDowngrade" aria-label="允许高档降级"></button>
      </div>
      <details class="adv-details" ${d.fallbackPolicy.fallbackMembers.length ? 'open' : ''}>
        <summary>
          <span>全局兜底模型池（可选 · 当前 ${d.fallbackPolicy.fallbackMembers.length} 个）</span>
          <span>▾</span>
        </summary>
        <div class="adv-body">
          ${renderModelPicker(d.fallbackPolicy.fallbackMembers, 'add-fallback-model', 'fallback')}
          <div class="member-list" role="list" aria-label="全局兜底模型">
            ${renderMemberRows(d.fallbackPolicy.fallbackMembers, 'fallback', 'order')}
          </div>
        </div>
      </details>
    </section>`;
  }

  function renderDrawerRulesTab(d) {
    const cls = d.classifier;
    const judge = cls.llmJudge || { enabled: false, onlyWhenAmbiguous: true, providerId: '', modelId: '', timeoutMs: 1500 };

    return `<section class="sec-block">
      <div class="sec-head">
        <h4>难度判定灵敏度（本地多维评分 · &lt; 1ms 离线）</h4>
        <span>未命中下方条件规则时生效</span>
      </div>
      <div class="preset-grid" role="radiogroup" aria-label="难度灵敏度预设">
        ${Object.values(PRESETS).map((p) => `<button type="button" class="preset-card ${cls.preset === p.id ? 'active' : ''}" data-set-preset="${p.id}" role="radio" aria-checked="${cls.preset === p.id}">
          <b>${p.label}</b>
          <span>${p.desc}</span>
          <span class="preset-range mono">低&lt;${p.lowToMedium} · 高≥${p.mediumToHigh} · 置信≥${p.conf}</span>
        </button>`).join('')}
      </div>

      <div class="form-grid-2">
        <label class="field">
          <span>置信度不足时的模糊默认档</span>
          <select class="select sm" data-cls-field="ambiguousDefaultTier" aria-label="模糊默认档">
            <option value="low" ${cls.ambiguousDefaultTier === 'low' ? 'selected' : ''}>低难度（保守省流）</option>
            <option value="medium" ${cls.ambiguousDefaultTier === 'medium' ? 'selected' : ''}>中难度（稳妥推荐）</option>
            <option value="high" ${cls.ambiguousDefaultTier === 'high' ? 'selected' : ''}>高难度（质量优先）</option>
          </select>
        </label>
        <label class="field">
          <span>升至高难后防抖保持轮次</span>
          <select class="select sm" data-cls-field="holdTurnsAfterEscalate" aria-label="防抖保持轮次">
            <option value="0" ${Number(cls.holdTurnsAfterEscalate) === 0 ? 'selected' : ''}>0 轮（关闭防抖，每轮独立判断）</option>
            <option value="1" ${Number(cls.holdTurnsAfterEscalate) === 1 ? 'selected' : ''}>保持 1 轮</option>
            <option value="2" ${Number(cls.holdTurnsAfterEscalate) === 2 ? 'selected' : ''}>保持 2 轮（推荐）</option>
            <option value="3" ${Number(cls.holdTurnsAfterEscalate) === 3 ? 'selected' : ''}>保持 3 轮</option>
            <option value="5" ${Number(cls.holdTurnsAfterEscalate) === 5 ? 'selected' : ''}>保持 5 轮</option>
          </select>
        </label>
      </div>

      <details class="adv-details">
        <summary>
          <span>高级设置：自定义阈值与可选小模型裁判（${judge.enabled ? '小模型裁判已开启' : '默认离线零费用'}）</span>
          <span>▾</span>
        </summary>
        <div class="adv-body">
          <div class="form-grid-2">
            <label class="field">
              <span>低 → 中分界值</span>
              <input class="input sm mono" type="number" step="0.02" min="-0.5" max="0.9" data-cls-num="lowToMedium" value="${cls.lowToMedium}">
            </label>
            <label class="field">
              <span>中 → 高分界值</span>
              <input class="input sm mono" type="number" step="0.02" min="0.05" max="1.5" data-cls-num="mediumToHigh" value="${cls.mediumToHigh}">
            </label>
          </div>
          <div class="policy-row">
            <div>
              <b>低置信度时启用轻量小模型裁判（可选）</b>
              <span>仅在本地评分置信度不足时发起短超时分类请求；超时或失败自动回落模糊默认档。</span>
            </div>
            <button class="switch" type="button" role="switch" aria-checked="${Boolean(judge.enabled)}" data-judge-toggle="enabled" aria-label="启用小模型裁判"></button>
          </div>
          ${judge.enabled ? `<div class="form-grid-2">
            <label class="field">
              <span>裁判小模型</span>
              <select class="select sm" data-judge-model="1" aria-label="选择裁判小模型">
                <option value="">选择快速廉价文本模型…</option>
                ${MODEL_CATALOG.filter((m) => m.valid).map((m) => {
                  const val = `${m.providerId}|${m.modelId}`;
                  const cur = `${judge.providerId}|${judge.modelId}`;
                  return `<option value="${esc(val)}" ${val === cur ? 'selected' : ''}>${esc(m.providerName)} · ${esc(m.displayName)}</option>`;
                }).join('')}
              </select>
            </label>
            <label class="field">
              <span>超时保护（毫秒）</span>
              <input class="input sm mono" type="number" min="500" max="5000" step="100" data-judge-timeout="1" value="${judge.timeoutMs || 1500}">
            </label>
          </div>` : ''}
        </div>
      </details>
    </section>

    <section class="sec-block">
      <div class="sec-head">
        <h4>条件覆写规则（优先级从上到下，首条命中生效）</h4>
        <button class="btn xs" type="button" data-rule-add="1">＋ 新增规则</button>
      </div>
      <div class="rule-list" id="rule-list">
        ${(d.rules || []).length ? d.rules.map((r, idx) => renderRuleRow(r, idx, d.rules.length)).join('') : '<div class="member-empty">尚未配置条件覆写规则，所有请求将直接由本地难度评分器评估。</div>'}
      </div>
    </section>`;
  }

  function renderRuleRow(r, idx, total) {
    const rt = RULE_TYPES.find((x) => x.id === r.when?.type) || RULE_TYPES[0];
    let valHtml = '<span class="rule-arrow-tag">满足条件即触发</span>';
    if (rt.valueKind === 'number') {
      valHtml = `<input class="input sm mono" type="number" min="1" value="${esc(r.when.threshold ?? '')}" placeholder="${esc(rt.placeholder || '')}" data-rule-when-num="${idx}" aria-label="规则 ${idx + 1} 阈值">`;
    } else if (rt.valueKind === 'text') {
      valHtml = `<input class="input sm" type="text" value="${esc(r.when.value ?? '')}" placeholder="${esc(rt.placeholder || '')}" data-rule-when-text="${idx}" aria-label="规则 ${idx + 1} 匹配内容">`;
    }

    return `<div class="rule-card ${r.enabled ? '' : 'off'}">
      <div class="rule-card-top">
        <span class="rule-order">#${idx + 1}</span>
        <input class="input sm rule-name-input" value="${esc(r.name)}" placeholder="规则名称" data-rule-name="${idx}" aria-label="规则 ${idx + 1} 名称">
        <button class="switch" type="button" role="switch" aria-checked="${Boolean(r.enabled)}" data-rule-toggle="${idx}" aria-label="启用规则 ${idx + 1}"></button>
        <button class="icon-btn" type="button" data-rule-move="up" data-idx="${idx}" ${idx === 0 ? 'disabled' : ''} aria-label="上移规则 ${idx + 1}">↑</button>
        <button class="icon-btn" type="button" data-rule-move="down" data-idx="${idx}" ${idx === total - 1 ? 'disabled' : ''} aria-label="下移规则 ${idx + 1}">↓</button>
        <button class="icon-btn danger" type="button" data-rule-del="${idx}" aria-label="删除规则 ${idx + 1}">×</button>
      </div>
      <div class="rule-expr">
        <select class="select sm" data-rule-type="${idx}" aria-label="规则 ${idx + 1} 条件类型">
          ${RULE_TYPES.map((t) => `<option value="${t.id}" ${t.id === rt.id ? 'selected' : ''}>${t.label}</option>`).join('')}
        </select>
        ${valHtml}
        <select class="select sm" data-rule-tier="${idx}" aria-label="规则 ${idx + 1} 目标档位">
          <option value="high" ${r.action?.tier === 'high' ? 'selected' : ''}>→ 高难度档</option>
          <option value="medium" ${r.action?.tier === 'medium' ? 'selected' : ''}>→ 中难度档</option>
          <option value="low" ${r.action?.tier === 'low' ? 'selected' : ''}>→ 低难度档</option>
        </select>
      </div>
    </div>`;
  }

  function renderDrawerSimulatorTab(d) {
    const sim = state.sim;
    const res = simulateRoute(d, sim);
    const stratLabel = STRATEGIES.find((s) => s.id === res.strategy)?.label || res.strategy;

    return `<section class="sec-block">
      <div class="sec-head">
        <h4>模拟任务输入（完全离线，不发起上游请求）</h4>
        <span>一键切换典型样例或自由输入</span>
      </div>
      <div class="sim-presets">
        ${SIM_SAMPLES.map((s) => `<button type="button" class="sim-chip" data-sim-sample="${s.id}">${s.label}</button>`).join('')}
      </div>
      <label class="field">
        <span>模拟提示词</span>
        <textarea class="textarea" id="sim-prompt-input" aria-label="模拟提示词">${esc(sim.prompt)}</textarea>
      </label>
      <div class="sim-signals">
        <label class="field">
          <span>估算上下文长度（tokens）</span>
          <input class="input sm mono" type="number" min="0" step="500" id="sim-tokens-input" value="${sim.tokens}">
        </label>
        <label class="field">
          <span>模拟客户端协议</span>
          <select class="select sm" id="sim-protocol-input" aria-label="模拟客户端协议">
            <option value="any" ${sim.protocol === 'any' ? 'selected' : ''}>不限协议（平台双协议）</option>
            <option value="openai" ${sim.protocol === 'openai' ? 'selected' : ''}>OpenAI（Codex / Grok）</option>
            <option value="anthropic" ${sim.protocol === 'anthropic' ? 'selected' : ''}>Anthropic（Claude CLI）</option>
          </select>
        </label>
        <label class="sig-toggle">
          <span>包含图片附件（校验视觉能力）</span>
          <input type="checkbox" id="sim-image-chk" ${sim.hasImage ? 'checked' : ''}>
        </label>
        <label class="sig-toggle">
          <span>包含工具调用（Agent 模式）</span>
          <input type="checkbox" id="sim-tools-chk" ${sim.hasTools ? 'checked' : ''}>
        </label>
        <label class="field">
          <span>近期工具连续失败次数</span>
          <input class="input sm mono" type="number" min="0" max="10" id="sim-err-input" value="${sim.toolErrors}">
        </label>
      </div>
    </section>

    <section class="sim-result" aria-label="路由试算决策轨迹">
      <div class="sim-result-head">
        <div class="sim-verdict">
          ${res.tier ? `<span class="tier-tag ${res.tier}">判定：${TIER_META[res.tier].label}</span>` : '<span class="mode-badge flat">基础负载池</span>'}
          <b>${res.selected ? `${esc(res.selected.info.providerName)} · ${esc(res.selected.info.displayName)}` : '无可用候选模型（将显式报错）'}</b>
        </div>
        <span class="sim-conf">${res.matchedRule ? '条件规则直达' : res.mode === 'tiered' ? `置信度 ${Math.round(res.confidence * 100)}%` : stratLabel}</span>
      </div>
      <div class="sim-result-body">
        ${res.mode === 'tiered' ? `<div class="trace-step ${res.matchedRule ? 'hit' : ''}">
          <h5>第 1 步 · 条件覆写规则检查</h5>
          <p>${res.matchedRule
            ? `命中规则「<b>${esc(res.matchedRule.name)}</b>」，短路定向至 <b>${TIER_META[res.tier].label}档</b>。`
            : `已按序检查 ${(d.rules || []).filter((r) => r.enabled).length} 条启用规则，均未触发，进入本地多维难度评分。`}</p>
        </div>` : ''}

        ${res.mode === 'tiered' && res.scoreInfo ? `<div class="trace-step ${!res.matchedRule ? 'hit' : ''}">
          <h5>第 2 步 · 本地多维评分（综合得分 <span class="mono">${res.scoreInfo.total}</span> · 分界 ${res.tLow} / ${res.tHigh}）</h5>
          <p>${res.ambiguousFallback
            ? `置信度 ${Math.round(res.confidence * 100)}% 低于阈值 ${Math.round(res.confThresh * 100)}%，已安全回落至模糊默认档（<b>${TIER_META[res.tier].label}</b>）。`
            : `判定为 <b>${TIER_META[res.tier].label}档</b>（档内策略：${stratLabel}${res.defaultEffort ? ` · 建议思考 ${res.defaultEffort}` : ''}）。`}</p>
          <div class="dim-bars">
            ${res.scoreInfo.dims.map((dim) => {
              const contrib = Number((dim.weight * dim.raw).toFixed(3));
              const wPct = Math.min(100, Math.round(Math.abs(dim.raw) * 100));
              return `<div class="dim-item">
                <div class="dim-item-top">
                  <span>${dim.label}</span>
                  <span class="mono">${contrib >= 0 ? '+' : ''}${contrib}</span>
                </div>
                <div class="dim-track"><div class="dim-fill ${dim.raw < 0 ? 'neg' : ''}" style="width:${wPct}%"></div></div>
              </div>`;
            }).join('')}
          </div>
        </div>` : ''}

        <div class="trace-step hit">
          <h5>第 ${res.mode === 'tiered' ? '3' : '1'} 步 · 候选过滤与故障回退链</h5>
          ${res.holdNotice ? `<p>${esc(res.holdNotice)}</p>` : ''}
          <div class="chain-list">
            ${res.chain.length
              ? res.chain.map((c, i) => `${i > 0 ? '<span class="chain-arrow">→</span>' : ''}<span class="chain-node ${i === 0 ? 'primary' : ''}">${i === 0 ? '首选 · ' : `备选 ${i} · `}${esc(c.info.displayName)} <small>(${c.sourceTag})</small></span>`).join('')
              : '<span class="chain-node skipped">没有通过协议/窗口/能力校验的模型，请求将明确报错并保留草稿</span>'}
          </div>
          ${res.skipped.length ? `<p style="margin-top:4px;color:var(--set-warning)">已跳过 ${res.skipped.length} 个不满足硬约束的成员：${res.skipped.map((s) => `${esc(s.label)}（${esc(s.reason)}）`).join('；')}</p>` : ''}
        </div>
      </div>
    </section>`;
  }

  /* =========================================================
     抽屉控制与表单校验
     ========================================================= */
  function openDrawer(group, opts = {}) {
    state.draft = JSON.parse(JSON.stringify(group));
    state.drawerIsNew = Boolean(opts.isNew);
    state.drawerTab = opts.tab || 'tiers';
    state.activeTier = opts.tier || 'high';
    state.drawerOpen = true;
    state.dirty = Boolean(opts.dirty);
    state.drawerError = '';
    renderDrawer();
  }

  function closeDrawer(force = false) {
    if (!force && state.dirty) {
      openConfirm({
        title: '放弃未保存的改动？',
        desc: '当前路由组规则尚未保存，关闭将丢失本轮编辑草稿。',
        okLabel: '放弃并关闭',
        onOk: () => {
          state.drawerOpen = false;
          state.draft = null;
          state.dirty = false;
          renderDrawer();
        },
      });
      return;
    }
    state.drawerOpen = false;
    state.draft = null;
    state.dirty = false;
    state.drawerError = '';
    renderDrawer();
  }

  function saveDraft() {
    const d = state.draft;
    if (!d) return;
    const name = d.name.trim();
    if (!name) {
      state.drawerError = '请填写路由组名称。';
      return renderDrawer();
    }
    if (state.groups.some((g) => g.id !== d.id && g.name.trim().toLowerCase() === name.toLowerCase())) {
      state.drawerError = '路由组名称不能与已有路由组重复。';
      return renderDrawer();
    }
    if (d.mode === 'flat' && !d.members.length) {
      state.drawerError = '基础负载模式至少需要添加 1 个模型。';
      return renderDrawer();
    }
    if (d.mode === 'tiered') {
      const totalTierMembers = d.tiers.low.members.length + d.tiers.medium.members.length + d.tiers.high.members.length;
      if (!totalTierMembers) {
        state.drawerError = '难度分层模式的高/中/低三档合计至少需要添加 1 个模型。';
        return renderDrawer();
      }
      if (d.classifier.preset === 'custom' && Number(d.classifier.lowToMedium) >= Number(d.classifier.mediumToHigh)) {
        state.drawerError = '自定义阈值无效：低→中分界必须小于中→高分界。';
        return renderDrawer();
      }
      if (d.classifier.llmJudge?.enabled && (!d.classifier.llmJudge.providerId || !d.classifier.llmJudge.modelId)) {
        state.drawerError = '已开启小模型裁判，请选择一个可用的文本模型。';
        return renderDrawer();
      }
      for (const r of d.rules || []) {
        if (r.enabled && r.when?.type === 'regex') {
          try {
            new RegExp(String(r.when.value || '').replace(/^\(\?i\)/, ''));
          } catch {
            state.drawerError = `规则「${r.name || '未命名'}」的正则表达式语法无效。`;
            return renderDrawer();
          }
        }
      }
    }

    d.name = name;
    const idx = state.groups.findIndex((g) => g.id === d.id);
    if (idx >= 0) state.groups[idx] = d;
    else state.groups.unshift(d);
    state.drawerOpen = false;
    state.draft = null;
    state.dirty = false;
    state.drawerError = '';
    renderMain();
    renderDrawer();
    showToast('路由组配置已保存（演示）');
  }

  function openConfirm({ title, desc, okLabel, onOk }) {
    state.pendingConfirm = onOk;
    document.getElementById('confirm-title').textContent = title;
    document.getElementById('confirm-desc').textContent = desc;
    document.getElementById('confirm-ok-btn').textContent = okLabel || '确认';
    document.getElementById('confirm-overlay').hidden = false;
  }

  function closeConfirm() {
    state.pendingConfirm = null;
    document.getElementById('confirm-overlay').hidden = true;
  }

  /* =========================================================
     事件绑定
     ========================================================= */
  function getMemberListByScope(scope) {
    if (!state.draft) return null;
    if (scope === 'flat') return state.draft.members;
    if (scope === 'fallback') return state.draft.fallbackPolicy.fallbackMembers;
    if (scope.startsWith('tier:')) {
      const tid = scope.slice(5);
      return state.draft.tiers[tid]?.members || null;
    }
    return null;
  }

  document.addEventListener('click', (e) => {
    const tabBtn = e.target.closest('.route-tab');
    if (tabBtn) {
      state.filter = tabBtn.dataset.filter;
      renderMain();
      return;
    }

    const dtab = e.target.closest('.drawer-subtab');
    if (dtab) {
      state.drawerTab = dtab.dataset.dtab;
      renderDrawer();
      return;
    }

    const modeBtn = e.target.closest('[data-set-mode]');
    if (modeBtn && state.draft) {
      const nextMode = modeBtn.dataset.setMode;
      if (state.draft.mode !== nextMode) {
        if (nextMode === 'tiered' && !state.draft.tiers.medium.members.length && state.draft.members.length) {
          state.draft.tiers.medium.members = JSON.parse(JSON.stringify(state.draft.members));
        } else if (nextMode === 'flat' && !state.draft.members.length) {
          state.draft.members = JSON.parse(JSON.stringify(state.draft.tiers.medium.members.length ? state.draft.tiers.medium.members : state.draft.tiers.high.members));
        }
        state.draft.mode = nextMode;
        if (nextMode === 'flat' && state.drawerTab === 'rules') state.drawerTab = 'tiers';
        state.dirty = true;
        renderDrawer();
      }
      return;
    }

    const tierBtn = e.target.closest('[data-select-tier]');
    if (tierBtn) {
      state.activeTier = tierBtn.dataset.selectTier;
      renderDrawer();
      return;
    }

    const presetBtn = e.target.closest('[data-set-preset]');
    if (presetBtn && state.draft) {
      const p = PRESETS[presetBtn.dataset.setPreset];
      if (p) {
        state.draft.classifier.preset = p.id;
        state.draft.classifier.lowToMedium = p.lowToMedium;
        state.draft.classifier.mediumToHigh = p.mediumToHigh;
        state.draft.classifier.confidenceThreshold = p.conf;
        state.dirty = true;
        renderDrawer();
      }
      return;
    }

    const polBtn = e.target.closest('[data-policy-toggle]');
    if (polBtn && state.draft) {
      const k = polBtn.dataset.policyToggle;
      state.draft.fallbackPolicy[k] = !state.draft.fallbackPolicy[k];
      state.dirty = true;
      renderDrawer();
      return;
    }

    const judgeToggle = e.target.closest('[data-judge-toggle]');
    if (judgeToggle && state.draft) {
      state.draft.classifier.llmJudge.enabled = !state.draft.classifier.llmJudge.enabled;
      state.dirty = true;
      renderDrawer();
      return;
    }

    const memAdd = e.target.closest('[data-mem-add]');
    if (memAdd && state.draft) {
      const sel = document.getElementById(memAdd.dataset.selectId);
      const val = sel?.value;
      if (!val) {
        showToast('请先从下拉列表中选择一个模型');
        return;
      }
      const [providerId, modelId] = val.split('|');
      const list = getMemberListByScope(memAdd.dataset.memAdd);
      if (list) {
        list.push({ providerId, modelId, weight: 50 });
        state.dirty = true;
        state.drawerError = '';
        renderDrawer();
      }
      return;
    }

    const memAct = e.target.closest('[data-mem-act]');
    if (memAct && state.draft) {
      const list = getMemberListByScope(memAct.dataset.scope);
      const idx = Number(memAct.dataset.idx);
      const act = memAct.dataset.memAct;
      if (list) {
        if (act === 'remove') list.splice(idx, 1);
        else if (act === 'up' && idx > 0) [list[idx - 1], list[idx]] = [list[idx], list[idx - 1]];
        else if (act === 'down' && idx < list.length - 1) [list[idx], list[idx + 1]] = [list[idx + 1], list[idx]];
        state.dirty = true;
        renderDrawer();
      }
      return;
    }

    if (e.target.closest('[data-rule-add]') && state.draft) {
      state.draft.rules.push({
        id: `rule-${Date.now().toString(36)}`,
        name: '新建条件规则',
        enabled: true,
        when: { type: 'keyword_any', value: '' },
        action: { kind: 'set_tier', tier: 'high' },
      });
      state.dirty = true;
      renderDrawer();
      return;
    }

    const ruleToggle = e.target.closest('[data-rule-toggle]');
    if (ruleToggle && state.draft) {
      const idx = Number(ruleToggle.dataset.ruleToggle);
      state.draft.rules[idx].enabled = !state.draft.rules[idx].enabled;
      state.dirty = true;
      renderDrawer();
      return;
    }

    const ruleMove = e.target.closest('[data-rule-move]');
    if (ruleMove && state.draft) {
      const idx = Number(ruleMove.dataset.idx);
      const dir = ruleMove.dataset.ruleMove === 'up' ? -1 : 1;
      const to = idx + dir;
      if (to >= 0 && to < state.draft.rules.length) {
        [state.draft.rules[idx], state.draft.rules[to]] = [state.draft.rules[to], state.draft.rules[idx]];
        state.dirty = true;
        renderDrawer();
      }
      return;
    }

    const ruleDel = e.target.closest('[data-rule-del]');
    if (ruleDel && state.draft) {
      state.draft.rules.splice(Number(ruleDel.dataset.ruleDel), 1);
      state.dirty = true;
      renderDrawer();
      return;
    }

    const simChip = e.target.closest('[data-sim-sample]');
    if (simChip) {
      const sample = SIM_SAMPLES.find((s) => s.id === simChip.dataset.simSample);
      if (sample) {
        state.sim.prompt = sample.prompt;
        state.sim.tokens = sample.tokens;
        state.sim.hasImage = sample.hasImage;
        state.sim.hasTools = sample.hasTools;
        state.sim.toolErrors = sample.toolErrors;
        renderDrawer();
      }
      return;
    }

    const actBtn = e.target.closest('[data-act]');
    if (actBtn) {
      const act = actBtn.dataset.act;
      const g = state.groups.find((x) => x.id === actBtn.dataset.id);
      if (!g) return;
      if (act === 'toggle-group') {
        g.enabled = !g.enabled;
        renderMain();
        showToast(g.enabled ? `已启用「${g.name}」` : `已停用「${g.name}」`);
      } else if (act === 'edit-group') {
        openDrawer(g, { tab: 'tiers' });
      } else if (act === 'edit-tier') {
        openDrawer(g, { tab: 'tiers', tier: actBtn.dataset.tier });
      } else if (act === 'sim-group') {
        openDrawer(g, { tab: 'simulator' });
      } else if (act === 'dup-group') {
        const copy = JSON.parse(JSON.stringify(g));
        copy.id = `route-copy-${Date.now().toString(36)}`;
        copy.name = `${g.name}（副本）`;
        state.groups.push(copy);
        renderMain();
        showToast(`已复制路由组「${copy.name}」`);
      } else if (act === 'upgrade-tiered') {
        const up = JSON.parse(JSON.stringify(g));
        up.mode = 'tiered';
        up.tiers.medium.members = JSON.parse(JSON.stringify(up.members));
        openDrawer(up, { tab: 'tiers', tier: 'medium', dirty: true });
      } else if (act === 'del-group') {
        openConfirm({
          title: '删除路由组',
          desc: `确认删除「${g.name}」？已绑定该组的会话将提示失效，不会静默切到组外模型。`,
          okLabel: '确认删除',
          onOk: () => {
            state.groups = state.groups.filter((x) => x.id !== g.id);
            renderMain();
            showToast(`已删除「${g.name}」`);
          },
        });
      }
    }
  });

  document.addEventListener('input', (e) => {
    const t = e.target;
    if (t.id === 'route-search') {
      state.search = t.value;
      renderMain();
      return;
    }
    if (t.dataset.draftField && state.draft) {
      state.draft[t.dataset.draftField] = t.value;
      state.dirty = true;
      state.drawerError = '';
      document.getElementById('drawer-title').textContent = state.draft.name.trim() || '未命名路由组';
      document.getElementById('drawer-dirty-pill').hidden = false;
      document.getElementById('drawer-error').hidden = true;
      return;
    }
    if (t.dataset.memWeight && state.draft) {
      const list = getMemberListByScope(t.dataset.memWeight);
      const idx = Number(t.dataset.idx);
      if (list && list[idx]) {
        list[idx].weight = Math.max(1, Math.min(100, Number(t.value) || 1));
        state.dirty = true;
        document.getElementById('drawer-dirty-pill').hidden = false;
      }
      return;
    }
    if (t.dataset.ruleName !== undefined && state.draft) {
      state.draft.rules[Number(t.dataset.ruleName)].name = t.value;
      state.dirty = true;
      document.getElementById('drawer-dirty-pill').hidden = false;
      return;
    }
    if (t.dataset.ruleWhenNum !== undefined && state.draft) {
      state.draft.rules[Number(t.dataset.ruleWhenNum)].when.threshold = Number(t.value) || 0;
      state.dirty = true;
      document.getElementById('drawer-dirty-pill').hidden = false;
      return;
    }
    if (t.dataset.ruleWhenText !== undefined && state.draft) {
      state.draft.rules[Number(t.dataset.ruleWhenText)].when.value = t.value;
      state.dirty = true;
      document.getElementById('drawer-dirty-pill').hidden = false;
      return;
    }
    if (t.dataset.clsNum && state.draft) {
      state.draft.classifier.preset = 'custom';
      state.draft.classifier[t.dataset.clsNum] = Number(t.value);
      state.dirty = true;
      document.getElementById('drawer-dirty-pill').hidden = false;
      return;
    }
    if (t.dataset.judgeTimeout && state.draft) {
      state.draft.classifier.llmJudge.timeoutMs = Number(t.value) || 1500;
      state.dirty = true;
      document.getElementById('drawer-dirty-pill').hidden = false;
      return;
    }
    if (t.id === 'sim-prompt-input') {
      state.sim.prompt = t.value;
      // 仅更新试算结果卡，避免重绘 textarea 丢失光标与选区
      refreshSimResultOnly();
      return;
    }
    if (t.id === 'sim-tokens-input') {
      state.sim.tokens = Number(t.value) || 0;
      refreshSimResultOnly();
      return;
    }
    if (t.id === 'sim-err-input') {
      state.sim.toolErrors = Number(t.value) || 0;
      refreshSimResultOnly();
      return;
    }
  });

  function refreshSimResultOnly() {
    if (!state.draft || state.drawerTab !== 'simulator') return;
    const container = document.querySelector('.sim-result');
    if (!container) return;
    const tmp = document.createElement('div');
    tmp.innerHTML = renderDrawerSimulatorTab(state.draft);
    const nextRes = tmp.querySelector('.sim-result');
    if (nextRes) container.replaceWith(nextRes);
  }

  document.addEventListener('change', (e) => {
    const t = e.target;
    if (t.dataset.draftField === 'strategy' && state.draft) {
      state.draft.strategy = t.value;
      state.dirty = true;
      renderDrawer();
      return;
    }
    if (t.dataset.tierField && state.draft) {
      state.draft.tiers[t.dataset.tier][t.dataset.tierField] = t.value;
      state.dirty = true;
      renderDrawer();
      return;
    }
    if (t.dataset.clsField && state.draft) {
      state.draft.classifier[t.dataset.clsField] = t.dataset.clsField === 'holdTurnsAfterEscalate' ? Number(t.value) : t.value;
      state.dirty = true;
      renderDrawer();
      return;
    }
    if (t.dataset.judgeModel && state.draft) {
      const [providerId = '', modelId = ''] = t.value.split('|');
      state.draft.classifier.llmJudge.providerId = providerId;
      state.draft.classifier.llmJudge.modelId = modelId;
      state.dirty = true;
      renderDrawer();
      return;
    }
    if (t.dataset.ruleType !== undefined && state.draft) {
      const idx = Number(t.dataset.ruleType);
      const nextType = t.value;
      const meta = RULE_TYPES.find((x) => x.id === nextType);
      state.draft.rules[idx].when = meta?.valueKind === 'number'
        ? { type: nextType, threshold: Number(meta.placeholder || 2) }
        : meta?.valueKind === 'text'
          ? { type: nextType, value: '' }
          : { type: nextType };
      state.dirty = true;
      renderDrawer();
      return;
    }
    if (t.dataset.ruleTier !== undefined && state.draft) {
      state.draft.rules[Number(t.dataset.ruleTier)].action = { kind: 'set_tier', tier: t.value };
      state.dirty = true;
      renderDrawer();
      return;
    }
    if (t.id === 'sim-protocol-input') {
      state.sim.protocol = t.value;
      refreshSimResultOnly();
      return;
    }
    if (t.id === 'sim-image-chk') {
      state.sim.hasImage = t.checked;
      refreshSimResultOnly();
      return;
    }
    if (t.id === 'sim-tools-chk') {
      state.sim.hasTools = t.checked;
      refreshSimResultOnly();
      return;
    }
  });

  document.getElementById('new-group-btn').addEventListener('click', () => {
    openDrawer(createEmptyGroup(), { isNew: true, tab: 'tiers', tier: 'medium' });
  });
  document.getElementById('empty-new-btn').addEventListener('click', () => {
    openDrawer(createEmptyGroup(), { isNew: true, tab: 'tiers', tier: 'medium' });
  });
  document.getElementById('empty-clear-btn').addEventListener('click', () => {
    state.filter = 'all';
    state.search = '';
    document.getElementById('route-search').value = '';
    renderMain();
  });
  document.getElementById('quick-sim-btn').addEventListener('click', () => {
    const first = state.groups.find((g) => g.mode === 'tiered') || state.groups[0];
    if (!first) return showToast('请先创建一个路由组');
    openDrawer(first, { tab: 'simulator' });
  });
  document.getElementById('retry-read-btn').addEventListener('click', () => {
    state.readError = false;
    renderMain();
    showToast('已重新读取模型路由配置');
  });

  document.getElementById('drawer-close-btn').addEventListener('click', () => closeDrawer(false));
  document.getElementById('drawer-cancel-btn').addEventListener('click', () => closeDrawer(false));
  document.getElementById('drawer-save-btn').addEventListener('click', saveDraft);
  document.getElementById('drawer-backdrop').addEventListener('mousedown', (e) => {
    if (e.target === e.currentTarget) closeDrawer(false);
  });

  document.getElementById('confirm-cancel-btn').addEventListener('click', closeConfirm);
  document.getElementById('confirm-ok-btn').addEventListener('click', () => {
    const fn = state.pendingConfirm;
    closeConfirm();
    if (fn) fn();
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (!document.getElementById('confirm-overlay').hidden) {
        closeConfirm();
      } else if (state.drawerOpen) {
        closeDrawer(false);
      }
    }
  });

  /* =========================================================
     设计评审场景切换（URL 参数 & 顶部选择器）
     ========================================================= */
  function applyScene(scene) {
    document.getElementById('toast-host').innerHTML = '';
    state.groups = initialGroups();
    state.filter = 'all';
    state.search = '';
    state.readError = false;
    state.drawerOpen = false;
    state.draft = null;
    state.dirty = false;
    state.drawerError = '';
    document.getElementById('route-search').value = '';
    document.documentElement.setAttribute('data-theme', scene === 'dark' ? 'dark' : 'light');

    if (scene === 'drawer-tiers') {
      openDrawer(state.groups[0], { tab: 'tiers', tier: 'medium' });
    } else if (scene === 'drawer-rules') {
      openDrawer(state.groups[0], { tab: 'rules' });
    } else if (scene === 'drawer-simulator') {
      state.sim = {
        prompt: SIM_SAMPLES[2].prompt,
        tokens: SIM_SAMPLES[2].tokens,
        hasImage: false,
        hasTools: true,
        toolErrors: 0,
        protocol: 'openai',
      };
      openDrawer(state.groups[0], { tab: 'simulator' });
    } else if (scene === 'drawer-flat') {
      openDrawer(state.groups[2], { tab: 'tiers' });
    } else if (scene === 'drawer-new') {
      openDrawer(createEmptyGroup(), { isNew: true, tab: 'tiers', tier: 'low' });
    } else if (scene === 'invalid-state') {
      state.readError = true;
    } else if (scene === 'empty') {
      state.groups = [];
    }

    const sel = document.getElementById('scene-select');
    if (sel && sel.value !== scene) sel.value = scene;
    renderMain();
    renderDrawer();
  }

  document.getElementById('scene-select').addEventListener('change', (e) => applyScene(e.target.value));
  document.getElementById('theme-toggle').addEventListener('click', () => {
    const cur = document.documentElement.getAttribute('data-theme');
    document.documentElement.setAttribute('data-theme', cur === 'dark' ? 'light' : 'dark');
  });

  /* 初始化 URL 参数 */
  const params = new URLSearchParams(location.search);
  const initScene = params.get('scene') || 'default';
  const initTheme = params.get('theme');
  applyScene(initScene);
  if (initTheme === 'dark' || initTheme === 'light') {
    document.documentElement.setAttribute('data-theme', initTheme);
  }

  window.__CR161__ = { state, applyScene, simulateRoute };
})();
