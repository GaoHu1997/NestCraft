/* CR-159 / UI-CR159-v1：知识库（「典藏书册与档案卷宗」风）与服务器管理（「机架刀片与硬件遥测台」风）差异化重设计（仅设计资源）。
   - 知识库接管 Screens.knowledgePage / Screens.home("knowledge")：
     保留 .kb-card[data-kb-open]、[data-c070-open] 图标砖配色浮层、[data-act="kb-grant-open"] 授权、
     [data-act="open-kb"] 进入、.kb-card-more 更多菜单（编辑/重新扫描/删除）及双击非交互区域进入阅读器（CR-123）。
   - 服务器接管 Screens.serversPage / Screens.home("servers")：
     保留 .c075-host[data-c075-open]、[data-c075="add"|"edit"|"del"|"retry-list"]、官方 16 种 OS 标志且不可配置、
     无连接/断开手动开关（进入工作台自动发起连接、关闭页签自动断开，CR-075）。 */
window.CR159 = (() => {
  "use strict";
  const UI = window.UI;
  if (!UI) return null;
  const { D, esc, icon, store, openWindow, openDialog, dlgShell, closeDialog, toast, kbIconId, iconColorPair, render } = UI;
  const Screens = window.Screens = window.Screens || {};

  /* 备份默认夹具，允许在「默认样例」与「多态压力对照夹具」之间无损切换 */
  const BASE_KB_LIBS = (D.knowledge?.libraries || []).map(l => ({ ...l, grantedTo: [...(l.grantedTo || [])] }));
  const BASE_KB_DOCS = JSON.parse(JSON.stringify(D.knowledge?.docs || {}));
  const BASE_SERVERS = JSON.parse(JSON.stringify(D.servers || []));

  /* 知识库 8 项高低密度混排馆藏夹具（覆盖：全部项目可读、多项目授权折叠 +N、未授权仅本人、已停用、长描述、无描述、大篇数与不同书脊色卡） */
  const MIXED_KB_LIBS = [
    { id: "KB-01", name: "栖造研发工程总典", desc: "架构规范、Tauri 双端契约、代码审查与版本发布SOP全集。", owner: "林澈", enabled: true, granted: true, allProjects: true, grantedTo: [], icon: "bookOpen", iconColor: "teal", sourceKind: "managed-directory", revision: 42, noteCount: 186, updated: "今天 14:20" },
    { id: "KB-02", name: "用户访谈与竞品调研卷宗", desc: "2026 Q4 桌面研发工具深度访谈纪要、痛点矩阵与体验走查报告。", owner: "陈雨", enabled: true, granted: true, allProjects: false, grantedTo: ["PRJ-1042", "PRJ-1018", "PRJ-1009", "PRJ-1031"], icon: "layers", iconColor: "amber", sourceKind: "managed-directory", revision: 19, noteCount: 64, updated: "昨天 17:05" },
    { id: "KB-03", name: "生产集群 SRE 应急预案库", desc: "SSH 跳板审批准则、数据库锁死排查手册与故障复盘归档。", owner: "周野", enabled: true, granted: true, allProjects: false, grantedTo: ["PRJ-1031"], icon: "shield", iconColor: "indigo", sourceKind: "managed-directory", revision: 27, noteCount: 93, updated: "12-15 11:40" },
    { id: "KB-04", name: "个人读书笔记与论文摘录", desc: "分布式一致性、向量索引量化与本地小模型推理阅读卡片（私人馆藏）。", owner: "林澈", enabled: true, granted: false, allProjects: false, grantedTo: [], icon: "book", iconColor: "violet", sourceKind: "managed-directory", revision: 8, noteCount: 312, updated: "12-14 21:15" },
    { id: "KB-05", name: "清算合规与账务制度汇编", desc: "", owner: "林澈", enabled: true, granted: true, allProjects: false, grantedTo: ["PRJ-1042", "PRJ-1031"], icon: "scale", iconColor: "blue", sourceKind: "managed-directory", revision: 11, noteCount: 47, updated: "12-12 09:30" },
    { id: "KB-06", name: "品牌视觉与官网多格式素材册", desc: "Logo 矢量规范、色彩令牌、发布会 PPT 母版及对外宣传手册原件。", owner: "陈雨", enabled: true, granted: false, allProjects: false, grantedTo: [], icon: "palette", iconColor: "rose", sourceKind: "managed-directory", revision: 15, noteCount: 28, updated: "12-10 16:00" },
    { id: "KB-07", name: "历史旧版 API 归档卷（封存）", desc: "v1 早期内部协议草稿，仅保留本地查阅，已停止向 AI 会话提供检索。", owner: "周野", enabled: false, granted: false, allProjects: false, grantedTo: [], icon: "box", iconColor: "slate", sourceKind: "managed-directory", revision: 3, noteCount: 15, updated: "11-20 10:00" },
    { id: "KB-08", name: "开源许可证与第三方合规清单", desc: "MIT / Apache-2.0 / AGPL-3.0 依赖审计记录与随包声明模板。", owner: "", enabled: true, granted: true, allProjects: true, grantedTo: [], icon: "clipboard", iconColor: "green", sourceKind: "managed-directory", revision: 6, noteCount: 12, updated: "12-08 15:10" }
  ];

  /* 服务器 9 台多发行版/多负载状态机架夹具（覆盖：正常水位 <70%、预警水位 70-84%、高危水位 >=85%、未采样 —、未知 OS、多种官方 OS 标志、密钥/密码/免认证） */
  const MIXED_SERVERS = [
    { id: "SRV-01", name: "预约核心 · 生产主节点", host: "ops@10.16.4.21", port: 22, username: "ops", authType: "key", group: "生产环境", status: "online", os: "Ubuntu 24.04 LTS", uptime: "48 天 11 小时", last: "刚刚", cpu: [28, 34, 30, 36], mem: { used: 18.6, total: 32 }, disk: { used: 168, total: 400 }, load: [0.82, 0.76, 0.71], files: ["/srv/booking", "/var/log/booking"] },
    { id: "SRV-02", name: "向量构建与推理节点 · GPU", host: "ai@10.16.8.104", port: 2222, username: "ai", authType: "key", group: "生产环境", status: "online", os: "Rocky Linux 9.4", uptime: "19 天 4 小时", last: "1 分钟前", cpu: [86, 91, 88, 90], mem: { used: 50.4, total: 64 }, disk: { used: 720, total: 1000 }, load: [6.4, 5.9, 5.2], files: ["/data/models", "/srv/worker"] },
    { id: "SRV-03", name: "持续集成构建机 · Runner-01", host: "ci@203.0.113.51", port: 22, username: "ci", authType: "key", group: "CI 集群", status: "online", os: "Debian 12", uptime: "7 天 9 小时", last: "3 分钟前", cpu: [62, 58, 44, 71], mem: { used: 14.2, total: 32 }, disk: { used: 445, total: 500 }, load: [3.1, 2.8, 2.4], files: ["/var/lib/ci"] },
    { id: "SRV-04", name: "Windows 桌面打包签名机", host: "builder@10.16.12.88", port: 22, username: "builder", authType: "password", group: "CI 集群", status: "online", os: "Windows Server 2022", uptime: "15 天 2 小时", last: "8 分钟前", cpu: [18, 22, 15, 21], mem: { used: 11.2, total: 32 }, disk: { used: 310, total: 512 }, load: [0.4, 0.3, 0.3], files: ["C:/BuildAgent"] },
    { id: "SRV-05", name: "冷备归档存储网关", host: "arch@198.51.100.28", port: 22, username: "arch", authType: "key", group: "灾备归档", status: "offline", os: "AlmaLinux 9.3", uptime: "—", last: "从未", cpu: [], mem: null, disk: null, load: [], files: [] },
    { id: "SRV-06", name: "边缘网关 · 华东接入点", host: "edge@10.24.1.9", port: 22022, username: "edge", authType: "key", group: "边缘节点", status: "online", os: "Alpine Linux 3.20", uptime: "92 天 1 小时", last: "2 分钟前", cpu: [12, 10, 14, 12], mem: { used: 0.9, total: 4 }, disk: { used: 6.2, total: 32 }, load: [0.12, 0.1, 0.09], files: ["/etc/nginx"] },
    { id: "SRV-07", name: "预发联调沙箱 · Staging", host: "dev@10.16.6.45", port: 22, username: "dev", authType: "password", group: "测试环境", status: "online", os: "Fedora 40", uptime: "5 天 16 小时", last: "5 分钟前", cpu: [41, 39, 45, 43], mem: { used: 12.0, total: 16 }, disk: { used: 84, total: 160 }, load: [1.2, 1.1, 0.9], files: ["/home/dev"] },
    { id: "SRV-08", name: "macOS 公证构建节点", host: "release@10.16.12.90", port: 22, username: "release", authType: "key", group: "CI 集群", status: "online", os: "macOS 15 Sequoia", uptime: "21 天 7 小时", last: "12 分钟前", cpu: [25, 29, 22, 24], mem: { used: 10.5, total: 24 }, disk: { used: 220, total: 500 }, load: [0.9, 0.8, 0.7], files: ["/Users/release"] },
    { id: "SRV-09", name: "新登记待探测主机", host: "root@192.0.2.199", port: 22, username: "root", authType: "none", group: "", status: "offline", os: "未知", uptime: "—", last: "从未", cpu: [], mem: null, disk: null, load: [], files: [] }
  ];

  const OS_DEFS = [
    { id: "ubuntu", re: /ubuntu/i, label: "Ubuntu", file: "ubuntu.svg" },
    { id: "debian", re: /debian/i, label: "Debian", file: "debian.svg" },
    { id: "centos", re: /centos/i, label: "CentOS", file: "centos.svg" },
    { id: "rocky", re: /rocky/i, label: "Rocky Linux", file: "rockylinux.svg" },
    { id: "alma", re: /alma/i, label: "AlmaLinux", file: "almalinux.svg" },
    { id: "fedora", re: /fedora/i, label: "Fedora", file: "fedora.svg" },
    { id: "arch", re: /arch\s*linux|\barch\b/i, label: "Arch Linux", file: "archlinux.svg" },
    { id: "opensuse", re: /open\s*suse|\bsuse\b|\bsles\b/i, label: "openSUSE", file: "opensuse.svg" },
    { id: "alpine", re: /alpine/i, label: "Alpine Linux", file: "alpinelinux.svg" },
    { id: "amazon", re: /amazon/i, label: "Amazon Linux", file: "amazon.svg" },
    { id: "oracle", re: /oracle/i, label: "Oracle Linux", file: "oracle.svg" },
    { id: "redhat", re: /red\s*hat|\brhel\b/i, label: "Red Hat", file: "redhat.svg" },
    { id: "freebsd", re: /freebsd/i, label: "FreeBSD", file: "freebsd.svg" },
    { id: "windows", re: /windows/i, label: "Windows", file: "windows.svg" },
    { id: "macos", re: /mac\s*os|macos|darwin|os\s*x/i, label: "macOS", file: "apple.svg" },
    { id: "linux", re: /linux/i, label: "Linux", file: "linux.svg" }
  ];

  const KB_SOURCE_DEFAULT = { "KB-01": "bookOpen", "KB-02": "layers", "KB-03": "book" };

  const state = {
    kbTab: "libraries",    // libraries | memory
    kbFilter: "all",       // all | granted | private | disabled
    kbQuery: "",
    kbState: "default",    // default | loading | error | empty
    kbFixture: "base",     // base | cr159-mixed

    srvGroup: "all",       // all | <groupName>
    srvQuery: "",
    srvState: "default",   // default | loading | error | empty
    srvFixture: "base"     // base | cr159-mixed
  };

  function applyKbFixture(mode) {
    if (mode === "cr159-mixed") {
      state.kbFixture = "cr159-mixed";
      D.knowledge.libraries = MIXED_KB_LIBS.map(l => ({ ...l, grantedTo: [...(l.grantedTo || [])] }));
    } else {
      state.kbFixture = "base";
      D.knowledge.libraries = BASE_KB_LIBS.map(l => ({ ...l, grantedTo: [...(l.grantedTo || [])] }));
      D.knowledge.docs = JSON.parse(JSON.stringify(BASE_KB_DOCS));
    }
  }

  function applySrvFixture(mode) {
    if (mode === "cr159-mixed") {
      state.srvFixture = "cr159-mixed";
      D.servers = JSON.parse(JSON.stringify(MIXED_SERVERS));
    } else {
      state.srvFixture = "base";
      D.servers = JSON.parse(JSON.stringify(BASE_SERVERS));
    }
  }

  /* URL 参数初始化 */
  const params = new URLSearchParams(location.search);
  if (params.get("theme") === "dark" || params.get("theme") === "light") {
    store.theme = params.get("theme");
    document.documentElement.dataset.theme = store.theme;
  }
  if (params.get("fixture") === "cr159-kb") {
    applyKbFixture("cr159-mixed");
    store.active = "home";
    store.homePage = "knowledge";
  } else if (params.get("fixture") === "cr159-servers") {
    applySrvFixture("cr159-mixed");
    store.active = "home";
    store.homePage = "servers";
  }
  if (params.get("page") === "knowledge") {
    store.active = "home";
    store.homePage = "knowledge";
    if (["default", "loading", "error", "empty"].includes(params.get("state"))) state.kbState = params.get("state");
  } else if (params.get("page") === "servers") {
    store.active = "home";
    store.homePage = "servers";
    const st = params.get("state") || params.get("c075");
    if (["default", "loading", "error", "empty"].includes(st)) state.srvState = st;
  }

  /* ============================================================================
     一、知识库渲染（典藏书册与档案卷宗风）
     ============================================================================ */
  function kbDocCount(lib) {
    if (typeof lib.noteCount === "number") return lib.noteCount;
    const list = D.knowledge?.docs?.[lib.id];
    if (Array.isArray(list) && list.length > 0) return list.length;
    return Number(lib.docs) || 0;
  }
  function kbEnabled(lib) {
    return lib.enabled !== undefined ? Boolean(lib.enabled) : lib.granted !== false;
  }
  function kbHasGrant(lib) {
    return Boolean(lib.allProjects || (Array.isArray(lib.grantedTo) && lib.grantedTo.length > 0) || (lib.granted && !Array.isArray(lib.grantedTo)));
  }
  function kbColorId(lib) {
    const valid = ["blue", "teal", "violet", "amber", "green", "rose", "indigo", "orange", "slate", "sand"];
    if (lib.iconColor && valid.includes(lib.iconColor)) return lib.iconColor;
    if (lib.tone && valid.includes(lib.tone)) return lib.tone;
    return "teal";
  }
  function projectNameById(pid) {
    const found = (D.projects || []).find(p => p.id === pid);
    return found ? found.name : pid;
  }

  function renderKbGrantChips(lib) {
    if (!kbEnabled(lib)) {
      return `<span class="tag gray">库已停用 · 暂停 AI 检索</span>`;
    }
    if (lib.allProjects) {
      return `<span class="tag green">全部项目可读</span>`;
    }
    const list = Array.isArray(lib.grantedTo) ? lib.grantedTo : (lib.granted ? ["PRJ-1042"] : []);
    if (!list.length) {
      return `<span class="tag gray">仅本人可读（未授权项目）</span>`;
    }
    const shown = list.slice(0, 3).map(pid => {
      const nm = projectNameById(pid);
      return `<span class="tag blue" title="${esc("已授权只读检索：" + nm)}">${esc(nm)}</span>`;
    });
    const rest = list.slice(3);
    if (rest.length > 0) {
      const restNames = rest.map(projectNameById).join("、");
      shown.push(`<span class="tag c159-more" title="${esc("其余授权项目：" + restNames)}">+${rest.length}</span>`);
    }
    return shown.join("");
  }

  function renderKbCard(lib) {
    const enabled = kbEnabled(lib);
    const colorId = kbColorId(lib);
    const [bg, fg] = iconColorPair(colorId) || ["#e8f7f3", "#0b7d70"];
    const icName = kbIconId(lib, KB_SOURCE_DEFAULT[lib.id] || "bookOpen");
    const docsCount = kbDocCount(lib);
    const rev = lib.revision != null ? lib.revision : Math.max(1, docsCount);
    const desc = String(lib.desc || lib.description || "").trim();
    const owner = String(lib.owner || "").trim();
    const srcLabel = lib.sourceKind === "connector" ? "多源连接" : "本地原件目录";
    const metaParts = [srcLabel];
    if (owner) metaParts.push(owner);
    if (lib.updated) metaParts.push(lib.updated);

    return `<article class="card kb-card ${enabled ? "" : "is-disabled"}" style="--kb-spine:var(--c51c-${esc(colorId)}-strong);--kb-wash:var(--c51c-${esc(colorId)}-soft)" data-kb-open="${esc(lib.id)}" title="双击进入知识库">
      <div class="c159-kb-top">
        <button type="button" class="icon-tile-btn" data-c070-open="${esc(lib.id)}" data-c070-kind="kb" title="选择知识库图标与颜色" aria-label="选择知识库图标与颜色">
          <span class="kb-icon" style="background:${bg};color:${fg}" data-kb-tile="${esc(lib.id)}">${icon(icName, "ico-20")}</span>
        </button>
        <div class="c159-kb-title-col kb-main">
          <div class="c159-kb-title-row">
            <b title="${esc(lib.name)}">${esc(lib.name)}</b>
          </div>
          <p class="c159-kb-desc ${desc ? "" : "is-empty"}" title="${esc(desc || "双击卡片空白处打开阅读与目录管理")}">${esc(desc || "本地多格式原件馆藏，支持全文、引用与卡片索引")}</p>
        </div>
        <div class="c159-kb-stamp" aria-label="馆藏篇数与索引版本">
          <span class="c159-kb-stamp-num">${docsCount}<small>篇</small></span>
          <span class="c159-kb-stamp-rev">索引 v${rev}</span>
        </div>
      </div>

      <div class="c159-kb-grant-band">
        <span class="c159-kb-grant-lbl">${icon("shield", "ico-14")}AI 授权</span>
        <div class="c159-kb-grant-chips">${renderKbGrantChips(lib)}</div>
      </div>

      <div class="c159-kb-foot kb-card-foot">
        <div class="c159-kb-meta">
          <span class="c159-kb-state ${enabled ? "" : "off"}">${enabled ? "已启用" : "已停用"}</span>
          <span>·</span>
          <span class="c159-kb-meta-text" title="${esc(metaParts.join(" · "))}">${esc(metaParts.join(" · "))}</span>
        </div>
        <div class="kb-card-actions">
          <button type="button" class="btn sm" data-act="kb-grant-open" data-id="${esc(lib.id)}">授权</button>
          <button type="button" class="btn sm primary" data-act="open-kb" data-id="${esc(lib.id)}">进入</button>
          <details class="kb-card-more">
            <summary class="icon-btn" aria-label="更多操作" title="更多操作">${icon("more", "ico-14")}</summary>
            <div class="kb-card-menu" role="menu">
              <button type="button" role="menuitem" data-act="kb-edit" data-id="${esc(lib.id)}">${icon("edit", "ico-14")}编辑</button>
              <button type="button" role="menuitem" class="danger" data-act="kb-delete" data-id="${esc(lib.id)}">${icon("trash", "ico-14")}删除</button>
            </div>
          </details>
        </div>
      </div>
    </article>`;
  }

  function renderKbSkeletons() {
    return `<div class="kb-grid" aria-busy="true" aria-label="知识库加载中">${Array.from({ length: 4 }, () => `<div class="c159-kb-skel" aria-hidden="true">
      <div style="display:flex;align-items:center;gap:12px">
        <span class="c159-shimmer" style="width:44px;height:44px;border-radius:10px;flex:0 0 auto"></span>
        <div style="flex:1;display:grid;gap:6px">
          <span class="c159-shimmer" style="width:52%;height:15px"></span>
          <span class="c159-shimmer" style="width:82%;height:12px"></span>
        </div>
        <span class="c159-shimmer" style="width:82px;height:46px;border-radius:8px;flex:0 0 auto"></span>
      </div>
      <span class="c159-shimmer" style="width:100%;height:34px;border-radius:7px"></span>
      <div style="display:flex;align-items:center;justify-content:space-between;padding-top:9px;border-top:1px solid var(--line-soft)">
        <span class="c159-shimmer" style="width:44%;height:14px"></span>
        <span class="c159-shimmer" style="width:136px;height:26px;border-radius:6px"></span>
      </div>
    </div>`).join("")}</div>`;
  }

  function knowledgePage() {
    const forced = new URLSearchParams(location.search).get("c075");
    const vState = forced && ["loading", "error", "empty"].includes(forced) ? forced : state.kbState;
    const allLibs = vState === "empty" ? [] : (D.knowledge?.libraries || []);
    const q = state.kbQuery.trim().toLowerCase();

    const cntAll = allLibs.length;
    const cntGranted = allLibs.filter(l => kbEnabled(l) && kbHasGrant(l)).length;
    const cntPrivate = allLibs.filter(l => kbEnabled(l) && !kbHasGrant(l)).length;
    const cntDisabled = allLibs.filter(l => !kbEnabled(l)).length;
    const totalDocs = allLibs.reduce((s, l) => s + kbDocCount(l), 0);

    const rows = allLibs.filter(lib => {
      if (state.kbFilter === "granted" && !(kbEnabled(lib) && kbHasGrant(lib))) return false;
      if (state.kbFilter === "private" && !(kbEnabled(lib) && !kbHasGrant(lib))) return false;
      if (state.kbFilter === "disabled" && kbEnabled(lib)) return false;
      if (!q) return true;
      const grantNames = (lib.grantedTo || []).map(projectNameById).join(" ");
      const hay = `${lib.name || ""} ${lib.desc || ""} ${lib.owner || ""} ${grantNames}`.toLowerCase();
      return hay.includes(q);
    });

    let bodyHtml = "";
    if (state.kbTab === "memory") {
      bodyHtml = `<div class="c159-mem-demo">
        <b>个人记忆库（FEAT-026 既有页签入口保持）</b>
        <p class="caption">用于跨会话沉淀事实、偏好、目标与决策；本轮 CR-159 仅重设计「知识库」馆藏卡片视图，记忆内部子视图保持既有设计不变。</p>
        <div><button type="button" class="btn sm" data-c159-kb="tab" data-tab="libraries">返回知识库馆藏列表</button></div>
      </div>`;
    } else if (vState === "loading") {
      bodyHtml = renderKbSkeletons();
    } else if (vState === "error") {
      bodyHtml = `<div class="c159-state-card" role="alert">
        <span class="c159-state-ico err">${icon("alert", "ico-20")}</span>
        <b>知识库馆藏列表加载失败</b>
        <p>未能读取本地知识索引元数据（SQLITE_BUSY）。本地原件目录与 Markdown 文档完好无损。</p>
        <div class="c159-state-acts"><button type="button" class="btn primary" data-c159-kb="retry">${icon("refresh", "ico-14")}重试加载</button></div>
      </div>`;
    } else if (allLibs.length === 0) {
      bodyHtml = `<div class="c159-state-card">
        <span class="c159-state-ico">${icon("bookOpen", "ico-20")}</span>
        <b>还没有知识库馆藏</b>
        <p>新建后将绑定本机明文文件夹；拷入 Markdown、Office 或 PDF 原件会自动建立全文索引与知识图谱。</p>
        <div class="c159-state-acts"><button type="button" class="btn primary" data-c159-kb="create">${icon("plus", "ico-14")}新建知识库</button></div>
      </div>`;
    } else if (rows.length === 0) {
      bodyHtml = `<div class="c159-state-card">
        <span class="c159-state-ico">${icon("search", "ico-20")}</span>
        <b>没有匹配的知识库</b>
        <p>未找到符合当前授权状态或关键词的馆藏卷宗。</p>
        <div class="c159-state-acts"><button type="button" class="btn" data-c159-kb="clear-filter">清空筛选条件</button></div>
      </div>`;
    } else {
      bodyHtml = `<div class="kb-grid">${rows.map(renderKbCard).join("")}</div>`;
    }

    return `<div class="page c159-kb-page" data-ui-version="UI-CR159-KB-v1">
      <div class="c159-kb-tabs" role="tablist" aria-label="知识库页面">
        <button type="button" class="c159-kb-tab" role="tab" aria-selected="${state.kbTab === "libraries"}" data-c159-kb="tab" data-tab="libraries">${icon("bookOpen", "ico-14")}知识库</button>
        <button type="button" class="c159-kb-tab" role="tab" aria-selected="${state.kbTab === "memory"}" data-c159-kb="tab" data-tab="memory">${icon("sparkles", "ico-14")}记忆</button>
      </div>

      ${state.kbTab === "libraries" ? `
      <div class="c159-kb-head">
        <div class="titles">
          <h1 class="page-title">知识库</h1>
          <p class="page-sub">本地多格式文件为权威原件；按项目授予只读检索权后，AI 方可引用有界片段。双击书册卡片进入阅读器。</p>
        </div>
        <div class="page-actions">
          <button type="button" class="btn primary" data-c159-kb="create">${icon("plus", "ico-14")}新建知识库</button>
        </div>
      </div>

      <div class="c159-kb-toolbar">
        <div class="c159-kb-seg" role="tablist" aria-label="馆藏状态筛选">
          <button type="button" role="tab" aria-selected="${state.kbFilter === "all"}" data-c159-kb="filter" data-val="all">全部馆藏<span class="c159-seg-n">${cntAll}</span></button>
          <button type="button" role="tab" aria-selected="${state.kbFilter === "granted"}" data-c159-kb="filter" data-val="granted">已授权项目<span class="c159-seg-n">${cntGranted}</span></button>
          <button type="button" role="tab" aria-selected="${state.kbFilter === "private"}" data-c159-kb="filter" data-val="private">仅本人<span class="c159-seg-n">${cntPrivate}</span></button>
          <button type="button" role="tab" aria-selected="${state.kbFilter === "disabled"}" data-c159-kb="filter" data-val="disabled">已停用<span class="c159-seg-n">${cntDisabled}</span></button>
        </div>

        <label class="c159-search">
          ${icon("search", "ico-14")}
          <input id="c159-kb-search" aria-label="搜索知识库" placeholder="搜索馆藏名称、主题、维护人或授权项目" value="${esc(state.kbQuery)}">
          ${q ? `<button type="button" class="c159-search-clear" data-c159-kb="clear-query" aria-label="清除搜索">${icon("x", "ico-12")}</button>` : ""}
        </label>

        <span class="c159-kb-total-pill">${icon("library", "ico-14")}${cntAll} 个馆藏库 · ${totalDocs} 篇原件</span>
      </div>` : ""}

      ${bodyHtml}

      <div class="c159-foot">
        <span>本地明文目录权威存储 · 缺少项目授权记录时默认拒绝 AI 读取</span>
        <div class="c159-demo-bar" role="group" aria-label="知识库设计状态预览">
          <span>状态预览：</span>
          <button type="button" class="c159-demo-chip ${state.kbState === "default" && state.kbFixture === "base" ? "on" : ""}" data-c159-kb="scene" data-fixture="base" data-state="default">默认 3 库</button>
          <button type="button" class="c159-demo-chip ${state.kbState === "default" && state.kbFixture === "cr159-mixed" ? "on" : ""}" data-c159-kb="scene" data-fixture="cr159-mixed" data-state="default">8 库装帧混排</button>
          <button type="button" class="c159-demo-chip ${state.kbState === "loading" ? "on" : ""}" data-c159-kb="scene" data-state="loading">骨架加载</button>
          <button type="button" class="c159-demo-chip ${state.kbState === "empty" ? "on" : ""}" data-c159-kb="scene" data-state="empty">空馆藏</button>
          <button type="button" class="c159-demo-chip ${state.kbState === "error" ? "on" : ""}" data-c159-kb="scene" data-state="error">读取失败</button>
        </div>
      </div>
    </div>`;
  }


  /* ============================================================================
     二、服务器管理渲染（机架刀片与硬件遥测台风）
     ============================================================================ */
  function osMeta(os) {
    const text = String(os || "");
    if (!text || text === "未知" || text === "系统未知") return null;
    return OS_DEFS.find(d => d.re.test(text)) || null;
  }
  function osTile(os) {
    const meta = osMeta(os);
    if (!meta) {
      return `<span class="c075-os-tile" title="系统未知" aria-label="系统未知">${icon("server", "ico-18")}</span>`;
    }
    return `<span class="c075-os-tile" title="${esc(meta.label)}"><img src="os-logos/${meta.file}" alt="${esc(meta.label)} 标识"></span>`;
  }
  function hostAddr(s) {
    const raw = String(s.host || "");
    const at = raw.indexOf("@");
    const user = at >= 0 ? raw.slice(0, at) : (s.username || "ops");
    const host = at >= 0 ? raw.slice(at + 1) : raw;
    return `${user}@${host}:${s.port || 22}`;
  }
  function pctNum(v) {
    return v == null || Number.isNaN(Number(v)) ? null : Math.max(0, Math.min(100, Math.round(Number(v))));
  }
  function hostMetrics(s) {
    const cpu = Array.isArray(s.cpu) && s.cpu.length ? pctNum(s.cpu.reduce((a, b) => a + b, 0) / s.cpu.length) : pctNum(s.cpuPct);
    const mem = s.mem && s.mem.total ? pctNum((s.mem.used / s.mem.total) * 100) : pctNum(s.memPct);
    const disk = s.disk && s.disk.total ? pctNum((s.disk.used / s.disk.total) * 100) : pctNum(s.diskPct);
    return { cpu, mem, disk };
  }
  function gaugeLevel(val) {
    if (val == null) return "is-null";
    if (val >= 85) return "is-crit";
    if (val >= 70) return "is-warn";
    return "is-ok";
  }
  function authLabel(authType) {
    if (authType === "password") return "密码";
    if (authType === "none") return "免密";
    return "密钥";
  }

  function renderGauge(label, val) {
    const cls = gaugeLevel(val);
    const txt = val == null ? "—" : `${val}%`;
    return `<div class="c159-gauge ${cls}">
      <div class="c159-gauge-head"><span>${esc(label)}</span></div>
      <div class="c159-gauge-val">${txt}</div>
      <div class="c159-meter" aria-hidden="true">${val == null ? "" : `<i style="width:${val}%"></i>`}</div>
    </div>`;
  }

  function renderHostCard(s) {
    const m = hostMetrics(s);
    const sampled = m.cpu != null || m.mem != null || m.disk != null || (s.last && s.last !== "从未");
    const highLoad = [m.cpu, m.mem, m.disk].some(v => v != null && v >= 85);
    const group = String(s.group || s.groupTag || "").trim();
    const addr = hostAddr(s);
    const lastStr = s.last && s.last !== "从未" ? `采样于 ${s.last}` : "未采样";
    const osText = s.os && s.os !== "未知" ? s.os : "系统未知";

    return `<article class="c075-host ${sampled ? "" : "is-unsampled"} ${highLoad ? "is-highload" : ""}" role="button" tabindex="0" data-c075-open="${esc(s.id)}" aria-label="${esc("进入 " + s.name + " 工作台")}">
      <div class="c159-srv-top c075-host-top">
        <span class="c159-os-wrap">
          ${osTile(s.os)}
          <i class="c159-sample-led ${sampled ? "" : "idle"}" title="${sampled ? "已有采样快照" : "尚未连接采样"}" aria-hidden="true"></i>
        </span>
        <div class="c159-host-id c075-host-id">
          <div class="c159-host-title c075-host-name">
            <b title="${esc(s.name)}">${esc(s.name)}</b>
            ${group ? `<span class="c159-group-badge">${esc(group)}</span>` : ""}
          </div>
          <div class="c159-ssh-row">
            <span class="c159-ssh-pill c075-host-addr" title="${esc(addr)}">${esc(addr)}</span>
            <span class="c159-auth-tag">${esc(authLabel(s.authType))}</span>
          </div>
        </div>
        <div class="c159-host-acts c075-host-acts">
          <button class="icon-btn" type="button" data-c075="edit" data-id="${esc(s.id)}" title="编辑" aria-label="${esc("编辑 " + s.name)}">${icon("pen", "ico-14")}</button>
          <button class="icon-btn" type="button" data-c075="del" data-id="${esc(s.id)}" title="删除" aria-label="${esc("删除 " + s.name)}">${icon("trash", "ico-14")}</button>
        </div>
      </div>

      <div class="c159-telemetry-pod" aria-label="主机硬件遥测指标">
        ${renderGauge("CPU", m.cpu)}
        ${renderGauge("内存", m.mem)}
        ${renderGauge("磁盘", m.disk)}
      </div>

      <div class="c159-srv-foot c075-host-foot">
        <span class="c159-srv-os-name" title="${esc(osText)}">${esc(osText)}</span>
        <span class="c159-srv-foot-right">
          <span>${esc(lastStr)}</span>
          <span class="c159-enter-hint" aria-hidden="true">终端 →</span>
        </span>
      </div>
    </article>`;
  }

  function renderSrvSkeletons() {
    return `<div class="c075-grid" aria-busy="true" aria-label="主机列表加载中">${Array.from({ length: 6 }, () => `<div class="c159-srv-skel" aria-hidden="true">
      <div style="display:flex;align-items:center;gap:12px">
        <span class="c159-shimmer" style="width:42px;height:42px;border-radius:10px;flex:0 0 auto"></span>
        <div style="flex:1;display:grid;gap:6px">
          <span class="c159-shimmer" style="width:62%;height:15px"></span>
          <span class="c159-shimmer" style="width:76%;height:18px;border-radius:5px"></span>
        </div>
      </div>
      <span class="c159-shimmer" style="width:100%;height:78px;border-radius:9px"></span>
      <div style="display:flex;align-items:center;justify-content:space-between;padding-top:6px;border-top:1px solid var(--line-soft)">
        <span class="c159-shimmer" style="width:40%;height:13px"></span>
        <span class="c159-shimmer" style="width:32%;height:13px"></span>
      </div>
    </div>`).join("")}</div>`;
  }

  function serversPage() {
    const forced = new URLSearchParams(location.search).get("c075");
    const vState = forced && ["loading", "error", "empty"].includes(forced) ? forced : state.srvState;
    const allHosts = vState === "empty" ? [] : (D.servers || []);
    const q = state.srvQuery.trim().toLowerCase();

    /* 动态提取现有分组列表，保证分组胶囊 100% 源自真实数据 */
    const groupCounts = new Map();
    allHosts.forEach(h => {
      const g = String(h.group || h.groupTag || "").trim();
      if (g) groupCounts.set(g, (groupCounts.get(g) || 0) + 1);
    });
    const groups = [...groupCounts.entries()];
    if (state.srvGroup !== "all" && !groupCounts.has(state.srvGroup)) {
      state.srvGroup = "all";
    }

    const rows = allHosts.filter(h => {
      const g = String(h.group || h.groupTag || "").trim();
      if (state.srvGroup !== "all" && g !== state.srvGroup) return false;
      if (!q) return true;
      const hay = `${h.name || ""} ${hostAddr(h)} ${h.os || ""} ${g}`.toLowerCase();
      return hay.includes(q);
    });

    const sampledCount = allHosts.filter(h => {
      const m = hostMetrics(h);
      return m.cpu != null || m.mem != null || m.disk != null || (h.last && h.last !== "从未");
    }).length;
    const highLoadCount = allHosts.filter(h => {
      const m = hostMetrics(h);
      return [m.cpu, m.mem, m.disk].some(v => v != null && v >= 85);
    }).length;

    let mainHtml = "";
    if (vState === "loading") {
      mainHtml = renderSrvSkeletons();
    } else if (vState === "error") {
      mainHtml = `<div class="c159-state-card" role="alert">
        <span class="c159-state-ico err">${icon("alert", "ico-20")}</span>
        <b>服务器列表读取失败</b>
        <p>连接本机数据服务超时，未发起任何远端 SSH 连接。</p>
        <div class="c159-state-acts"><button type="button" class="btn primary" data-c159-srv="retry">${icon("refresh", "ico-14")}重试</button></div>
      </div>`;
    } else if (allHosts.length === 0) {
      mainHtml = `<div class="c159-state-card">
        <span class="c159-state-ico">${icon("server", "ico-20")}</span>
        <b>还没有服务器</b>
        <p>登记 SSH 主机地址与认证方式；点击主机卡片进入工作台时自动建立连接。</p>
        <div class="c159-state-acts"><button type="button" class="btn primary" data-c075="add">${icon("plus", "ico-14")}添加主机</button></div>
      </div>`;
    } else if (rows.length === 0) {
      mainHtml = `<div class="c159-state-card">
        <span class="c159-state-ico">${icon("search", "ico-20")}</span>
        <b>没有匹配的主机</b>
        <p>当前环境分组或搜索词下未找到对应主机。</p>
        <div class="c159-state-acts"><button type="button" class="btn" data-c159-srv="clear-filter">清空筛选条件</button></div>
      </div>`;
    } else {
      mainHtml = `<div class="c075-grid">${rows.map(renderHostCard).join("")}</div>`;
    }

    return `<div class="page c159-srv-page" data-ui-version="UI-CR159-SRV-v1">
      <div class="page-h c159-srv-head">
        <h1 class="page-title">服务器管理</h1>
        <div class="c075-head-actions">
          <button class="btn primary" type="button" data-c075="add">${icon("plus", "ico-14")}添加主机</button>
        </div>
      </div>

      <div class="c159-srv-toolbar">
        <div class="c159-kb-seg" role="tablist" aria-label="主机环境分组">
          <button type="button" role="tab" aria-selected="${state.srvGroup === "all"}" data-c159-srv="group" data-val="all">全部<span class="c159-seg-n">${allHosts.length}</span></button>
          ${groups.map(([gName, cnt]) => `<button type="button" role="tab" aria-selected="${state.srvGroup === gName}" data-c159-srv="group" data-val="${esc(gName)}">${esc(gName)}<span class="c159-seg-n">${cnt}</span></button>`).join("")}
        </div>

        <label class="c159-search">
          ${icon("search", "ico-14")}
          <input id="c159-srv-search" aria-label="搜索主机" placeholder="搜索主机名、IP 端口或系统" value="${esc(state.srvQuery)}">
          ${q ? `<button type="button" class="c159-search-clear" data-c159-srv="clear-query" aria-label="清除搜索">${icon("x", "ico-12")}</button>` : ""}
        </label>

        <div class="c159-srv-fleet">
          ${highLoadCount > 0 && vState === "default" ? `<span class="c159-fleet-chip"><i class="c159-fleet-dot warn"></i>高负载 ${highLoadCount}</span>` : ""}
          <span class="c159-fleet-chip"><i class="c159-fleet-dot"></i>已采样 ${sampledCount} / ${allHosts.length} 台</span>
        </div>
      </div>

      ${mainHtml}

      <div class="c159-foot">
        <span>点击主机卡片自动连接终端与巡检工作台，关闭页签自动断开 · 共 ${allHosts.length} 台</span>
        <div class="c159-demo-bar" role="group" aria-label="服务器设计状态预览">
          <span>状态预览：</span>
          <button type="button" class="c159-demo-chip ${state.srvState === "default" && state.srvFixture === "base" ? "on" : ""}" data-c159-srv="scene" data-fixture="base" data-state="default">默认 3 台</button>
          <button type="button" class="c159-demo-chip ${state.srvState === "default" && state.srvFixture === "cr159-mixed" ? "on" : ""}" data-c159-srv="scene" data-fixture="cr159-mixed" data-state="default">9 台多系统遥测</button>
          <button type="button" class="c159-demo-chip ${state.srvState === "loading" ? "on" : ""}" data-c159-srv="scene" data-state="loading">骨架加载</button>
          <button type="button" class="c159-demo-chip ${state.srvState === "empty" ? "on" : ""}" data-c159-srv="scene" data-state="empty">空主机</button>
          <button type="button" class="c159-demo-chip ${state.srvState === "error" ? "on" : ""}" data-c159-srv="scene" data-state="error">读取失败</button>
        </div>
      </div>
    </div>`;
  }

  /* 知识库新建演示弹窗 */
  function openCreateKbModal() {
    const body = `<div class="form-grid">
      <div class="form-row"><label>馆藏名称</label><input class="input" id="c159-kb-new-name" placeholder="例如：架构设计规范库"></div>
      <div class="form-row"><label>内容摘要</label><input class="input" id="c159-kb-new-desc" placeholder="一句话描述该知识库的收录范围"></div>
      <div class="form-row"><label>维护人</label><input class="input" id="c159-kb-new-owner" value="${esc(D.user?.name || "林澈")}" placeholder="填写负责人"></div>
    </div>`;
    openDialog(dlgShell("新建知识库", "在数据目录创建明文原件文件夹并初始化索引", body,
      `<button class="btn" type="button" data-act="close-dialog">取消</button><button class="btn primary" type="button" data-c159-kb="create-save">创建知识库</button>`, "modal-sm"));
  }

  /* 事件绑定 */
  document.addEventListener("click", e => {
    const kbBtn = e.target.closest("[data-c159-kb]");
    if (kbBtn) {
      e.preventDefault();
      e.stopPropagation();
      const act = kbBtn.dataset.c159Kb;
      if (act === "tab") { state.kbTab = kbBtn.dataset.tab; render(); }
      else if (act === "filter") { state.kbFilter = kbBtn.dataset.val; render(); }
      else if (act === "clear-query") { state.kbQuery = ""; render(); document.getElementById("c159-kb-search")?.focus(); }
      else if (act === "clear-filter") { state.kbQuery = ""; state.kbFilter = "all"; render(); }
      else if (act === "retry") { state.kbState = "default"; render(); }
      else if (act === "create") { openCreateKbModal(); }
      else if (act === "create-save") {
        const name = (document.getElementById("c159-kb-new-name")?.value || "").trim();
        if (!name) { toast("请填写馆藏名称"); return; }
        const desc = (document.getElementById("c159-kb-new-desc")?.value || "").trim();
        const owner = (document.getElementById("c159-kb-new-owner")?.value || "").trim();
        const id = "KB-" + (10 + (D.knowledge.libraries.length + 1));
        D.knowledge.libraries.unshift({ id, name, desc, owner, enabled: true, granted: false, allProjects: false, grantedTo: [], icon: "bookOpen", iconColor: "teal", revision: 1, noteCount: 0, updated: "刚刚" });
        D.knowledge.docs[id] = [];
        state.kbState = "default";
        closeDialog();
        toast("已创建知识库：" + name);
        render();
      } else if (act === "scene") {
        if (kbBtn.dataset.fixture) applyKbFixture(kbBtn.dataset.fixture);
        if (kbBtn.dataset.state) state.kbState = kbBtn.dataset.state;
        state.kbTab = "libraries";
        render();
      }
      return;
    }

    const srvBtn = e.target.closest("[data-c159-srv]");
    if (srvBtn) {
      e.preventDefault();
      e.stopPropagation();
      const act = srvBtn.dataset.c159Srv;
      if (act === "group") { state.srvGroup = srvBtn.dataset.val; render(); }
      else if (act === "clear-query") { state.srvQuery = ""; render(); document.getElementById("c159-srv-search")?.focus(); }
      else if (act === "clear-filter") { state.srvQuery = ""; state.srvGroup = "all"; render(); }
      else if (act === "retry") { state.srvState = "default"; render(); }
      else if (act === "scene") {
        if (srvBtn.dataset.fixture) applySrvFixture(srvBtn.dataset.fixture);
        if (srvBtn.dataset.state) state.srvState = srvBtn.dataset.state;
        render();
      }
    }
  });

  /* 双击知识库卡片非交互区域进入阅读器（严格遵守 CR-123 AC-03） */
  document.addEventListener("dblclick", e => {
    const card = e.target.closest(".c159-kb-page .kb-card[data-kb-open]");
    if (!card) return;
    if (e.target.closest("button, a, input, select, textarea, summary, details, [role='menu']")) return;
    const id = card.dataset.kbOpen;
    const lib = (D.knowledge?.libraries || []).find(l => l.id === id);
    if (lib) openWindow("library", lib.id, lib.name);
  });

  /* 搜索框输入保持焦点与光标 */
  document.addEventListener("input", e => {
    if (e.target?.id === "c159-kb-search") {
      const pos = e.target.selectionStart;
      state.kbQuery = e.target.value;
      render();
      setTimeout(() => {
        const el = document.getElementById("c159-kb-search");
        if (el) { el.focus({ preventScroll: true }); if (typeof pos === "number") el.setSelectionRange(pos, pos); }
      }, 0);
    } else if (e.target?.id === "c159-srv-search") {
      const pos = e.target.selectionStart;
      state.srvQuery = e.target.value;
      render();
      setTimeout(() => {
        const el = document.getElementById("c159-srv-search");
        if (el) { el.focus({ preventScroll: true }); if (typeof pos === "number") el.setSelectionRange(pos, pos); }
      }, 0);
    }
  });

  /* 覆盖接管知识库与服务器管理首页 */
  Screens.knowledgePage = knowledgePage;
  Screens.serversPage = serversPage;
  const prevHome = Screens.home;
  Screens.home = page => {
    if (page === "knowledge") return knowledgePage();
    if (page === "servers") return serversPage();
    return prevHome ? prevHome(page) : "";
  };

  const repaint = () => {
    if (store.active === "home" && (store.homePage === "knowledge" || store.homePage === "servers")) render();
  };
  repaint();
  if (document.readyState === "complete") setTimeout(repaint, 0);
  else window.addEventListener("load", () => setTimeout(repaint, 0), { once: true });

  return { version: "UI-CR159-v1", state, applyKbFixture, applySrvFixture };
})();
