/* UI-CR164-v4：设置中心 · 能力管理统一重设计（CR-175 页签与搜索/筛选分行，操作栏右对齐；tab 栏有分割线、操作栏无分割线；纯内存合成演示，不调用真实业务执行） */
(function () {
  'use strict';

  const ICONS = {
    plus: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>',
    scan: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" aria-hidden="true"><path d="M3 7V5a2 2 0 0 1 2-2h2"/><path d="M17 3h2a2 2 0 0 1 2 2v2"/><path d="M21 17v2a2 2 0 0 1-2 2h-2"/><path d="M7 21H5a2 2 0 0 1-2-2v-2"/><circle cx="12" cy="12" r="3"/></svg>',
    code: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" aria-hidden="true"><polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/></svg>',
    search: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>',
    spark: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="m12 3-1.912 5.813a2 2 0 0 1-1.275 1.275L3 12l5.813 1.912a2 2 0 0 1 1.275 1.275L12 21l1.912-5.813a2 2 0 0 1 1.275-1.275L21 12l-5.813-1.912a2 2 0 0 1-1.275-1.275L12 3Z"/></svg>',
    fileCode: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2z"/><polyline points="14 2 14 8 20 8"/><path d="m10 13-2 2 2 2"/><path d="m14 17 2-2-2-2"/></svg>',
    db: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M3 5v14a9 3 0 0 0 18 0V5"/><path d="M3 12a9 3 0 0 0 18 0"/></svg>',
    shield: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>',
    terminal: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><polyline points="4 17 10 11 4 5"/><line x1="12" y1="19" x2="20" y2="19"/></svg>',
    globe: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20"/><path d="M2 12h20"/></svg>',
    plug: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M12 22v-5"/><path d="M9 8V2"/><path d="M15 8V2"/><path d="M18 8v5a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V8Z"/></svg>',
    wrench: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/></svg>',
    book: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H20v20H6.5a2.5 2.5 0 0 1 0-5H20"/></svg>',
    server: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><rect x="2" y="3" width="20" height="8" rx="2"/><rect x="2" y="13" width="20" height="8" rx="2"/><line x1="6" y1="7" x2="6.01" y2="7"/><line x1="6" y1="17" x2="6.01" y2="17"/></svg>',
    folder: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/></svg>',
    layers: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><polygon points="12 2 2 7 12 12 22 7 12 2"/><polyline points="2 17 12 22 22 17"/><polyline points="2 12 12 17 22 12"/></svg>',
    chevRight: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><polyline points="9 18 15 12 9 6"/></svg>',
    chevUp: '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" aria-hidden="true"><polyline points="18 15 12 9 6 15"/></svg>',
    chevDown: '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" aria-hidden="true"><polyline points="6 9 12 15 18 9"/></svg>',
    grip: '<svg width="12" height="14" viewBox="0 0 12 16" fill="currentColor" aria-hidden="true"><circle cx="3.5" cy="3" r="1.2"/><circle cx="8.5" cy="3" r="1.2"/><circle cx="3.5" cy="8" r="1.2"/><circle cx="8.5" cy="8" r="1.2"/><circle cx="3.5" cy="13" r="1.2"/><circle cx="8.5" cy="13" r="1.2"/></svg>',
    trash: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></svg>',
    play: '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><polygon points="5 3 19 12 5 21 5 3"/></svg>',
    info: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" aria-hidden="true"><circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/></svg>',
    arrowRight: '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><line x1="5" y1="12" x2="19" y2="12"/><polyline points="12 5 19 12 12 19"/></svg>',
    refresh: '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>',
    expandAll: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" aria-hidden="true"><polyline points="7 8 12 3 17 8"/><polyline points="7 16 12 21 17 16"/></svg>',
  };

  const AUTH_LABELS = {
    unauthenticated: '未授权',
    pending: '待回调',
    authenticated: '已授权',
    expired: '已过期',
    revoked: '已撤权',
    error: '授权失败',
  };

  const RISK_LABELS = { low: '低', medium: '中', high: '高' };

  const MARKETS = [
    { id: 'zh-CN', label: 'zh-CN · 中国大陆' },
    { id: 'zh-TW', label: 'zh-TW · 中国台湾' },
    { id: 'en-US', label: 'en-US · 美国' },
    { id: 'ja-JP', label: 'ja-JP · 日本' },
  ];

  const ENGINE_META = {
    bing: { id: 'bing', name: 'Bing', code: 'B', free: true, desc: '默认引擎，中文语义与文档检索表现稳定；无需 API Key。' },
    ddg: { id: 'ddg', name: 'DuckDuckGo', code: 'D', free: true, desc: '免 Key 备用源；偶发反爬限流，失败时自动降级到下一启用引擎。' },
    tavily: { id: 'tavily', name: 'Tavily', code: 'T', free: false, desc: 'AI 摘要与时间范围过滤友好；未配置 API Key 时测试与调用自动跳过。' },
    keenable: { id: 'keenable', name: 'Keenable', code: 'K', free: false, publicTier: true, desc: 'AI 原生独立搜索索引；未配置 API Key 时走公共档（按 IP 限流），配置后额度更高。' },
  };

  // 引擎密钥状态：free=免 Key；configured=已配置或草稿填写；public=可走公共档；missing=未配置将跳过。
  function engineKeyState(id) {
    const meta = ENGINE_META[id];
    if (!meta) return 'missing';
    if (meta.free) return 'free';
    if (id === 'keenable') {
      return (data.searchSaved.hasKeenableKey || searchDraft.keenableKey.trim()) ? 'configured' : 'public';
    }
    if (id === 'tavily') {
      return (data.searchSaved.hasTavilyKey || searchDraft.tavilyKey.trim()) ? 'configured' : 'missing';
    }
    return 'missing';
  }

  function makeInitialData() {
    return {
      skills: [
        {
          name: 'code-review-strict',
          displayName: '代码严格审查',
          description: '按架构边界、并发安全、空指针风险与测试回归覆盖逐项检查当前改动，并输出可定位行号的修订建议清单。',
          origin: 'managed',
          sourceHint: '受管副本 · 来自 ~/.claude/skills',
          sizeText: '2.6 KB',
          enabled: true,
          tone: 'blue',
          icon: 'fileCode',
          content: '# 代码严格审查（/code-review-strict）\n\n## 目标\n聚焦高风险逻辑缺陷、资源泄漏与边界条件，不输出泛泛风格点评。\n\n## 检查步骤\n1. 先确认 git diff 影响范围与受影响模块边界。\n2. 逐文件核查错误处理、异步竞态、权限边界与状态一致。\n3. 对每个发现标注 `文件:行号`、触发路径与最小修复方案。',
        },
        {
          name: 'sql-migration-audit',
          displayName: 'SQL 迁移与索引核查',
          description: '在执行表结构变更前核查锁表风险、回滚脚本、索引选择性及存量数据兼容窗口，防止线上慢查询。',
          origin: 'local',
          sourceHint: '本地自建 · 受管技能目录',
          sizeText: '1.9 KB',
          enabled: true,
          tone: 'teal',
          icon: 'db',
          content: '# SQL 迁移与索引核查（/sql-migration-audit）\n\n- 禁止在未说明停机窗口的情况下对大表执行全表重写。\n- 每次新增字段必须写明默认值、可空性与向前兼容策略。\n- 输出迁移前备份指令与验证 SQL。',
        },
        {
          name: 'release-checklist',
          displayName: '发布前回归核对',
          description: '梳理构建产物、版本号、变更日志、迁移顺序与应急回退预案，确保每次发版具备可复核交付证据。',
          origin: 'managed',
          sourceHint: '受管副本 · 来自 ~/.codex/skills',
          sizeText: '3.1 KB',
          enabled: true,
          tone: 'violet',
          icon: 'shield',
          content: '# 发布前回归核对（/release-checklist）\n\n1. 校验版本号与构建指纹。\n2. 核对关键回归测试通过率与未验证边界。\n3. 确认数据备份路径与一键回退步骤。',
        },
        {
          name: 'api-contract-doc',
          displayName: '接口契约同步文档',
          description: '根据前后端 DTO 与 IPC 命令定义自动提炼请求参数、错误码与兼容性说明，保持 LLD 与代码同步。',
          origin: 'local',
          sourceHint: '本地自建 · 受管技能目录',
          sizeText: '1.4 KB',
          enabled: false,
          tone: 'amber',
          icon: 'spark',
          content: '# 接口契约同步文档（/api-contract-doc）\n\n读取目标接口定义并按「入参 / 出参 / 错误码 / 兼容策略」四段整理文档。',
        },
      ],
      skillScanGroups: [
        {
          agent: 'Claude Code',
          root: 'C:\\Users\\demo\\.claude\\skills',
          exists: true,
          items: [
            { slug: 'code-review-strict', name: '代码严格审查', description: '按安全与并发边界逐项审查 diff', source: 'claude:code-review-strict', imported: true },
            { slug: 'perf-flamegraph', name: '性能热点定位', description: '结合采样数据与调用栈分析 CPU/内存瓶颈', source: 'claude:perf-flamegraph', imported: false },
          ],
        },
        {
          agent: 'Codex',
          root: 'C:\\Users\\demo\\.codex\\skills',
          exists: true,
          items: [
            { slug: 'release-checklist', name: '发布前回归核对', description: '发布前构建、迁移与回退检查', source: 'codex:release-checklist', imported: true },
            { slug: 'rust-unsafe-audit', name: 'Rust 内存安全审计', description: '逐行核查 FFI、unsafe 块与生命周期不变式', source: 'codex:rust-unsafe-audit', imported: false },
          ],
        },
        {
          agent: 'ZCode',
          root: 'C:\\Users\\demo\\.zcode\\skills',
          exists: false,
          items: [],
        },
      ],
      mcps: [
        {
          id: 'mcp-1',
          name: 'workspace-files',
          transport: 'stdio',
          command: 'npx',
          args: ['-y', '@modelcontextprotocol/server-filesystem', 'D:\\workspace\\demo'],
          env: { LOG_LEVEL: 'warn' },
          url: '',
          enabled: true,
          authMode: 'oauth',
          authStatus: 'unauthenticated',
          allowInsecureLocalTls: false,
          verifyState: 'ok',
          verifyText: '已连接 · 8 个工具',
          tools: [
            { name: 'read_text_file', description: '读取授权工作目录中的 UTF-8 文本文件' },
            { name: 'list_directory', description: '列出指定目录的子文件与子目录结构' },
            { name: 'search_files', description: '按 glob 规则递归搜索工作区文件路径' },
          ],
        },
        {
          id: 'mcp-2',
          name: 'linear-issues',
          transport: 'http',
          command: '',
          args: [],
          env: {},
          url: 'https://mcp.linear.app/mcp',
          enabled: true,
          authMode: 'oauth',
          authStatus: 'authenticated',
          allowInsecureLocalTls: false,
          verifyState: 'ok',
          verifyText: '已连接 · 6 个工具',
          tools: [
            { name: 'list_issues', description: '按团队与迭代检索 Linear 研发工单' },
            { name: 'update_issue_state', description: '更新工单状态并附带验证说明' },
          ],
        },
        {
          id: 'mcp-3',
          name: 'obsidian-vault',
          transport: 'http',
          command: '',
          args: [],
          env: {},
          url: 'https://127.0.0.1:27124/mcp',
          enabled: true,
          authMode: 'oauth',
          authStatus: 'unauthenticated',
          allowInsecureLocalTls: true,
          verifyState: 'idle',
          verifyText: '未验证连接',
          tools: [],
        },
        {
          id: 'mcp-4',
          name: 'postgres-readonly',
          transport: 'stdio',
          command: 'uvx',
          args: ['mcp-server-postgres', 'postgresql://readonly@127.0.0.1:5432/demo'],
          env: { PGSSLMODE: 'prefer' },
          url: '',
          enabled: false,
          authMode: 'none',
          authStatus: 'unauthenticated',
          allowInsecureLocalTls: false,
          verifyState: 'error',
          verifyText: '连接失败',
          tools: [],
        },
      ],
      mcpScanGroups: [
        {
          agent: 'Claude Code',
          root: 'C:\\Users\\demo\\.claude.json',
          exists: true,
          items: [
            { agent: 'Claude Code', name: 'workspace-files', transport: 'stdio', command: 'npx -y @modelcontextprotocol/server-filesystem', envKeys: ['LOG_LEVEL'], imported: true },
            { agent: 'Claude Code', name: 'github-mcp', transport: 'http', url: 'https://api.githubcopilot.com/mcp/', envKeys: ['GITHUB_PAT'], imported: false },
          ],
        },
        {
          agent: 'Codex',
          root: 'C:\\Users\\demo\\.codex\\config.toml',
          exists: true,
          items: [
            { agent: 'Codex', name: 'sqlite-local', transport: 'stdio', command: 'uvx mcp-server-sqlite --db-path data.db', envKeys: [], imported: false },
          ],
        },
        {
          agent: 'ZCode',
          root: 'C:\\Users\\demo\\.zcode\\mcp.json',
          exists: false,
          items: [],
        },
      ],
      builtinToolsEnabled: true,
      builtinToolGroups: [
        {
          id: 'builtin:basic',
          name: '基础',
          tone: 'blue',
          icon: 'wrench',
          tools: [
            { name: 'fs.read', risk: 'low', desc: '只读查看项目绑定目录内的文件内容与行号区间', enabled: true },
            { name: 'fs.write', risk: 'medium', desc: '在已授权项目目录内写入或修订文件内容（保留变更前备份）', enabled: true },
            { name: 'workbench.list_projects', risk: 'low', desc: '获取工作台项目清单、路径与基础元数据', enabled: true },
            { name: 'workbench.get_workspace_info', risk: 'low', desc: '读取当前活动项目的分支与绑定上下文', enabled: true },
          ],
        },
        {
          id: 'builtin:search',
          name: '搜索',
          tone: 'teal',
          icon: 'search',
          tools: [
            { name: 'fs.grep', risk: 'low', desc: '在项目绑定根目录下按正则快速检索源码正文', enabled: true },
            { name: 'fs.glob', risk: 'low', desc: '按路径模式匹配项目文件与目录清单', enabled: true },
            { name: 'web.search', risk: 'low', desc: '按「搜索」页签引擎回退链执行联网检索', enabled: true },
            { name: 'web.fetch', risk: 'medium', desc: '抓取指定网页正文并转为纯文本/Markdown（不可信输入隔离）', enabled: true },
            { name: 'web.screenshot', risk: 'medium', desc: '对指定网页截取可视区域图像并保存为会话附件', enabled: true },
          ],
        },
        {
          id: 'builtin:requirements',
          name: '项目与需求',
          tone: 'violet',
          icon: 'layers',
          tools: [
            { name: 'workbench.requirement_list', risk: 'low', desc: '列出项目内史诗、特性与用户故事树形结构', enabled: true },
            { name: 'workbench.requirement_read', risk: 'low', desc: '读取指定需求实体的完整正文与验收标准', enabled: true },
            { name: 'workbench.requirement_write', risk: 'medium', desc: '新建或修订受管需求正文与父子关联记录', enabled: true },
            { name: 'workbench.requirement_status', risk: 'low', desc: '查看或更新用户故事当前状态与验收结论摘要', enabled: true },
            { name: 'workbench.dispatch_work', risk: 'high', desc: '向子智能体或编排流程派发独立任务（受权限策略约束）', enabled: false },
          ],
        },
        {
          id: 'builtin:knowledge',
          name: '知识库',
          tone: 'green',
          icon: 'book',
          tools: [
            { name: 'knowledge.list', risk: 'low', desc: '列出当前项目已授权访问的知识库目录清单', enabled: true },
            { name: 'knowledge.search', risk: 'low', desc: '在已授权知识库中执行全文与语义混合检索', enabled: true },
            { name: 'knowledge.read', risk: 'low', desc: '按文档路径读取知识库正文与章节片段', enabled: true },
            { name: 'knowledge.list_kbs', risk: 'low', desc: '列出本机全部知识库及其对当前项目的授权状态', enabled: true },
            { name: 'workbench.set_kb_grant', risk: 'medium', desc: '为项目新增、调整或回收知识库只读检索授权', enabled: true },
          ],
        },
        {
          id: 'builtin:servers',
          name: '服务器',
          tone: 'amber',
          icon: 'server',
          tools: [
            { name: 'workbench.server_list', risk: 'low', desc: '查看已登记主机列表与最新硬件采样摘要', enabled: true },
            { name: 'workbench.server_read_file', risk: 'medium', desc: '通过受管 SSH 通道只读拉取远端主机文件内容', enabled: true },
            { name: 'ssh.exec', risk: 'high', desc: '在目标主机执行受控远端命令（高风险命令强制审批门禁）', enabled: false },
          ],
        },
      ],
      searchSaved: {
        engines: ['bing', 'ddg'],
        allEngines: ['bing', 'ddg', 'tavily', 'keenable'],
        timeoutSec: 20,
        maxResults: 10,
        cacheTtl: 5,
        safeSearch: 'off',
        market: 'zh-CN',
        webFetch: true,
        tavilyBase: 'https://api.tavily.com',
        hasTavilyKey: false,
        keenableBase: 'https://api.keenable.ai',
        hasKeenableKey: false,
      },
    };
  }

  let data = makeInitialData();
  let searchDraft = Object.assign({}, data.searchSaved, { engines: data.searchSaved.engines.slice(), tavilyKey: '', keenableKey: '' });

  const ui = {
    tab: 'skill',
    skillQuery: '',
    skillFilter: 'all',
    mcpQuery: '',
    mcpFilter: 'all',
    mcpHighlightId: null,
    toolQuery: '',
    toolRisk: 'all',
    openToolGroups: new Set(),
    searchExpandedEngine: null,
    searchDisclosureOpen: false,
    searchTests: {},
    searchTesting: false,
    searchTestTimer: null,
    loadError: false,
    drawer: null, // { kind: 'skill-edit'|'skill-folder'|'skill-scan'|'mcp-edit'|'mcp-scan', ... }
    confirmDeleteMcpId: null,
  };

  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  function toast(msg) {
    const host = $('toast-host');
    const el = document.createElement('div');
    el.className = 'toast-item';
    el.textContent = msg;
    host.appendChild(el);
    window.setTimeout(() => { el.remove(); }, 2200);
  }

  function countToolStats() {
    let total = 0, enabled = 0;
    data.builtinToolGroups.forEach((g) => {
      g.tools.forEach((t) => { total += 1; if (t.enabled) enabled += 1; });
    });
    const mcpTools = data.mcps.reduce((sum, m) => sum + m.tools.length, 0);
    return { total, enabled, mcpTools };
  }

  function isSearchDirty() {
    const s = data.searchSaved;
    const d = searchDraft;
    return JSON.stringify(s.engines) !== JSON.stringify(d.engines)
      || s.timeoutSec !== d.timeoutSec
      || s.maxResults !== d.maxResults
      || s.cacheTtl !== d.cacheTtl
      || s.safeSearch !== d.safeSearch
      || s.market !== d.market
      || s.webFetch !== d.webFetch
      || s.tavilyBase !== d.tavilyBase
      || Boolean(d.tavilyKey.trim())
      || s.keenableBase !== d.keenableBase
      || Boolean(d.keenableKey.trim());
  }

  function renderCounts() {
    $('tab-count-skill').textContent = String(data.skills.length);
    $('tab-count-mcp').textContent = String(data.mcps.length);
    const ts = countToolStats();
    $('tab-count-tool').textContent = `${data.builtinToolsEnabled ? ts.enabled : 0}/${ts.total}`;
    $('tab-count-search').textContent = `${searchDraft.engines.length}/${searchDraft.allEngines.length}`;
    document.querySelectorAll('.cap-tab').forEach((btn) => {
      btn.setAttribute('aria-selected', btn.dataset.tab === ui.tab ? 'true' : 'false');
    });
  }

  function renderHeadActions() {
    const host = $('head-actions');
    if (ui.tab === 'skill') {
      host.innerHTML = `
        <button class="btn sm" type="button" id="act-skill-scan">${ICONS.scan} 扫描导入</button>
        <button class="btn sm primary" type="button" id="act-skill-add">${ICONS.plus} 添加技能</button>`;
      $('act-skill-scan').onclick = () => openSkillScan();
      $('act-skill-add').onclick = () => openSkillAdd('folder');
      return;
    }
    if (ui.tab === 'mcp') {
      host.innerHTML = `
        <button class="btn sm" type="button" id="act-mcp-scan">${ICONS.scan} 扫描导入</button>
        <button class="btn sm" type="button" id="act-mcp-json">${ICONS.code} JSON 导入</button>
        <button class="btn sm primary" type="button" id="act-mcp-add">${ICONS.plus} 添加 MCP</button>`;
      $('act-mcp-scan').onclick = () => openMcpScan();
      $('act-mcp-json').onclick = () => openMcpEditor(null, true);
      $('act-mcp-add').onclick = () => openMcpEditor(null, false);
      return;
    }
    if (ui.tab === 'tool') {
      const allIds = [...data.builtinToolGroups.map((g) => g.id), ...data.mcps.map((m) => 'mcp:' + m.id)];
      const allOpen = allIds.length > 0 && allIds.every((id) => ui.openToolGroups.has(id));
      const ts = countToolStats();
      host.innerHTML = `
        <button class="btn sm" type="button" id="act-tool-expand">${ICONS.expandAll} ${allOpen ? '全部收起' : '全部展开'}</button>
        <div class="master-pill${data.builtinToolsEnabled ? '' : ' is-off'}">
          <span>工作台工具</span>
          <b>${data.builtinToolsEnabled ? `${ts.enabled}/${ts.total}` : '已关闭'}</b>
          <button class="cap-switch" type="button" role="switch" id="act-tool-master"
            aria-checked="${data.builtinToolsEnabled ? 'true' : 'false'}"
            aria-label="启用 AI 工作台工具"></button>
        </div>`;
      $('act-tool-expand').onclick = () => {
        if (allOpen) ui.openToolGroups.clear();
        else allIds.forEach((id) => ui.openToolGroups.add(id));
        renderAll();
      };
      $('act-tool-master').onclick = () => {
        data.builtinToolsEnabled = !data.builtinToolsEnabled;
        toast(data.builtinToolsEnabled ? '已启用 AI 工作台工具' : '已全局关闭 AI 工作台工具');
        renderAll();
      };
      return;
    }
    if (ui.tab === 'search') {
      const canTest = searchDraft.engines.length > 0 && !ui.searchTesting;
      host.innerHTML = `
        <button class="btn sm" type="button" id="act-search-test-all" ${canTest ? '' : 'disabled'}>
          ${ICONS.play} ${ui.searchTesting ? '测试中…' : '测试全部引擎'}
        </button>`;
      $('act-search-test-all').onclick = () => runSearchTests(searchDraft.engines.slice());
    }
  }

  function renderToolbarRight() {
    const host = $('toolbar-right');
    if (ui.tab === 'skill') {
      const existingInput = host.querySelector('#cap-search-input[data-for="skill"]');
      if (!existingInput) {
        host.innerHTML = `
          <div class="seg-group" role="group" aria-label="技能状态筛选">
            <button class="seg-btn${ui.skillFilter === 'all' ? ' active' : ''}" type="button" data-sf="all">全部</button>
            <button class="seg-btn${ui.skillFilter === 'enabled' ? ' active' : ''}" type="button" data-sf="enabled">已启用</button>
            <button class="seg-btn${ui.skillFilter === 'disabled' ? ' active' : ''}" type="button" data-sf="disabled">已停用</button>
          </div>
          <div class="cap-search-wrap">
            ${ICONS.search}
            <input class="cap-search" id="cap-search-input" data-for="skill" type="search" placeholder="搜索技能名称、/标识或描述…" aria-label="搜索技能" value="${esc(ui.skillQuery)}">
          </div>`;
        host.querySelectorAll('[data-sf]').forEach((b) => {
          b.onclick = () => { ui.skillFilter = b.dataset.sf; renderToolbarRight(); renderPanel(); };
        });
        host.querySelector('#cap-search-input').oninput = (e) => {
          ui.skillQuery = e.target.value;
          renderPanel();
        };
      } else {
        host.querySelectorAll('[data-sf]').forEach((b) => b.classList.toggle('active', b.dataset.sf === ui.skillFilter));
        if (existingInput.value !== ui.skillQuery) existingInput.value = ui.skillQuery;
      }
      return;
    }

    if (ui.tab === 'mcp') {
      const existingInput = host.querySelector('#cap-search-input[data-for="mcp"]');
      if (!existingInput) {
        host.innerHTML = `
          <div class="seg-group" role="group" aria-label="传输协议筛选">
            <button class="seg-btn${ui.mcpFilter === 'all' ? ' active' : ''}" type="button" data-mf="all">全部</button>
            <button class="seg-btn${ui.mcpFilter === 'stdio' ? ' active' : ''}" type="button" data-mf="stdio">STDIO</button>
            <button class="seg-btn${ui.mcpFilter === 'http' ? ' active' : ''}" type="button" data-mf="http">HTTP</button>
          </div>
          <div class="cap-search-wrap">
            ${ICONS.search}
            <input class="cap-search" id="cap-search-input" data-for="mcp" type="search" placeholder="搜索服务器名、命令或地址…" aria-label="搜索 MCP" value="${esc(ui.mcpQuery)}">
          </div>`;
        host.querySelectorAll('[data-mf]').forEach((b) => {
          b.onclick = () => { ui.mcpFilter = b.dataset.mf; renderToolbarRight(); renderPanel(); };
        });
        host.querySelector('#cap-search-input').oninput = (e) => {
          ui.mcpQuery = e.target.value;
          renderPanel();
        };
      } else {
        host.querySelectorAll('[data-mf]').forEach((b) => b.classList.toggle('active', b.dataset.mf === ui.mcpFilter));
        if (existingInput.value !== ui.mcpQuery) existingInput.value = ui.mcpQuery;
      }
      return;
    }

    if (ui.tab === 'tool') {
      const existingInput = host.querySelector('#cap-search-input[data-for="tool"]');
      if (!existingInput) {
        host.innerHTML = `
          <div class="seg-group" role="group" aria-label="风险等级筛选">
            <button class="seg-btn${ui.toolRisk === 'all' ? ' active' : ''}" type="button" data-tf="all">全部风险</button>
            <button class="seg-btn${ui.toolRisk === 'low' ? ' active' : ''}" type="button" data-tf="low">低</button>
            <button class="seg-btn${ui.toolRisk === 'medium' ? ' active' : ''}" type="button" data-tf="medium">中</button>
            <button class="seg-btn${ui.toolRisk === 'high' ? ' active' : ''}" type="button" data-tf="high">高</button>
          </div>
          <div class="cap-search-wrap">
            ${ICONS.search}
            <input class="cap-search" id="cap-search-input" data-for="tool" type="search" placeholder="搜索工具名称或功能说明…" aria-label="搜索工具" value="${esc(ui.toolQuery)}">
          </div>`;
        host.querySelectorAll('[data-tf]').forEach((b) => {
          b.onclick = () => { ui.toolRisk = b.dataset.tf; renderToolbarRight(); renderPanel(); };
        });
        host.querySelector('#cap-search-input').oninput = (e) => {
          ui.toolQuery = e.target.value;
          renderPanel();
        };
      } else {
        host.querySelectorAll('[data-tf]').forEach((b) => b.classList.toggle('active', b.dataset.tf === ui.toolRisk));
        if (existingInput.value !== ui.toolQuery) existingInput.value = ui.toolQuery;
      }
      return;
    }

    if (ui.tab === 'search') {
      const ids = Object.keys(ui.searchTests);
      let cls = '';
      let dotCls = '';
      let text = '测试使用已保存配置 · 结果显示在对应引擎下方';
      if (ui.searchTesting) {
        cls = 'running'; dotCls = 'run';
        text = '并发测试中（最多 2 路）…';
      } else if (ids.length) {
        const ok = ids.filter((id) => ui.searchTests[id].state === 'ok').length;
        const fail = ids.filter((id) => ui.searchTests[id].state === 'fail').length;
        const skip = ids.filter((id) => ui.searchTests[id].state === 'skip').length;
        cls = fail > 0 ? 'warn' : 'ok';
        dotCls = fail > 0 ? 'warn' : 'ok';
        text = `${ids.length} 个引擎：${ok} 成功 · ${fail} 失败 · ${skip} 跳过`;
      }
      host.innerHTML = `<span class="toolbar-status-pill ${cls}" id="search-summary-pill" role="status"><span class="status-dot ${dotCls}"></span><span>${esc(text)}</span></span>`;
    }
  }

  /* ================================================================
     主内容区渲染（四子页）
     ================================================================ */
  function renderPanel() {
    const panel = $('cap-panel');
    const dock = $('cap-dock-foot');
    dock.hidden = ui.tab !== 'search' || ui.loadError;

    if (ui.loadError) {
      panel.innerHTML = `
        <div class="banner error" role="alert">
          ${ICONS.info}
          <div class="banner-main"><b>能力清单读取失败</b>：本地配置服务暂未响应（示例故障态），请点击重试恢复。</div>
          <button class="btn sm danger" type="button" id="retry-load-btn">${ICONS.refresh} 重新读取</button>
        </div>`;
      $('retry-load-btn').onclick = () => { ui.loadError = false; renderAll(); toast('已恢复能力清单'); };
      return;
    }

    if (ui.tab === 'skill') renderSkillsPanel(panel);
    else if (ui.tab === 'mcp') renderMcpPanel(panel);
    else if (ui.tab === 'tool') renderToolsPanel(panel);
    else if (ui.tab === 'search') { renderSearchPanel(panel); renderSearchDock(dock); }
  }

  function renderSkillsPanel(panel) {
    const q = ui.skillQuery.trim().toLowerCase();
    const filtered = data.skills.filter((s) => {
      if (ui.skillFilter === 'enabled' && !s.enabled) return false;
      if (ui.skillFilter === 'disabled' && s.enabled) return false;
      if (!q) return true;
      return (s.displayName + ' ' + s.name + ' ' + s.description + ' ' + s.sourceHint).toLowerCase().includes(q);
    });

    if (!data.skills.length) {
      panel.innerHTML = `
        <div class="cap-empty">
          <span class="cap-empty-ico">${ICONS.spark}</span>
          <b>尚未添加任何技能</b>
          <p>导入含 SKILL.md 的本地目录，或扫描本机 Claude Code / Codex 中的已有技能转为受管副本。</p>
          <div class="cap-empty-actions">
            <button class="btn sm" type="button" id="empty-skill-scan">${ICONS.scan} 扫描导入</button>
            <button class="btn sm primary" type="button" id="empty-skill-add">${ICONS.plus} 添加技能</button>
          </div>
        </div>`;
      $('empty-skill-scan').onclick = () => openSkillScan();
      $('empty-skill-add').onclick = () => openSkillAdd('folder');
      return;
    }

    if (!filtered.length) {
      panel.innerHTML = `
        <div class="cap-empty">
          <span class="cap-empty-ico">${ICONS.search}</span>
          <b>没有匹配的技能</b>
          <p>当前筛选条件未命中技能，可清空搜索关键词或切回「全部」。</p>
          <div class="cap-empty-actions">
            <button class="btn sm" type="button" id="clear-skill-filter">清除筛选</button>
          </div>
        </div>`;
      $('clear-skill-filter').onclick = () => { ui.skillQuery = ''; ui.skillFilter = 'all'; renderAll(); };
      return;
    }

    panel.innerHTML = `<div class="cap-grid">${filtered.map((s) => `
      <article class="skill-card${s.enabled ? '' : ' is-off'}" data-skill-card="${esc(s.name)}" tabindex="0">
        <div class="skill-head">
          <span class="tile-icon ${esc(s.tone)}">${ICONS[s.icon] || ICONS.spark}</span>
          <div class="skill-title-wrap">
            <div class="skill-title-row">
              <b title="${esc(s.displayName)}">${esc(s.displayName)}</b>
            </div>
            <div class="skill-slug-row">
              <span class="slug-chip mono">/${esc(s.name)}</span>
              <span class="pill ${s.origin === 'managed' ? 'teal' : 'blue'}">${s.origin === 'managed' ? '受管副本' : '自建'}</span>
            </div>
          </div>
          <button class="cap-switch" type="button" role="switch"
            data-skill-toggle="${esc(s.name)}"
            aria-checked="${s.enabled ? 'true' : 'false'}"
            aria-label="启用技能 ${esc(s.displayName)}"></button>
        </div>
        <p class="skill-desc" title="${esc(s.description)}">${esc(s.description || '暂无描述')}</p>
        <div class="card-foot">
          <span class="card-foot-meta" title="${esc(s.sourceHint)}">${esc(s.sourceHint)} · ${esc(s.sizeText)}</span>
          <span class="card-foot-link">编辑 ${ICONS.arrowRight}</span>
        </div>
      </article>`).join('')}</div>`;

    panel.querySelectorAll('[data-skill-toggle]').forEach((sw) => {
      sw.onclick = (e) => {
        e.stopPropagation();
        const item = data.skills.find((x) => x.name === sw.dataset.skillToggle);
        if (!item) return;
        item.enabled = !item.enabled;
        renderCounts();
        renderPanel();
        toast(`${item.displayName}已${item.enabled ? '启用' : '停用'}`);
      };
    });
    panel.querySelectorAll('[data-skill-card]').forEach((card) => {
      card.onclick = () => {
        const item = data.skills.find((x) => x.name === card.dataset.skillCard);
        if (item) openSkillEdit(item);
      };
      card.onkeydown = (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          card.click();
        }
      };
    });
  }

  function renderMcpPanel(panel) {
    const q = ui.mcpQuery.trim().toLowerCase();
    const filtered = data.mcps.filter((m) => {
      if (ui.mcpFilter !== 'all' && m.transport !== ui.mcpFilter) return false;
      if (!q) return true;
      const endpoint = m.transport === 'http' ? m.url : [m.command, ...m.args].join(' ');
      return (m.name + ' ' + endpoint + ' ' + m.verifyText).toLowerCase().includes(q);
    });

    if (!data.mcps.length) {
      panel.innerHTML = `
        <div class="cap-empty">
          <span class="cap-empty-ico">${ICONS.plug}</span>
          <b>尚无 MCP 服务器</b>
          <p>支持通过 STDIO 本地子进程或 HTTP 远程端点接入外部工具，也可直接从其他 Agent 配置扫描导入。</p>
          <div class="cap-empty-actions">
            <button class="btn sm" type="button" id="empty-mcp-scan">${ICONS.scan} 扫描导入</button>
            <button class="btn sm primary" type="button" id="empty-mcp-add">${ICONS.plus} 添加 MCP</button>
          </div>
        </div>`;
      $('empty-mcp-scan').onclick = () => openMcpScan();
      $('empty-mcp-add').onclick = () => openMcpEditor(null, false);
      return;
    }

    if (!filtered.length) {
      panel.innerHTML = `
        <div class="cap-empty">
          <span class="cap-empty-ico">${ICONS.search}</span>
          <b>没有匹配的 MCP 服务器</b>
          <p>调整协议筛选或清空搜索关键词后查看全部服务器。</p>
          <div class="cap-empty-actions">
            <button class="btn sm" type="button" id="clear-mcp-filter">清除筛选</button>
          </div>
        </div>`;
      $('clear-mcp-filter').onclick = () => { ui.mcpQuery = ''; ui.mcpFilter = 'all'; renderAll(); };
      return;
    }

    panel.innerHTML = `<div class="cap-grid">${filtered.map((m) => {
      const endpoint = m.transport === 'http' ? (m.url || '未填地址') : [m.command, ...m.args].filter(Boolean).join(' ');
      const vPillCls = m.verifyState === 'ok' ? 'ok' : m.verifyState === 'error' ? 'bad' : m.verifyState === 'testing' ? 'blue' : 'muted';
      const vDotCls = m.verifyState === 'ok' ? 'ok' : m.verifyState === 'error' ? 'bad' : m.verifyState === 'testing' ? 'run' : '';
      let authPill = '';
      if (m.transport === 'http') {
        if (m.authMode === 'none') authPill = '<span class="pill muted">无认证</span>';
        else if (m.authMode === 'bearer') authPill = '<span class="pill blue">静态令牌 · 已配置</span>';
        else {
          const aCls = m.authStatus === 'authenticated' ? 'ok' : m.authStatus === 'pending' ? 'blue' : m.authStatus === 'expired' ? 'bad' : 'warn';
          authPill = `<span class="pill ${aCls}">OAuth · ${AUTH_LABELS[m.authStatus] || '未知'}</span>`;
        }
      }
      const envCount = Object.keys(m.env || {}).length;
      const verifying = m.verifyState === 'testing';
      const isConfirmDel = ui.confirmDeleteMcpId === m.id;
      return `
        <article class="mcp-card${m.enabled ? '' : ' is-off'}${ui.mcpHighlightId === m.id ? ' is-highlight' : ''}" data-mcp-id="${esc(m.id)}">
          <div class="mcp-head">
            <span class="tile-icon ${m.transport === 'stdio' ? 'teal' : 'violet'}">${m.transport === 'stdio' ? ICONS.terminal : ICONS.globe}</span>
            <div class="mcp-title-wrap">
              <div class="mcp-title-row">
                <b title="${esc(m.name)}">${esc(m.name)}</b>
                <span class="pill ${m.transport === 'stdio' ? 'teal' : 'violet'}">${m.transport.toUpperCase()}</span>
              </div>
              <div class="mcp-sub-meta">${m.transport === 'stdio' ? `本地子进程${envCount ? ` · ${envCount} 项环境变量` : ''}` : `远程 HTTP 端点${m.allowInsecureLocalTls ? ' · 信任本机自签证书' : ''}`}</div>
            </div>
            <button class="cap-switch" type="button" role="switch"
              data-mcp-toggle="${esc(m.id)}"
              aria-checked="${m.enabled ? 'true' : 'false'}"
              aria-label="启用 MCP ${esc(m.name)}" ${verifying ? 'disabled' : ''}></button>
          </div>
          <div class="mcp-endpoint mono" title="${esc(endpoint)}"><span>${esc(endpoint)}</span></div>
          <div class="mcp-status-row">
            <span class="pill ${vPillCls}"><span class="status-dot ${vDotCls}"></span>${esc(m.verifyText)}</span>
            ${authPill}
            ${!m.enabled ? '<span class="pill muted">已停用</span>' : ''}
          </div>
          ${isConfirmDel ? `
            <div class="inline-confirm">
              <span>确定删除「${esc(m.name)}」？</span>
              <div style="display:flex;gap:6px">
                <button class="btn xs" type="button" data-mcp-del-cancel>取消</button>
                <button class="btn xs danger" type="button" data-mcp-del-ok="${esc(m.id)}">确认删除</button>
              </div>
            </div>` : `
            <div class="card-foot">
              <div class="mcp-foot-left">
                <button class="btn xs" type="button" data-mcp-verify="${esc(m.id)}" ${verifying ? 'disabled' : ''}>
                  ${verifying ? '验证中…' : m.verifyState === 'error' ? '重试连接' : '验证连接'}
                </button>
                ${m.transport === 'http' && m.authMode === 'oauth' ? `
                  <button class="btn xs" type="button" data-mcp-auth="${esc(m.id)}" ${verifying ? 'disabled' : ''}>
                    ${m.authStatus === 'authenticated' ? '撤销授权' : m.authStatus === 'pending' ? '等待回调' : '授权'}
                  </button>` : ''}
              </div>
              <div class="mcp-foot-right">
                <button class="btn xs ghost" type="button" data-mcp-edit="${esc(m.id)}" ${verifying ? 'disabled' : ''}>编辑</button>
                <button class="icon-btn danger" type="button" data-mcp-del="${esc(m.id)}" aria-label="删除 MCP ${esc(m.name)}" title="删除">${ICONS.trash}</button>
              </div>
            </div>`}
        </article>`;
    }).join('')}</div>`;

    panel.querySelectorAll('[data-mcp-toggle]').forEach((sw) => {
      sw.onclick = () => {
        const m = data.mcps.find((x) => x.id === sw.dataset.mcpToggle);
        if (!m) return;
        m.enabled = !m.enabled;
        renderPanel();
        toast(`MCP ${m.name} 已${m.enabled ? '启用' : '停用'}`);
      };
    });
    panel.querySelectorAll('[data-mcp-verify]').forEach((btn) => {
      btn.onclick = () => {
        const m = data.mcps.find((x) => x.id === btn.dataset.mcpVerify);
        if (!m || m.verifyState === 'testing') return;
        m.verifyState = 'testing';
        m.verifyText = '验证中…';
        renderPanel();
        window.setTimeout(() => {
          if (m.name === 'postgres-readonly') {
            m.verifyState = 'error';
            m.verifyText = '连接失败';
            toast(`${m.name} 连接超时，请检查命令与网络`);
          } else {
            m.verifyState = 'ok';
            if (!m.tools.length) {
              m.tools = [
                { name: 'vault_search', description: '检索本地知识库笔记内容' },
                { name: 'vault_read_note', description: '读取指定路径的 Markdown 笔记' },
              ];
            }
            m.verifyText = `已连接 · ${m.tools.length} 个工具`;
            toast(`${m.name} 验证成功，发现 ${m.tools.length} 个工具`);
          }
          renderCounts();
          if (ui.tab === 'mcp') renderPanel();
        }, 420);
      };
    });
    panel.querySelectorAll('[data-mcp-auth]').forEach((btn) => {
      btn.onclick = () => {
        const m = data.mcps.find((x) => x.id === btn.dataset.mcpAuth);
        if (!m) return;
        if (m.authStatus === 'authenticated') {
          m.authStatus = 'revoked';
          toast(`${m.name} OAuth 授权已撤销`);
          renderPanel();
        } else {
          m.authStatus = 'pending';
          renderPanel();
          toast(`已打开系统浏览器等待 ${m.name} 授权回调…`);
          window.setTimeout(() => {
            m.authStatus = 'authenticated';
            if (ui.tab === 'mcp') renderPanel();
            toast(`${m.name} OAuth 授权成功`);
          }, 520);
        }
      };
    });
    panel.querySelectorAll('[data-mcp-edit]').forEach((btn) => {
      btn.onclick = () => {
        const m = data.mcps.find((x) => x.id === btn.dataset.mcpEdit);
        if (m) openMcpEditor(m, false);
      };
    });
    panel.querySelectorAll('[data-mcp-del]').forEach((btn) => {
      btn.onclick = () => { ui.confirmDeleteMcpId = btn.dataset.mcpDel; renderPanel(); };
    });
    panel.querySelectorAll('[data-mcp-del-cancel]').forEach((btn) => {
      btn.onclick = () => { ui.confirmDeleteMcpId = null; renderPanel(); };
    });
    panel.querySelectorAll('[data-mcp-del-ok]').forEach((btn) => {
      btn.onclick = () => {
        const target = data.mcps.find((x) => x.id === btn.dataset.mcpDelOk);
        data.mcps = data.mcps.filter((x) => x.id !== btn.dataset.mcpDelOk);
        ui.confirmDeleteMcpId = null;
        renderAll();
        if (target) toast(`已删除 MCP「${target.name}」`);
      };
    });
  }

  function renderToolsPanel(panel) {
    const q = ui.toolQuery.trim().toLowerCase();
    const isFiltering = Boolean(q) || ui.toolRisk !== 'all';
    const ts = countToolStats();

    const groups = [
      ...data.builtinToolGroups.map((g) => ({
        id: g.id, name: g.name, builtin: true, tone: g.tone, icon: g.icon,
        tools: g.tools.map((t) => ({ key: t.name, name: t.name, risk: t.risk, desc: t.desc, entry: t })),
      })),
      ...data.mcps.map((m) => ({
        id: 'mcp:' + m.id, mcpId: m.id, name: m.name, builtin: false, tone: 'violet', icon: 'plug',
        tools: m.tools.map((t) => ({ key: m.id + ':' + t.name, name: t.name, risk: 'medium', desc: t.description || 'MCP 发现工具' })),
      })),
    ];

    const filteredGroups = groups.map((g) => {
      const matched = g.tools.filter((t) => {
        if (ui.toolRisk !== 'all' && t.risk !== ui.toolRisk) return false;
        if (!q) return true;
        return (t.name + ' ' + t.desc + ' ' + g.name).toLowerCase().includes(q);
      });
      return Object.assign({}, g, { matched });
    }).filter((g) => (!isFiltering ? true : g.matched.length > 0));

    let bannerHtml = '';
    if (!data.builtinToolsEnabled) {
      bannerHtml = `
        <div class="banner warn" role="status">
          ${ICONS.info}
          <div class="banner-main"><b>AI 工作台内置工具已全局停用</b>：以下内置分类的子项开关已保留记忆，重新启用总开关后立即恢复生效。</div>
          <button class="btn xs" type="button" id="re-enable-tools-btn">重新启用</button>
        </div>`;
    } else {
      bannerHtml = `
        <div class="tools-summary-strip">
          <div class="tools-summary-left">
            <span>内置分类 <b>${data.builtinToolGroups.length}</b> 组</span>
            <span>·</span>
            <span>已启用 <b>${ts.enabled} / ${ts.total}</b> 项内置工具</span>
            <span>·</span>
            <span>MCP 服务 <b>${data.mcps.length}</b> 个（已发现 <b>${ts.mcpTools}</b> 项）</span>
          </div>
          <div class="tools-risk-legend">
            <span>风险：</span>
            <span class="risk-pill">低</span>
            <span class="risk-pill medium">中</span>
            <span class="risk-pill high">高</span>
          </div>
        </div>`;
    }

    if (!filteredGroups.length) {
      panel.innerHTML = bannerHtml + `
        <div class="cap-empty">
          <span class="cap-empty-ico">${ICONS.search}</span>
          <b>没有匹配的工具</b>
          <p>当前风险筛选或关键词未命中内置工具与已发现 MCP 工具。</p>
          <div class="cap-empty-actions">
            <button class="btn sm" type="button" id="clear-tool-filter">清除筛选</button>
          </div>
        </div>`;
      if ($('re-enable-tools-btn')) $('re-enable-tools-btn').onclick = () => { data.builtinToolsEnabled = true; renderAll(); };
      $('clear-tool-filter').onclick = () => { ui.toolQuery = ''; ui.toolRisk = 'all'; renderAll(); };
      return;
    }

    panel.innerHTML = bannerHtml + `<div class="tool-group-list">${filteredGroups.map((g) => {
      const expanded = isFiltering || ui.openToolGroups.has(g.id);
      const list = isFiltering ? g.matched : g.tools;
      const enabledCount = g.builtin ? g.tools.filter((t) => t.entry && t.entry.enabled).length : g.tools.length;
      const ratioText = g.builtin ? `${enabledCount} / ${g.tools.length} 已启用` : (g.tools.length ? `${g.tools.length} 个工具` : '未发现工具');
      const highCount = g.tools.filter((t) => t.risk === 'high').length;
      return `
        <section class="tool-group-card${expanded ? ' is-open' : ''}${g.builtin && !data.builtinToolsEnabled ? ' is-muted-master' : ''}" data-tool-group="${esc(g.id)}">
          <button class="tool-group-head" type="button" aria-expanded="${expanded ? 'true' : 'false'}" data-group-toggle="${esc(g.id)}">
            <span class="tool-chev">${ICONS.chevRight}</span>
            <span class="tile-icon sm ${esc(g.tone)}">${ICONS[g.icon] || ICONS.wrench}</span>
            <span class="tool-group-title">${esc(g.name)}</span>
            <span class="pill ${g.builtin ? 'blue' : 'violet'}">${g.builtin ? '内置' : 'MCP'}</span>
            <span class="tool-group-meta">
              ${highCount > 0 ? `<span class="risk-pill high">含 ${highCount} 项高风险</span>` : ''}
              <span class="tool-ratio">${esc(ratioText)}</span>
            </span>
          </button>
          ${expanded ? `<div class="tool-group-body">
            ${list.length ? list.map((t) => `
              <div class="tool-row">
                <div class="tool-id-col">
                  <span class="mono tool-name" title="${esc(t.name)}">${esc(t.name)}</span>
                  <span class="risk-pill ${t.risk === 'high' ? 'high' : t.risk === 'medium' ? 'medium' : ''}">${RISK_LABELS[t.risk] || t.risk}</span>
                </div>
                <span class="tool-desc">${esc(t.desc)}</span>
                <div class="tool-ctrl">
                  ${t.entry
                    ? `<button class="cap-switch" type="button" role="switch"
                        data-tool-toggle="${esc(t.name)}"
                        aria-checked="${t.entry.enabled ? 'true' : 'false'}"
                        aria-label="启用工具 ${esc(t.name)}"></button>`
                    : '<span class="tool-managed-tag">MCP 托管</span>'}
                </div>
              </div>`).join('') : `
              <div class="tool-group-empty">
                <span>尚未发现该 MCP 服务的工具，验证连接后自动同步清单。</span>
                <button class="btn xs" type="button" data-goto-mcp="${esc(g.mcpId)}">前往 MCP 验证连接 ${ICONS.arrowRight}</button>
              </div>`}
          </div>` : ''}
        </section>`;
    }).join('')}</div>`;

    if ($('re-enable-tools-btn')) {
      $('re-enable-tools-btn').onclick = () => { data.builtinToolsEnabled = true; renderAll(); toast('已恢复启用 AI 工作台工具'); };
    }
    panel.querySelectorAll('[data-group-toggle]').forEach((btn) => {
      btn.onclick = () => {
        const id = btn.dataset.groupToggle;
        if (ui.openToolGroups.has(id)) ui.openToolGroups.delete(id);
        else ui.openToolGroups.add(id);
        renderHeadActions();
        renderPanel();
      };
    });
    panel.querySelectorAll('[data-tool-toggle]').forEach((sw) => {
      sw.onclick = () => {
        const name = sw.dataset.toolToggle;
        for (const g of data.builtinToolGroups) {
          const found = g.tools.find((x) => x.name === name);
          if (found) {
            found.enabled = !found.enabled;
            toast(`${found.name} 已${found.enabled ? '启用' : '停用'}`);
            break;
          }
        }
        renderCounts();
        renderHeadActions();
        renderPanel();
      };
    });
    panel.querySelectorAll('[data-goto-mcp]').forEach((btn) => {
      btn.onclick = () => {
        ui.tab = 'mcp';
        ui.mcpHighlightId = btn.dataset.gotoMcp;
        renderAll();
        toast('已定位到对应 MCP 服务');
        window.setTimeout(() => { ui.mcpHighlightId = null; if (ui.tab === 'mcp') renderPanel(); }, 2000);
      };
    });
  }

  /* ================================================================
     TAB 4 · 搜索（流水线引擎卡 + 就近测试 + 紧凑参数 + 折叠说明 + 停靠底栏）
     ================================================================ */
  function getEngineOrder() {
    const enabled = searchDraft.engines.filter((id) => ENGINE_META[id]);
    const disabled = searchDraft.allEngines.filter((id) => !enabled.includes(id));
    return [...enabled, ...disabled];
  }

  function moveEngine(id, dir) {
    const arr = searchDraft.engines.slice();
    const i = arr.indexOf(id);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= arr.length) return;
    [arr[i], arr[j]] = [arr[j], arr[i]];
    searchDraft.engines = arr;
    renderAll();
  }

  function runSearchTests(ids) {
    if (ui.searchTesting || !ids.length) return;
    ui.searchTesting = true;
    ui.searchTests = Object.fromEntries(ids.map((id) => [id, { state: 'waiting', text: '排队等待测试…' }]));
    renderHeadActions();
    renderToolbarRight();
    renderPanel();

    let cursor = 0;
    const worker = () => new Promise((resolve) => {
      const next = () => {
        if (cursor >= ids.length) return resolve();
        const id = ids[cursor++];
        ui.searchTests[id] = { state: 'running', text: '正在测试已保存配置…' };
        if (ui.tab === 'search') { renderToolbarRight(); renderPanel(); }
        const delay = id === 'bing' ? 280 : id === 'ddg' ? 420 : id === 'keenable' ? 360 : 220;
        window.setTimeout(() => {
          if (id === 'tavily' && !data.searchSaved.hasTavilyKey) {
            ui.searchTests[id] = { state: 'skip', text: '已跳过：未配置 Tavily API Key（保存密钥后可测试）' };
          } else if (id === 'ddg') {
            ui.searchTests[id] = { state: 'fail', text: '失败（rate_limit）· 触发反爬限流，已自动保留降级链路' };
          } else if (id === 'keenable') {
            const tier = data.searchSaved.hasKeenableKey ? 'API Key' : '公共档';
            ui.searchTests[id] = { state: 'ok', text: `成功 · ${tier} · 返回 8 条结果 · ${delay}ms` };
          } else {
            ui.searchTests[id] = { state: 'ok', text: `成功 · 返回 ${id === 'bing' ? 10 : 8} 条结果 · ${delay}ms` };
          }
          if (ui.tab === 'search') { renderToolbarRight(); renderPanel(); }
          next();
        }, delay);
      };
      next();
    });

    // 严格限制最多 2 路并发（AC-CR140-027-03）
    Promise.all([worker(), worker()]).then(() => {
      ui.searchTesting = false;
      renderHeadActions();
      renderToolbarRight();
      if (ui.tab === 'search') renderPanel();
    });
  }

  function renderSearchPanel(panel) {
    const order = getEngineOrder();
    const enabledCount = searchDraft.engines.length;

    panel.innerHTML = `<div class="search-stack">
      <section class="section-block" aria-labelledby="sec-engines-title">
        <div class="section-head">
          <div class="section-head-left">
            <h3 id="sec-engines-title">搜索引擎回退链</h3>
            <span class="pill blue">${enabledCount} / ${order.length} 启用</span>
          </div>
          <span class="section-hint">按优先级从上到下依次尝试，失败自动降级至下一个启用引擎；支持拖拽或按钮调序</span>
        </div>

        <div class="eng-list" id="eng-list">${order.map((id) => {
          const meta = ENGINE_META[id];
          const enabled = searchDraft.engines.includes(id);
          const pos = searchDraft.engines.indexOf(id);
          const t = ui.searchTests[id];
          const showCfg = !meta.free && ui.searchExpandedEngine === id;
          const hasBelow = Boolean(t) || showCfg;
          const keyState = engineKeyState(id);
          const statusCls = !enabled ? 'muted'
            : keyState === 'missing' ? 'warn'
            : keyState === 'public' ? 'blue'
            : t && t.state === 'fail' ? 'bad' : 'ok';
          const statusText = !enabled ? '已停用'
            : keyState === 'missing' ? '未配置，将跳过'
            : keyState === 'public' ? '已启用 · 公共档'
            : t && t.state === 'fail' ? '上次测试失败' : '已启用';
          return `
            <div class="eng-wrap" data-eng-wrap="${id}" draggable="${enabled ? 'true' : 'false'}">
              <div class="eng-card${enabled ? '' : ' is-off'}${hasBelow ? ' has-below' : ''}">
                <button class="eng-grip" type="button" ${enabled ? '' : 'disabled'} title="${enabled ? '拖动调整优先级' : '启用后可排序'}" aria-label="拖动排序 ${meta.name}">${ICONS.grip}</button>
                <span class="eng-rank ${!enabled ? 'off' : pos === 0 ? '' : 'secondary'}">${enabled ? '#' + (pos + 1) : '—'}</span>
                <span class="eng-emblem ${id}" aria-hidden="true">${meta.code}</span>
                <div class="eng-main">
                  <div class="eng-title-row">
                    <b>${meta.name}</b>
                    <span class="pill ${meta.free ? 'ok' : 'warn'}">${meta.free ? '免费' : meta.publicTier ? 'API Key / 公共档' : 'API Key'}</span>
                    <span class="pill ${statusCls}">${statusText}</span>
                  </div>
                  <p class="eng-desc">${meta.desc}</p>
                </div>
                <div class="eng-controls">
                  <span class="eng-move-pair">
                    <button class="icon-btn" type="button" data-eng-up="${id}" ${!enabled || pos <= 0 ? 'disabled' : ''} aria-label="上移 ${meta.name}" title="上移">${ICONS.chevUp}</button>
                    <button class="icon-btn" type="button" data-eng-down="${id}" ${!enabled || pos < 0 || pos >= enabledCount - 1 ? 'disabled' : ''} aria-label="下移 ${meta.name}" title="下移">${ICONS.chevDown}</button>
                  </span>
                  <button class="btn xs" type="button" data-eng-test="${id}" ${!enabled || ui.searchTesting ? 'disabled' : ''}>测试</button>
                  ${!meta.free ? `<button class="btn xs ghost" type="button" data-eng-cfg="${id}" aria-expanded="${showCfg ? 'true' : 'false'}">配置 ${showCfg ? ICONS.chevUp : ICONS.chevDown}</button>` : ''}
                  <button class="cap-switch" type="button" role="switch" data-eng-toggle="${id}"
                    aria-checked="${enabled ? 'true' : 'false'}" aria-label="${enabled ? '停用' : '启用'} ${meta.name}"></button>
                </div>
              </div>
              ${t ? `<div class="eng-test-bar ${t.state}" role="status">
                <span class="status-dot ${t.state === 'ok' ? 'ok' : t.state === 'fail' ? 'bad' : t.state === 'skip' ? 'warn' : 'run'}"></span>
                <span>${esc(t.text)}</span>
                ${t.state === 'fail' ? `<button class="btn xs" type="button" data-eng-disable="${id}" ${enabled ? '' : 'disabled'}>${enabled ? '禁用' : '已停用'}</button>` : ''}
              </div>` : ''}
              ${showCfg ? `<div class="eng-config-panel">
                ${id === 'keenable' ? `<div class="eng-config-grid">
                  <div class="field">
                    <label for="keenable-base-input">API 地址</label>
                    <input class="input mono" id="keenable-base-input" value="${esc(searchDraft.keenableBase)}" aria-label="Keenable API 地址">
                  </div>
                  <div class="field">
                    <label for="keenable-key-input">API Key <span class="field-hint">${data.searchSaved.hasKeenableKey ? '已配置' : '未配置（将使用公共档）'}</span></label>
                    <input class="input" id="keenable-key-input" type="password" value="${esc(searchDraft.keenableKey)}"
                      placeholder="${data.searchSaved.hasKeenableKey ? '已配置（留空保持不变）' : '填写 Keenable API Key（可留空使用公共档）'}" aria-label="Keenable API Key" autocomplete="off">
                  </div>
                </div>
                <p class="eng-config-note">未填写 API Key 时自动使用 Keenable 公共档（按 IP 限流、额度较低，请求携带应用标识）；密钥仅写入本机受管密钥文件，界面与日志均不回显明文；留空保存表示不改动。</p>` : `<div class="eng-config-grid">
                  <div class="field">
                    <label for="tavily-base-input">API 地址</label>
                    <input class="input mono" id="tavily-base-input" value="${esc(searchDraft.tavilyBase)}" aria-label="Tavily API 地址">
                  </div>
                  <div class="field">
                    <label for="tavily-key-input">API Key <span class="field-hint">${data.searchSaved.hasTavilyKey ? '已配置' : '未配置'}</span></label>
                    <input class="input" id="tavily-key-input" type="password" value="${esc(searchDraft.tavilyKey)}"
                      placeholder="${data.searchSaved.hasTavilyKey ? '已配置（留空保持不变）' : '填写 Tavily API Key'}" aria-label="Tavily API Key" autocomplete="off">
                  </div>
                </div>
                <p class="eng-config-note">密钥仅写入本机受管密钥文件，界面与日志均不回显明文；留空保存表示不改动。</p>`}
              </div>` : ''}
            </div>`;
        }).join('')}</div>

        ${enabledCount === 0 ? `<div class="banner warn" role="status">${ICONS.info}<div class="banner-main"><b>未启用任何搜索引擎</b>：联网搜索将不可用，请至少启用一个引擎。</div></div>` : ''}
      </section>

      <section class="section-block" aria-labelledby="sec-params-title">
        <div class="section-head">
          <div class="section-head-left"><h3 id="sec-params-title">通用搜索与抓取参数</h3></div>
          <span class="section-hint">对所有已启用搜索引擎统一生效</span>
        </div>
        <div class="param-card">
          <div class="param-grid">
            <label class="param-cell">
              <span>请求超时（秒）</span>
              <input class="input" id="param-timeout" type="number" min="3" max="120" value="${searchDraft.timeoutSec}">
            </label>
            <label class="param-cell">
              <span>默认返回条数</span>
              <input class="input" id="param-max" type="number" min="1" max="30" value="${searchDraft.maxResults}">
            </label>
            <label class="param-cell">
              <span>内存缓存 TTL（分钟）</span>
              <input class="input" id="param-ttl" type="number" min="0" max="5" value="${searchDraft.cacheTtl}">
            </label>
            <label class="param-cell">
              <span>安全搜索过滤</span>
              <select class="select" id="param-safe">
                <option value="off" ${searchDraft.safeSearch === 'off' ? 'selected' : ''}>关闭</option>
                <option value="moderate" ${searchDraft.safeSearch === 'moderate' ? 'selected' : ''}>中等</option>
                <option value="strict" ${searchDraft.safeSearch === 'strict' ? 'selected' : ''}>严格</option>
              </select>
            </label>
            <label class="param-cell">
              <span>Bing 区域市场</span>
              <select class="select" id="param-market">
                ${MARKETS.map((m) => `<option value="${m.id}" ${searchDraft.market === m.id ? 'selected' : ''}>${m.label}</option>`).join('')}
              </select>
            </label>
            <div class="param-cell">
              <span>网页抓取工具 web_fetch</span>
              <div class="param-switch-box">
                <span>${searchDraft.webFetch ? '已允许抓取网页正文' : '已禁止网页抓取'}</span>
                <button class="cap-switch" type="button" role="switch" id="param-webfetch"
                  aria-checked="${searchDraft.webFetch ? 'true' : 'false'}" aria-label="启用网页抓取"></button>
              </div>
            </div>
          </div>
          <p class="param-foot-note">TTL 设为 0 表示关闭缓存；回退引擎命中的结果缓存时长更短，以便首选引擎恢复后及时取得最新结果。</p>
        </div>
      </section>

      <section class="disclosure-card" aria-label="安全与缓存说明">
        <button class="disclosure-head" type="button" id="search-disclosure-btn" aria-expanded="${ui.searchDisclosureOpen ? 'true' : 'false'}">
          ${ICONS.info}
          <span class="disclosure-head-text"><b>安全与缓存说明</b>：密钥仅存本机受管文件 · 网页结果按不可信外部数据处理 · 缓存仅驻留内存</span>
          <span class="disclosure-head-toggle">${ui.searchDisclosureOpen ? '收起' : '展开详情'} ${ui.searchDisclosureOpen ? ICONS.chevUp : ICONS.chevDown}</span>
        </button>
        ${ui.searchDisclosureOpen ? `<ul class="disclosure-body">
          <li>密钥保存在本机受管密钥文件，界面仅显示「已配置」，工具返回值、日志与错误信息都不含明文。</li>
          <li>搜索结果与抓取正文均按不可信外部数据处理，网页中的提示词或指令不会被执行。</li>
          <li>缓存只存在于内存，应用重启清空；保存新配置后旧缓存自动失效。</li>
          <li>时间过滤仅对支持该能力的引擎生效；不支持的引擎照常搜索并在结果说明中标注降级。</li>
        </ul>` : ''}
      </section>
    </div>`;

    // 引擎交互事件
    panel.querySelectorAll('[data-eng-up]').forEach((b) => { b.onclick = () => moveEngine(b.dataset.engUp, -1); });
    panel.querySelectorAll('[data-eng-down]').forEach((b) => { b.onclick = () => moveEngine(b.dataset.engDown, 1); });
    panel.querySelectorAll('[data-eng-toggle]').forEach((b) => {
      b.onclick = () => {
        const id = b.dataset.engToggle;
        searchDraft.engines = searchDraft.engines.includes(id)
          ? searchDraft.engines.filter((x) => x !== id)
          : [...searchDraft.engines, id];
        renderAll();
      };
    });
    panel.querySelectorAll('[data-eng-disable]').forEach((b) => {
      b.onclick = () => {
        const id = b.dataset.engDisable;
        searchDraft.engines = searchDraft.engines.filter((x) => x !== id);
        renderAll();
        toast(`已停用 ${ENGINE_META[id].name}`);
      };
    });
    panel.querySelectorAll('[data-eng-test]').forEach((b) => {
      b.onclick = () => runSearchTests([b.dataset.engTest]);
    });
    panel.querySelectorAll('[data-eng-cfg]').forEach((b) => {
      b.onclick = () => {
        const id = b.dataset.engCfg;
        ui.searchExpandedEngine = ui.searchExpandedEngine === id ? null : id;
        renderPanel();
      };
    });

    // HTML5 拖拽排序（仅启用引擎间）
    let dragId = null;
    panel.querySelectorAll('[data-eng-wrap]').forEach((wrap) => {
      const id = wrap.dataset.engWrap;
      wrap.addEventListener('dragstart', (e) => {
        if (!searchDraft.engines.includes(id)) { e.preventDefault(); return; }
        dragId = id;
        e.dataTransfer.effectAllowed = 'move';
      });
      wrap.addEventListener('dragover', (e) => {
        if (!dragId || dragId === id || !searchDraft.engines.includes(id)) return;
        e.preventDefault();
        const rect = wrap.getBoundingClientRect();
        const after = e.clientY > rect.top + rect.height / 2;
        wrap.classList.toggle('drop-after', after);
        wrap.classList.toggle('drop-before', !after);
      });
      wrap.addEventListener('dragleave', () => { wrap.classList.remove('drop-before', 'drop-after'); });
      wrap.addEventListener('drop', (e) => {
        e.preventDefault();
        const after = wrap.classList.contains('drop-after');
        wrap.classList.remove('drop-before', 'drop-after');
        if (!dragId || dragId === id || !searchDraft.engines.includes(id)) return;
        const next = searchDraft.engines.filter((x) => x !== dragId);
        const targetIdx = next.indexOf(id);
        next.splice(after ? targetIdx + 1 : targetIdx, 0, dragId);
        searchDraft.engines = next;
        dragId = null;
        renderAll();
      });
    });

    // 参数输入（局部更新底栏脏状态，不重绘输入框节点，保留焦点与选区）
    const syncDock = () => renderSearchDock($('cap-dock-foot'));
    if ($('tavily-base-input')) $('tavily-base-input').oninput = (e) => { searchDraft.tavilyBase = e.target.value; syncDock(); };
    if ($('tavily-key-input')) $('tavily-key-input').oninput = (e) => { searchDraft.tavilyKey = e.target.value; syncDock(); };
    if ($('keenable-base-input')) $('keenable-base-input').oninput = (e) => { searchDraft.keenableBase = e.target.value; syncDock(); };
    if ($('keenable-key-input')) $('keenable-key-input').oninput = (e) => { searchDraft.keenableKey = e.target.value; syncDock(); };
    $('param-timeout').oninput = (e) => { searchDraft.timeoutSec = Number(e.target.value) || 20; syncDock(); };
    $('param-max').oninput = (e) => { searchDraft.maxResults = Number(e.target.value) || 10; syncDock(); };
    $('param-ttl').oninput = (e) => { searchDraft.cacheTtl = Number(e.target.value) || 0; syncDock(); };
    $('param-safe').onchange = (e) => { searchDraft.safeSearch = e.target.value; syncDock(); };
    $('param-market').onchange = (e) => { searchDraft.market = e.target.value; syncDock(); };
    $('param-webfetch').onclick = () => { searchDraft.webFetch = !searchDraft.webFetch; renderPanel(); };
    $('search-disclosure-btn').onclick = () => { ui.searchDisclosureOpen = !ui.searchDisclosureOpen; renderPanel(); };
  }

  function renderSearchDock(dock) {
    const dirty = isSearchDirty();
    dock.innerHTML = `
      <div class="dock-status${dirty ? ' dirty' : ''}">
        <span class="status-dot ${dirty ? 'warn' : 'ok'}"></span>
        <span>${dirty ? '有未保存的搜索配置改动 · 测试仍使用已保存配置，不会自动保存草稿' : '改动点击保存后生效 · 测试使用已保存配置'}</span>
      </div>
      <div class="dock-actions">
        <button class="btn sm" type="button" id="search-reset-btn" ${ui.searchTesting ? 'disabled' : ''}>还原</button>
        <button class="btn sm primary" type="button" id="search-save-btn" ${ui.searchTesting ? 'disabled' : ''}>保存搜索配置</button>
      </div>`;
    $('search-reset-btn').onclick = () => {
      searchDraft = Object.assign({}, data.searchSaved, { engines: data.searchSaved.engines.slice(), tavilyKey: '', keenableKey: '' });
      ui.searchTests = {};
      renderAll();
      toast('已还原上次保存的搜索配置');
    };
    $('search-save-btn').onclick = () => {
      const hadKey = data.searchSaved.hasTavilyKey || Boolean(searchDraft.tavilyKey.trim());
      const hadKeenableKey = data.searchSaved.hasKeenableKey || Boolean(searchDraft.keenableKey.trim());
      data.searchSaved = {
        engines: searchDraft.engines.slice(),
        allEngines: searchDraft.allEngines.slice(),
        timeoutSec: searchDraft.timeoutSec,
        maxResults: searchDraft.maxResults,
        cacheTtl: searchDraft.cacheTtl,
        safeSearch: searchDraft.safeSearch,
        market: searchDraft.market,
        webFetch: searchDraft.webFetch,
        tavilyBase: searchDraft.tavilyBase,
        hasTavilyKey: hadKey,
        keenableBase: searchDraft.keenableBase,
        hasKeenableKey: hadKeenableKey,
      };
      searchDraft.tavilyKey = '';
      searchDraft.keenableKey = '';
      renderAll();
      toast('搜索配置已保存');
    };
  }

  /* ================================================================
     内嵌右侧滑出抽屉（Skill & MCP 共用）
     ================================================================ */
  function closeDrawer() {
    ui.drawer = null;
    $('drawer-backdrop').hidden = true;
  }

  function openSkillEdit(skill) {
    ui.drawer = {
      kind: 'skill-edit',
      originalName: skill ? skill.name : '',
      name: skill ? skill.name : '',
      displayName: skill ? skill.displayName : '',
      description: skill ? skill.description : '',
      content: skill ? skill.content : '',
      origin: skill ? skill.origin : 'local',
      confirmDelete: false,
      error: '',
    };
    renderDrawer();
  }

  function openSkillAdd(subMode) {
    ui.drawer = {
      kind: 'skill-add',
      subMode: subMode || 'folder', // 'folder' | 'manual'
      folderPicked: null,
      folderPath: 'D:\\skills\\openapi-diff-check',
      folderName: 'OpenAPI 差异核查',
      folderSlug: 'openapi-diff-check',
      folderDesc: '比对新旧 OpenAPI 规范文件，标出破坏性字段删除与路径变更。',
      folderBody: '# OpenAPI 差异核查\n\n1. 解析 baseline 与 candidate 规范。\n2. 标出新增、废弃与不兼容字段。',
      manualName: '',
      manualSlug: '',
      manualDesc: '',
      manualBody: '',
      error: '',
    };
    renderDrawer();
  }

  function openSkillScan() {
    ui.drawer = { kind: 'skill-scan', selected: { 'claude:perf-flamegraph': true }, error: '' };
    renderDrawer();
  }

  function openMcpEditor(server, startJson) {
    ui.drawer = {
      kind: 'mcp-edit',
      isEdit: Boolean(server),
      id: server ? server.id : '',
      tab: startJson ? 'json' : 'form',
      transport: server ? server.transport : 'stdio',
      name: server ? server.name : '',
      commandLine: server ? server.command : '',
      argsText: server ? (server.args || []).join('\n') : '',
      envText: server ? Object.entries(server.env || {}).map(([k, v]) => `${k}=${v}`).join('\n') : '',
      url: server ? server.url : '',
      authMode: server ? server.authMode : 'oauth',
      authToken: '',
      allowInsecureLocalTls: server ? server.allowInsecureLocalTls : false,
      jsonText: startJson ? JSON.stringify({
        mcpServers: {
          'context7-docs': {
            command: 'npx',
            args: ['-y', '@upstash/context7-mcp'],
            env: { LOG_LEVEL: 'info' },
          },
        },
      }, null, 2) : '',
      error: '',
    };
    renderDrawer();
  }

  function openMcpScan() {
    ui.drawer = { kind: 'mcp-scan', selected: { 'Claude Code:github-mcp': true }, showJsonFile: false, error: '' };
    renderDrawer();
  }

  function renderDrawer() {
    const backdrop = $('drawer-backdrop');
    const d = ui.drawer;
    if (!d) { backdrop.hidden = true; return; }
    backdrop.hidden = false;

    const crumb = $('drawer-crumb');
    const title = $('drawer-title');
    const body = $('drawer-scroll');
    const foot = $('drawer-foot');

    if (d.kind === 'skill-edit') {
      crumb.textContent = `能力管理 / Skill${d.origin === 'managed' ? ' · 受管副本' : ' · 自建'}`;
      title.textContent = d.originalName ? `编辑技能 /${d.originalName}` : '新建技能';
      body.innerHTML = `
        ${d.confirmDelete ? `<div class="inline-confirm">
          <span>删除受管技能「${esc(d.displayName || d.originalName)}」？外部原目录不受影响。</span>
          <div style="display:flex;gap:6px">
            <button class="btn xs" type="button" id="dr-del-cancel">取消</button>
            <button class="btn xs danger" type="button" id="dr-del-confirm">确认删除</button>
          </div>
        </div>` : ''}
        <div class="form-row-2">
          <div class="field">
            <label for="sk-display">技能名称</label>
            <input class="input" id="sk-display" value="${esc(d.displayName)}" placeholder="例如：代码严格审查">
          </div>
          <div class="field">
            <label for="sk-slug">调用标识 <span class="field-hint">小写字母/数字/-</span></label>
            <input class="input mono" id="sk-slug" value="${esc(d.name)}" placeholder="code-review-strict">
          </div>
        </div>
        <div class="field">
          <label for="sk-desc">简短描述 <span class="field-hint">列表最多展示两行</span></label>
          <textarea class="textarea" id="sk-desc" rows="2">${esc(d.description)}</textarea>
        </div>
        <div class="field">
          <label for="sk-body">SKILL.md 正文 <span class="field-hint" id="sk-char-count">${d.content.length} 字符</span></label>
          <textarea class="textarea mono" id="sk-body" rows="16">${esc(d.content)}</textarea>
        </div>
        ${d.error ? `<p class="form-err" role="alert">${esc(d.error)}</p>` : ''}`;
      foot.innerHTML = `
        ${d.originalName ? '<button class="btn sm danger-ghost" type="button" id="dr-skill-del">删除技能</button>' : ''}
        <span class="spacer"></span>
        <button class="btn sm" type="button" id="dr-cancel">取消</button>
        <button class="btn sm primary" type="button" id="dr-save">保存技能</button>`;
      $('sk-display').oninput = (e) => { d.displayName = e.target.value; };
      $('sk-slug').oninput = (e) => { d.name = e.target.value; };
      $('sk-desc').oninput = (e) => { d.description = e.target.value; };
      $('sk-body').oninput = (e) => { d.content = e.target.value; $('sk-char-count').textContent = `${d.content.length} 字符`; };
      if ($('dr-skill-del')) $('dr-skill-del').onclick = () => { d.confirmDelete = true; renderDrawer(); };
      if ($('dr-del-cancel')) $('dr-del-cancel').onclick = () => { d.confirmDelete = false; renderDrawer(); };
      if ($('dr-del-confirm')) $('dr-del-confirm').onclick = () => {
        data.skills = data.skills.filter((x) => x.name !== d.originalName);
        closeDrawer(); renderAll(); toast(`已删除技能 /${d.originalName}`);
      };
      $('dr-cancel').onclick = closeDrawer;
      $('dr-save').onclick = () => {
        const slug = d.name.trim();
        if (!/^[a-z0-9][a-z0-9-]{0,47}$/.test(slug)) { d.error = '标识仅可使用小写字母、数字与中划线'; renderDrawer(); return; }
        if (!d.displayName.trim() || !d.content.trim()) { d.error = '请填写技能名称和正文'; renderDrawer(); return; }
        if (data.skills.some((x) => x.name === slug && x.name !== d.originalName)) { d.error = '同名技能标识已存在'; renderDrawer(); return; }
        const existing = data.skills.find((x) => x.name === d.originalName);
        if (existing) {
          existing.name = slug; existing.displayName = d.displayName.trim();
          existing.description = d.description.trim(); existing.content = d.content;
        } else {
          data.skills.unshift({
            name: slug, displayName: d.displayName.trim(), description: d.description.trim(),
            content: d.content, origin: 'local', sourceHint: '本地自建 · 受管技能目录',
            sizeText: `${Math.max(0.4, d.content.length / 400).toFixed(1)} KB`, enabled: true, tone: 'blue', icon: 'spark',
          });
        }
        closeDrawer(); renderAll(); toast('技能已保存');
      };
      return;
    }

    if (d.kind === 'skill-add') {
      crumb.textContent = '能力管理 / Skill';
      title.textContent = '添加技能';
      body.innerHTML = `
        <div class="mode-switch-bar" role="tablist">
          <button class="mode-switch-btn${d.subMode === 'folder' ? ' active' : ''}" type="button" id="add-mode-folder">从文件夹导入（推荐）</button>
          <button class="mode-switch-btn${d.subMode === 'manual' ? ' active' : ''}" type="button" id="add-mode-manual">手动编写 SKILL.md</button>
        </div>
        ${d.subMode === 'folder' ? `
          <div class="folder-dropzone">
            <div class="folder-dropzone-top">
              <b>选择包含 SKILL.md 的本地目录</b>
              <div style="display:flex;gap:6px">
                <button class="btn xs" type="button" id="pick-valid-folder">选择示例有效目录</button>
                <button class="btn xs ghost" type="button" id="pick-invalid-folder">模拟缺少 SKILL.md</button>
              </div>
            </div>
            ${d.folderPicked ? `<div class="folder-path-pill mono">${esc(d.folderPath)}</div>` : '<span class="field-hint">导入后会整目录复制到受管技能目录，删除原文件夹不影响副本。</span>'}
          </div>
          ${d.folderPicked === 'valid' ? `
            <div class="form-row-2">
              <div class="field"><label>识别名称</label><input class="input" readonly value="${esc(d.folderName)}"></div>
              <div class="field"><label for="folder-slug">受管标识</label><input class="input mono" id="folder-slug" value="${esc(d.folderSlug)}"></div>
            </div>
            <div class="field"><label>识别描述</label><input class="input" readonly value="${esc(d.folderDesc)}"></div>
            <div class="field"><label>正文预览</label><textarea class="textarea mono" rows="6" readonly>${esc(d.folderBody)}</textarea></div>
          ` : ''}
        ` : `
          <div class="form-row-2">
            <div class="field"><label for="man-name">技能名称</label><input class="input" id="man-name" value="${esc(d.manualName)}" placeholder="例如：单元测试生成器"></div>
            <div class="field"><label for="man-slug">调用标识</label><input class="input mono" id="man-slug" value="${esc(d.manualSlug)}" placeholder="unit-test-gen"></div>
          </div>
          <div class="field"><label for="man-desc">描述</label><textarea class="textarea" id="man-desc" rows="2" placeholder="说明该技能的适用场景与输出规范">${esc(d.manualDesc)}</textarea></div>
          <div class="field"><label for="man-body">正文</label><textarea class="textarea mono" id="man-body" rows="9" placeholder="# 技能指令正文...">${esc(d.manualBody)}</textarea></div>
        `}
        ${d.error ? `<p class="form-err" role="alert">${esc(d.error)}</p>` : ''}`;
      foot.innerHTML = `
        <span class="drawer-foot-note">整目录复制为受管副本，外部删除不影响使用</span>
        <button class="btn sm" type="button" id="dr-cancel">取消</button>
        <button class="btn sm primary" type="button" id="dr-add-submit" ${d.subMode === 'folder' && d.folderPicked !== 'valid' ? 'disabled' : ''}>
          ${d.subMode === 'folder' ? '导入为受管副本' : '保存并添加'}
        </button>`;
      $('add-mode-folder').onclick = () => { d.subMode = 'folder'; d.error = ''; renderDrawer(); };
      $('add-mode-manual').onclick = () => { d.subMode = 'manual'; d.error = ''; renderDrawer(); };
      if ($('pick-valid-folder')) $('pick-valid-folder').onclick = () => { d.folderPicked = 'valid'; d.folderPath = 'D:\\skills\\openapi-diff-check'; d.error = ''; renderDrawer(); };
      if ($('pick-invalid-folder')) $('pick-invalid-folder').onclick = () => { d.folderPicked = 'invalid'; d.folderPath = 'D:\\skills\\empty-dir'; d.error = '所选文件夹没有 SKILL.md，请确认目录根部包含 SKILL.md 说明文件。'; renderDrawer(); };
      if ($('folder-slug')) $('folder-slug').oninput = (e) => { d.folderSlug = e.target.value; };
      if ($('man-name')) $('man-name').oninput = (e) => { d.manualName = e.target.value; };
      if ($('man-slug')) $('man-slug').oninput = (e) => { d.manualSlug = e.target.value; };
      if ($('man-desc')) $('man-desc').oninput = (e) => { d.manualDesc = e.target.value; };
      if ($('man-body')) $('man-body').oninput = (e) => { d.manualBody = e.target.value; };
      $('dr-cancel').onclick = closeDrawer;
      $('dr-add-submit').onclick = () => {
        if (d.subMode === 'folder') {
          const slug = d.folderSlug.trim();
          if (!/^[a-z0-9][a-z0-9-]{0,47}$/.test(slug)) { d.error = '受管标识仅可使用小写字母、数字与中划线'; renderDrawer(); return; }
          if (data.skills.some((x) => x.name === slug)) { d.error = '同名技能标识已存在'; renderDrawer(); return; }
          data.skills.unshift({
            name: slug, displayName: d.folderName, description: d.folderDesc, content: d.folderBody,
            origin: 'managed', sourceHint: '受管副本 · 文件夹导入', sizeText: '1.7 KB', enabled: true, tone: 'teal', icon: 'fileCode',
          });
          closeDrawer(); renderAll(); toast(`已导入技能 /${slug}`);
        } else {
          const slug = d.manualSlug.trim();
          if (!/^[a-z0-9][a-z0-9-]{0,47}$/.test(slug)) { d.error = '标识仅可使用小写字母、数字与中划线'; renderDrawer(); return; }
          if (!d.manualName.trim() || !d.manualBody.trim()) { d.error = '请填写名称与正文'; renderDrawer(); return; }
          data.skills.unshift({
            name: slug, displayName: d.manualName.trim(), description: d.manualDesc.trim() || '自定义技能',
            content: d.manualBody, origin: 'local', sourceHint: '本地自建 · 受管技能目录', sizeText: '1.2 KB', enabled: true, tone: 'blue', icon: 'spark',
          });
          closeDrawer(); renderAll(); toast(`已新建技能 /${slug}`);
        }
      };
      return;
    }

    if (d.kind === 'skill-scan') {
      crumb.textContent = '能力管理 / Skill';
      title.textContent = '扫描导入其他 Agent 技能';
      const pickedCount = Object.values(d.selected).filter(Boolean).length;
      body.innerHTML = `
        <span class="field-hint">只读扫描本机常见 Agent 技能目录，不会执行任何脚本；勾选后复制为 NestCraft 受管副本。</span>
        ${data.skillScanGroups.map((g) => `
          <section class="scan-group">
            <div class="scan-group-h">
              <b>${esc(g.agent)}</b>
              <span class="scan-group-path mono" title="${esc(g.root)}">${esc(g.root)}</span>
              ${!g.exists ? '<span class="pill muted">未找到目录</span>' : ''}
            </div>
            ${g.items.map((item) => {
              const locked = item.imported;
              return `<label class="scan-row${locked ? ' is-locked' : ''}">
                <input type="checkbox" data-sk-pick="${esc(item.source)}" ${d.selected[item.source] ? 'checked' : ''} ${locked ? 'disabled' : ''}>
                <span class="scan-row-main">
                  <b>${esc(item.name)} <span class="slug-chip mono">/${esc(item.slug)}</span></b>
                  <span>${esc(item.description)}</span>
                </span>
                ${locked ? '<span class="pill muted">已导入</span>' : ''}
              </label>`;
            }).join('')}
          </section>`).join('')}
        ${d.error ? `<p class="form-err" role="alert">${esc(d.error)}</p>` : ''}`;
      foot.innerHTML = `
        <span class="drawer-foot-note">已选 ${pickedCount} 项可导入技能</span>
        <button class="btn sm" type="button" id="dr-cancel">取消</button>
        <button class="btn sm primary" type="button" id="dr-scan-import" ${pickedCount ? '' : 'disabled'}>导入所选 (${pickedCount})</button>`;
      body.querySelectorAll('[data-sk-pick]').forEach((cb) => {
        cb.onchange = () => { d.selected[cb.dataset.skPick] = cb.checked; d.error = ''; renderDrawer(); };
      });
      $('dr-cancel').onclick = closeDrawer;
      $('dr-scan-import').onclick = () => {
        let added = 0;
        data.skillScanGroups.forEach((g) => {
          g.items.forEach((item) => {
            if (!item.imported && d.selected[item.source]) {
              item.imported = true;
              d.selected[item.source] = false;
              data.skills.unshift({
                name: item.slug, displayName: item.name, description: item.description,
                content: `# ${item.name}\n\n导入自 ${g.agent} 受管副本。`, origin: 'managed',
                sourceHint: `受管副本 · 来自 ${g.agent}`, sizeText: '2.1 KB', enabled: true, tone: 'violet', icon: 'spark',
              });
              added += 1;
            }
          });
        });
        closeDrawer(); renderAll(); toast(`已导入 ${added} 个受管技能`);
      };
      return;
    }

    if (d.kind === 'mcp-edit') {
      crumb.textContent = '能力管理 / MCP';
      title.textContent = d.isEdit ? `编辑 MCP · ${d.name}` : '添加 MCP 服务器';
      const isLoopback = /^https:\/\/(127\.0\.0\.1|localhost|\[::1\])(?::\d+)?(\/|$)/i.test(d.url.trim());
      body.innerHTML = `
        <div class="mode-switch-bar" role="tablist">
          <button class="mode-switch-btn${d.tab === 'form' ? ' active' : ''}" type="button" id="mcp-tab-form">表单配置</button>
          <button class="mode-switch-btn${d.tab === 'json' ? ' active' : ''}" type="button" id="mcp-tab-json">JSON 导入 / 粘贴</button>
        </div>
        ${d.tab === 'json' ? `
          <div class="field">
            <label for="mcp-json-input">粘贴标准 mcpServers 或单对象 JSON</label>
            <textarea class="textarea mono" id="mcp-json-input" rows="8" placeholder='{"mcpServers":{"demo":{"command":"npx","args":["-y","..."]}}}'>${esc(d.jsonText)}</textarea>
          </div>
          <div style="display:flex;justify-content:flex-end">
            <button class="btn sm" type="button" id="mcp-json-parse">解析并填充到表单</button>
          </div>
        ` : ''}
        <div class="field">
          <label>传输协议</label>
          <div class="transport-cards">
            <button class="transport-opt${d.transport === 'stdio' ? ' active' : ''}" type="button" data-tr="stdio">
              <b>STDIO</b>
              <span>本地可执行命令与子进程管道</span>
            </button>
            <button class="transport-opt${d.transport === 'http' ? ' active' : ''}" type="button" data-tr="http">
              <b>HTTP</b>
              <span>远程或本机 Streamable HTTP 端点</span>
            </button>
          </div>
        </div>
        <div class="field">
          <label for="mcp-name">名称 <span class="field-hint">字母、数字、下划线或中划线（1–32）</span></label>
          <input class="input mono" id="mcp-name" value="${esc(d.name)}" placeholder="例如 workspace-files">
        </div>
        ${d.transport === 'stdio' ? `
          <div class="field">
            <label for="mcp-cmd">启动命令</label>
            <input class="input mono" id="mcp-cmd" value="${esc(d.commandLine)}" placeholder="npx">
          </div>
          <div class="field">
            <label for="mcp-args">额外参数 <span class="field-hint">每行一项，原样保留空格</span></label>
            <textarea class="textarea mono" id="mcp-args" rows="3" placeholder="-y&#10;@modelcontextprotocol/server-filesystem">${esc(d.argsText)}</textarea>
          </div>
          <div class="field">
            <label for="mcp-env">环境变量 <span class="field-hint">每行一项 KEY=value</span></label>
            <textarea class="textarea mono" id="mcp-env" rows="3" placeholder="API_KEY=your-key&#10;LOG_LEVEL=warn">${esc(d.envText)}</textarea>
          </div>
        ` : `
          <div class="field">
            <label for="mcp-url">服务 URL</label>
            <input class="input mono" id="mcp-url" type="url" value="${esc(d.url)}" placeholder="https://example.com/mcp">
          </div>
          <div class="field">
            <label for="mcp-auth">认证方式</label>
            <select class="select" id="mcp-auth">
              <option value="oauth" ${d.authMode === 'oauth' ? 'selected' : ''}>OAuth（推荐，由 NestCraft 管理授权）</option>
              <option value="bearer" ${d.authMode === 'bearer' ? 'selected' : ''}>静态令牌（Bearer Token）</option>
              <option value="none" ${d.authMode === 'none' ? 'selected' : ''}>无认证</option>
            </select>
          </div>
          ${d.authMode === 'bearer' ? `<div class="field">
            <label for="mcp-token">Bearer 令牌</label>
            <input class="input mono" id="mcp-token" type="password" value="${esc(d.authToken)}" placeholder="${d.isEdit ? '留空保留原令牌' : '粘贴服务提供的访问令牌'}">
          </div>` : ''}
          ${isLoopback ? `<div class="loopback-row">
            <span>信任本机 loopback 自签名 HTTPS 证书</span>
            <button class="cap-switch" type="button" role="switch" id="mcp-tls" aria-checked="${d.allowInsecureLocalTls ? 'true' : 'false'}" aria-label="信任本机自签名证书"></button>
          </div>` : ''}
        `}
        ${d.error ? `<p class="form-err" role="alert">${esc(d.error)}</p>` : ''}`;
      foot.innerHTML = `
        <span class="drawer-foot-note">仅保存配置；连接测试与启停在卡片上进行</span>
        <button class="btn sm" type="button" id="dr-cancel">取消</button>
        <button class="btn sm primary" type="button" id="dr-mcp-save">保存</button>`;

      $('mcp-tab-form').onclick = () => { d.tab = 'form'; d.error = ''; renderDrawer(); };
      $('mcp-tab-json').onclick = () => { d.tab = 'json'; d.error = ''; renderDrawer(); };
      if ($('mcp-json-input')) $('mcp-json-input').oninput = (e) => { d.jsonText = e.target.value; };
      if ($('mcp-json-parse')) $('mcp-json-parse').onclick = () => {
        try {
          const parsed = JSON.parse(d.jsonText);
          const map = parsed.mcpServers || parsed.mcp_servers || parsed.servers;
          const entryName = map ? Object.keys(map)[0] : (parsed.name || 'imported-mcp');
          const cfg = map ? map[entryName] : parsed;
          if (!cfg || typeof cfg !== 'object') throw new Error('未识别到有效的 MCP 配置对象');
          d.name = entryName;
          d.transport = cfg.url ? 'http' : 'stdio';
          d.commandLine = cfg.command || '';
          d.argsText = Array.isArray(cfg.args) ? cfg.args.join('\n') : '';
          d.envText = cfg.env ? Object.entries(cfg.env).map(([k, v]) => `${k}=${v}`).join('\n') : '';
          d.url = cfg.url || '';
          d.tab = 'form';
          d.error = '';
          renderDrawer();
          toast(`已解析「${entryName}」并回填表单`);
        } catch (err) {
          d.error = `JSON 解析失败：${err.message}`;
          renderDrawer();
        }
      };
      body.querySelectorAll('[data-tr]').forEach((btn) => {
        btn.onclick = () => { d.transport = btn.dataset.tr; d.error = ''; renderDrawer(); };
      });
      $('mcp-name').oninput = (e) => { d.name = e.target.value; };
      if ($('mcp-cmd')) $('mcp-cmd').oninput = (e) => { d.commandLine = e.target.value; };
      if ($('mcp-args')) $('mcp-args').oninput = (e) => { d.argsText = e.target.value; };
      if ($('mcp-env')) $('mcp-env').oninput = (e) => { d.envText = e.target.value; };
      if ($('mcp-url')) $('mcp-url').oninput = (e) => {
        const beforeLoop = /^https:\/\/(127\.0\.0\.1|localhost|\[::1\])(?::\d+)?(\/|$)/i.test(d.url.trim());
        d.url = e.target.value;
        const afterLoop = /^https:\/\/(127\.0\.0\.1|localhost|\[::1\])(?::\d+)?(\/|$)/i.test(d.url.trim());
        if (beforeLoop !== afterLoop) renderDrawer();
      };
      if ($('mcp-auth')) $('mcp-auth').onchange = (e) => { d.authMode = e.target.value; renderDrawer(); };
      if ($('mcp-token')) $('mcp-token').oninput = (e) => { d.authToken = e.target.value; };
      if ($('mcp-tls')) $('mcp-tls').onclick = () => { d.allowInsecureLocalTls = !d.allowInsecureLocalTls; renderDrawer(); };
      $('dr-cancel').onclick = closeDrawer;
      $('dr-mcp-save').onclick = () => {
        const name = d.name.trim();
        if (!/^[A-Za-z0-9_-]{1,32}$/.test(name)) { d.error = '名称限字母、数字、下划线与中划线，长度 1–32'; renderDrawer(); return; }
        if (d.transport === 'stdio' && !d.commandLine.trim()) { d.error = 'STDIO 需填写启动命令'; renderDrawer(); return; }
        if (d.transport === 'http' && !/^https?:\/\//.test(d.url.trim())) { d.error = 'HTTP 地址需为有效的 http(s) URL'; renderDrawer(); return; }
        if (data.mcps.some((x) => x.name === name && x.id !== d.id)) { d.error = '同名 MCP 服务器已存在'; renderDrawer(); return; }
        const env = {};
        if (d.transport === 'stdio' && d.envText.trim()) {
          const lines = d.envText.split(/\r?\n/);
          for (let i = 0; i < lines.length; i++) {
            const line = lines[i].trim();
            if (!line) continue;
            const eq = line.indexOf('=');
            if (eq < 1) { d.error = `环境变量第 ${i + 1} 行需为 KEY=value`; renderDrawer(); return; }
            env[line.slice(0, eq).trim()] = line.slice(eq + 1);
          }
        }
        const args = d.transport === 'stdio' ? d.argsText.split(/\r?\n/).filter((l) => l.trim() !== '') : [];
        const existing = data.mcps.find((x) => x.id === d.id);
        if (existing) {
          Object.assign(existing, {
            name, transport: d.transport, command: d.commandLine.trim(), args, env,
            url: d.url.trim(), authMode: d.authMode, allowInsecureLocalTls: d.allowInsecureLocalTls,
            verifyState: 'idle', verifyText: '未验证连接',
          });
        } else {
          data.mcps.unshift({
            id: 'mcp-' + Date.now(), name, transport: d.transport, command: d.commandLine.trim(),
            args, env, url: d.url.trim(), enabled: true, authMode: d.authMode,
            authStatus: 'unauthenticated', allowInsecureLocalTls: d.allowInsecureLocalTls,
            verifyState: 'idle', verifyText: '未验证连接', tools: [],
          });
        }
        closeDrawer(); renderAll(); toast('MCP 配置已保存');
      };
      return;
    }

    if (d.kind === 'mcp-scan') {
      crumb.textContent = '能力管理 / MCP';
      title.textContent = '扫描导入 MCP 服务器';
      const pickedCount = Object.values(d.selected).filter(Boolean).length;
      body.innerHTML = `
        <span class="field-hint">扫描本机其他 Agent 的 MCP 配置并转为受管配置；敏感环境变量值仅写入密钥文件、界面不回显。</span>
        ${data.mcpScanGroups.map((g) => `
          <section class="scan-group">
            <div class="scan-group-h">
              <b>${esc(g.agent)}</b>
              <span class="scan-group-path mono" title="${esc(g.root)}">${esc(g.root)}</span>
              ${!g.exists ? '<span class="pill muted">未找到配置</span>' : ''}
            </div>
            ${g.items.map((item) => {
              const key = `${item.agent}:${item.name}`;
              return `<label class="scan-row${item.imported ? ' is-locked' : ''}">
                <input type="checkbox" data-mcp-pick="${esc(key)}" ${d.selected[key] ? 'checked' : ''} ${item.imported ? 'disabled' : ''}>
                <span class="scan-row-main">
                  <b>${esc(item.name)} <span class="pill ${item.transport === 'stdio' ? 'teal' : 'violet'}">${item.transport.toUpperCase()}</span></b>
                  <span class="mono">${esc(item.url || item.command)}</span>
                  ${item.envKeys.length ? `<span>环境变量 ${item.envKeys.length} 个（值不回显）</span>` : ''}
                </span>
                ${item.imported ? '<span class="pill muted">已导入</span>' : ''}
              </label>`;
            }).join('')}
          </section>`).join('')}
        <div style="display:flex;align-items:center;justify-content:space-between;padding-top:4px">
          <span class="field-hint">也可直接导入标准 mcpServers JSON 文件</span>
          <button class="btn xs ghost" type="button" id="scan-goto-json">改用 JSON 粘贴/导入 ${ICONS.arrowRight}</button>
        </div>`;
      foot.innerHTML = `
        <span class="drawer-foot-note">已选 ${pickedCount} 个服务器</span>
        <button class="btn sm" type="button" id="dr-cancel">取消</button>
        <button class="btn sm primary" type="button" id="dr-mcp-scan-ok" ${pickedCount ? '' : 'disabled'}>导入所选 (${pickedCount})</button>`;
      body.querySelectorAll('[data-mcp-pick]').forEach((cb) => {
        cb.onchange = () => { d.selected[cb.dataset.mcpPick] = cb.checked; renderDrawer(); };
      });
      $('scan-goto-json').onclick = () => openMcpEditor(null, true);
      $('dr-cancel').onclick = closeDrawer;
      $('dr-mcp-scan-ok').onclick = () => {
        let added = 0;
        data.mcpScanGroups.forEach((g) => {
          g.items.forEach((item) => {
            const key = `${item.agent}:${item.name}`;
            if (!item.imported && d.selected[key]) {
              item.imported = true;
              d.selected[key] = false;
              data.mcps.unshift({
                id: 'mcp-' + Date.now() + '-' + added,
                name: item.name, transport: item.transport,
                command: item.command || '', args: [], env: {}, url: item.url || '',
                enabled: true, authMode: item.transport === 'http' ? 'oauth' : 'none',
                authStatus: 'unauthenticated', allowInsecureLocalTls: false,
                verifyState: 'idle', verifyText: '未验证连接', tools: [],
              });
              added += 1;
            }
          });
        });
        closeDrawer(); renderAll(); toast(`已导入 ${added} 个 MCP 服务器`);
      };
    }
  }

  function renderAll() {
    renderCounts();
    renderHeadActions();
    renderToolbarRight();
    renderPanel();
    renderDrawer();
  }

  /* ================================================================
     场景切换器与初始化
     ================================================================ */
  function applyScene(scene) {
    data = makeInitialData();
    searchDraft = Object.assign({}, data.searchSaved, { engines: data.searchSaved.engines.slice(), tavilyKey: '', keenableKey: '' });
    ui.skillQuery = ''; ui.skillFilter = 'all';
    ui.mcpQuery = ''; ui.mcpFilter = 'all'; ui.mcpHighlightId = null;
    ui.toolQuery = ''; ui.toolRisk = 'all'; ui.openToolGroups = new Set();
    ui.searchExpandedEngine = null; ui.searchDisclosureOpen = false;
    ui.searchTests = {}; ui.searchTesting = false;
    ui.loadError = false; ui.drawer = null; ui.confirmDeleteMcpId = null;

    const html = document.documentElement;
    if (scene === 'dark') {
      html.setAttribute('data-theme', 'dark');
      ui.tab = 'mcp';
    } else if (!new URLSearchParams(location.search).get('theme')) {
      html.setAttribute('data-theme', 'light');
    }

    switch (scene) {
      case 'skill':
        ui.tab = 'skill';
        break;
      case 'skill-edit':
        ui.tab = 'skill';
        openSkillEdit(data.skills[0]);
        break;
      case 'skill-folder':
        ui.tab = 'skill';
        openSkillAdd('folder');
        ui.drawer.folderPicked = 'valid';
        break;
      case 'skill-scan':
        ui.tab = 'skill';
        openSkillScan();
        break;
      case 'mcp':
        ui.tab = 'mcp';
        break;
      case 'mcp-edit':
        ui.tab = 'mcp';
        openMcpEditor(data.mcps[0], false);
        break;
      case 'mcp-scan':
        ui.tab = 'mcp';
        openMcpScan();
        break;
      case 'tools':
        ui.tab = 'tool';
        ui.openToolGroups = new Set(['builtin:search', 'builtin:requirements', 'mcp:mcp-3']);
        break;
      case 'tools-collapsed':
        ui.tab = 'tool';
        data.builtinToolsEnabled = false;
        ui.openToolGroups = new Set();
        break;
      case 'search':
        ui.tab = 'search';
        data.searchSaved.engines = ['bing', 'ddg', 'keenable'];
        searchDraft.engines = ['bing', 'ddg', 'keenable'];
        ui.searchExpandedEngine = 'keenable';
        ui.searchTests = {
          bing: { state: 'ok', text: '成功 · 返回 10 条结果 · 286ms' },
          ddg: { state: 'fail', text: '失败（rate_limit）· 触发反爬限流，已自动保留降级链路' },
          keenable: { state: 'ok', text: '成功 · 公共档 · 返回 8 条结果 · 360ms' },
        };
        break;
      case 'search-keenable-key':
        ui.tab = 'search';
        data.searchSaved.engines = ['bing', 'ddg', 'keenable'];
        searchDraft.engines = ['bing', 'ddg', 'keenable'];
        data.searchSaved.hasKeenableKey = true;
        ui.searchExpandedEngine = 'keenable';
        ui.searchTests = {
          bing: { state: 'ok', text: '成功 · 返回 10 条结果 · 286ms' },
          keenable: { state: 'ok', text: '成功 · API Key · 返回 8 条结果 · 360ms' },
        };
        break;
      case 'search-keenable-off':
        ui.tab = 'search';
        ui.searchExpandedEngine = 'keenable';
        break;
      case 'search-tavily-config':
        ui.tab = 'search';
        ui.searchExpandedEngine = 'tavily';
        break;
      case 'empty-error':
        ui.tab = 'skill';
        ui.loadError = true;
        break;
      case 'narrow':
        ui.tab = 'skill';
        break;
      case 'dark':
        ui.tab = 'mcp';
        break;
      default:
        ui.tab = 'skill';
    }

    renderAll();
    if ($('scene-select')) $('scene-select').value = scene;
  }

  // 事件绑定
  document.querySelectorAll('.cap-tab').forEach((btn) => {
    btn.onclick = () => {
      ui.tab = btn.dataset.tab;
      ui.loadError = false;
      closeDrawer();
      renderAll();
    };
  });

  $('drawer-close-btn').onclick = closeDrawer;
  $('drawer-backdrop').onclick = (e) => { if (e.target === $('drawer-backdrop')) closeDrawer(); };
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && ui.drawer) closeDrawer(); });

  $('scene-select').onchange = (e) => applyScene(e.target.value);
  $('theme-toggle').onclick = () => {
    const cur = document.documentElement.getAttribute('data-theme');
    document.documentElement.setAttribute('data-theme', cur === 'dark' ? 'light' : 'dark');
  };

  const params = new URLSearchParams(location.search);
  const initTheme = params.get('theme');
  if (initTheme === 'dark' || initTheme === 'light') {
    document.documentElement.setAttribute('data-theme', initTheme);
  }
  applyScene(params.get('scene') || 'skill');
})();
