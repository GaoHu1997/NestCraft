/* UI-CR120-v1 设计稿：任务编排入口与画布（纯静态仿真，无网络、无真实调度） */
(() => {
  "use strict";

  const params = new URLSearchParams(location.search);
  const state = {
    mode: params.get("mode") === "work" ? "work" : "code",
    view: ["run", "review"].includes(params.get("view")) ? params.get("view") : "edit",
    flow: params.get("flow") === "parallel" ? "parallel" : "weekly",
    node: params.get("node") || "start",
    theme: params.get("theme") === "dark" ? "dark" : "light",
    cron: "0 18 * * 5",
    rule: "全员通过",
  };

  /* ---------- 数据（合成样例） ---------- */
  const FLOWS = {
    weekly: {
      name: "周报流水线",
      trigger: "cron 0 18 * * 5",
      enabled: true,
      last: { st: "ok", text: "成功" },
      lastAt: "2026-11-27 18:00",
      next: "2026-12-04 18:00",
      nodes: [
        { id: "start", type: "start", x: 8, y: 220, w: 96, h: 56, title: "开始", sub: "每周五 18:00", badge: "cron" },
        { id: "execA", type: "exec", x: 122, y: 220, w: 104, h: 56, title: "汇总周资料", sub: "claude" },
        { id: "reviewB", type: "review", x: 244, y: 218, w: 108, h: 60, title: "三方评审", sub: "claude·codex·grok", badge: "×3" },
        { id: "branchC", type: "branch", x: 370, y: 214, w: 96, h: 68, title: "是否通过" },
        { id: "execD", type: "exec", x: 484, y: 126, w: 100, h: 56, title: "保存成果", sub: "codex" },
        { id: "endE", type: "end", x: 606, y: 126, w: 100, h: 56, title: "结束（通过）" },
        { id: "execF", type: "exec", x: 484, y: 330, w: 100, h: 56, title: "返工修改", sub: "claude" },
        { id: "endG", type: "end", x: 606, y: 330, w: 100, h: 56, title: "结束（未通过）" },
      ],
      edges: [
        ["start", "execA"], ["execA", "reviewB"], ["reviewB", "branchC"],
        ["branchC", "execD", "通过"], ["branchC", "execF", "不通过"],
        ["execD", "endE"], ["execF", "endG"],
      ],
    },
    parallel: {
      name: "资料并行汇总",
      trigger: "手动触发",
      enabled: false,
      last: { st: "warn", text: "部分失败" },
      lastAt: "2026-11-29 10:12",
      next: "—",
      nodes: [
        { id: "start", type: "start", x: 8, y: 220, w: 90, h: 56, title: "开始", sub: "手动" },
        { id: "execA", type: "exec", x: 120, y: 220, w: 96, h: 56, title: "拆分任务", sub: "codex" },
        { id: "execB", type: "exec", x: 240, y: 96, w: 96, h: 56, title: "写正文", sub: "claude" },
        { id: "execC", type: "exec", x: 240, y: 344, w: 96, h: 56, title: "做图表", sub: "grok" },
        { id: "join", type: "join", x: 368, y: 212, w: 120, h: 72, title: "汇聚（全部完成）" },
        { id: "review", type: "review", x: 520, y: 220, w: 96, h: 56, title: "复核", sub: "codex", badge: "×3" },
        { id: "end", type: "end", x: 644, y: 220, w: 76, h: 56, title: "结束" },
      ],
      edges: [
        ["start", "execA"], ["execA", "execB"], ["execA", "execC"],
        ["execB", "join"], ["execC", "join"], ["join", "review"], ["review", "end"],
      ],
    },
  };

  const RUN = {
    flow: "周报流水线", id: "RUN-20261201-0007", trigger: "cron", started: "2026-12-01 18:00:03",
    status: { st: "running", text: "运行中" },
    rows: [
      { n: "开始", st: "succeeded", cli: "—", t: "18:00:03", r: "cron 触发（计划 18:00）" },
      { n: "汇总周资料", st: "succeeded", cli: "claude", t: "42s", r: "产物：资料摘要·v3" },
      { n: "三方评审", st: "running", cli: "claude / codex / grok", t: "1m20s", r: "第 1 轮讨论中（2/3 已回复）" },
      { n: "是否通过", st: "pending", cli: "—", t: "—", r: "等待上游评审结论" },
      { n: "保存成果", st: "pending", cli: "codex", t: "—", r: "等待「通过」分支" },
      { n: "结束（通过）", st: "pending", cli: "—", t: "—", r: "—" },
    ],
    log: "[18:00:03] run started (trigger=cron, planned=2026-12-01T18:00)\n[18:00:04] node start -> succeeded\n[18:00:05] node 汇总周资料 -> ready\n[18:00:47] node 汇总周资料 -> succeeded (artifact=summary:v3)\n[18:00:48] node 三方评审 -> gathering (members=3)\n[18:02:08] review round 1 started (2/3 replied)",
    note: "汇聚／分支未放行节点保持 pending，不显示为成功。",
  };

  /* ---------- cron 计算（仅用于预览，供设计演示） ---------- */
  function fieldMatch(v, spec) {
    if (!spec || spec === "*") return true;
    return spec.split(",").some(part => {
      if (part.includes("/")) {
        const [range, stepStr] = part.split("/");
        const step = Number(stepStr) || 1;
        let lo = 0, hi = 59;
        if (range !== "*") { const [a, b] = range.split("-").map(Number); lo = a; hi = b; }
        return v >= lo && v <= hi && (v - lo) % step === 0;
      }
      if (part.includes("-")) { const [a, b] = part.split("-").map(Number); return v >= a && v <= b; }
      return Number(part) === v;
    });
  }
  function nextRuns(cron, count) {
    const f = cron.trim().split(/\s+/);
    if (f.length !== 5) return { error: "需要 5 个字段：分 时 日 月 周" };
    const [mi, ho, dom, mon, dow] = f;
    const nums = f.map(x => x.replace(/[^0-9,\-*/]/g, ""));
    if (nums.some((x, i) => x === "" && f[i] !== "*")) return { error: "表达式含非法字符" };
    const out = [];
    const d = new Date(); d.setSeconds(0, 0); d.setMinutes(d.getMinutes() + 1);
    const wd = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
    const pad = n => String(n).padStart(2, "0");
    for (let i = 0; i < 200000 && out.length < count; i++) {
      if (fieldMatch(d.getMinutes(), mi) && fieldMatch(d.getHours(), ho) &&
          fieldMatch(d.getDate(), dom) && fieldMatch(d.getMonth() + 1, mon) &&
          fieldMatch(d.getDay(), dow)) {
        out.push(`${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${wd[d.getDay()]} ${pad(d.getHours())}:${pad(d.getMinutes())}`);
      }
      d.setMinutes(d.getMinutes() + 1);
    }
    return { runs: out };
  }

  /* ---------- 渲染 ---------- */
  const body = document.getElementById("body");
  const tabsEl = document.getElementById("tabs");
  const projName = document.getElementById("projName");

  function esc(s) { return String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c])); }

  function renderTabs() {
    tabsEl.innerHTML = (state.mode === "code"
      ? ["需求", "设计", "任务", "编码"]
      : ["文档", "编排", "成果"])
      .map(t => `<button class="tab ${(t === "任务" || t === "编排") ? "on" : ""}">${t}</button>`).join("");
    projName.textContent = state.mode === "code" ? "项目 · 官网改版（编码）" : "项目 · 市场研究资料（办公）";
  }

  function flowListHtml() {
    return Object.entries(FLOWS).map(([k, f]) => `
      <div class="flow-card ${k === state.flow ? "on" : ""}" data-flow="${k}">
        <h3>${esc(f.name)} ${f.enabled ? '<span class="pill ok">启用</span>' : '<span class="pill idle">暂停</span>'}</h3>
        <div class="flow-meta">
          <span class="pill ${f.trigger.startsWith("cron") ? "cron" : ""}">${esc(f.trigger)}</span>
          <span class="pill ${f.last.st}">上次 ${esc(f.last.text)}</span>
        </div>
        <div class="flow-meta" style="margin-top:6px">
          <span>下次：${esc(f.next)}</span>
        </div>
      </div>`).join("");
  }

  function edgePath(a, b) {
    const x1 = a.x + a.w, y1 = a.y + a.h / 2, x2 = b.x, y2 = b.y + b.h / 2;
    const mx = (x1 + x2) / 2;
    return `M ${x1} ${y1} C ${mx} ${y1}, ${mx} ${y2}, ${x2} ${y2}`;
  }

  function canvasHtml(flow, runMode) {
    const byId = Object.fromEntries(flow.nodes.map(n => [n.id, n]));
    const statusOf = id => {
      if (!runMode) return "";
      const map = { start: "succeeded", execA: "succeeded", reviewB: "running", branchC: "pending", execD: "pending", endE: "pending" };
      return map[id] || (flow.nodes.find(n => n.id === id)?.type === "end" ? "pending" : "");
    };
    const stLabel = { succeeded: "成功", running: "运行中", blocked: "阻塞", failed: "失败", pending: "等待", skipped: "跳过" };
    const wires = flow.edges.map(([from, to, label]) => {
      const a = byId[from], b = byId[to];
      const d = edgePath(a, b);
      const lx = (a.x + a.w + b.x) / 2, ly = (a.y + a.h / 2 + b.y + b.h / 2) / 2 - 4;
      return `<path d="${d}" fill="none" stroke="var(--line-strong)" stroke-width="1.6" marker-end="url(#arrow)"/>
        ${label ? `<text class="edge-label" x="${lx}" y="${ly}" text-anchor="middle">${esc(label)}</text>` : ""}`;
    }).join("");
    const nodes = flow.nodes.map(n => {
      const st = statusOf(n.id);
      const badge = n.badge ? `<span class="badge ${n.badge === "cron" ? "cron" : ""}">${esc(n.badge)}</span>` : "";
      const tag = runMode && st ? `<span class="state-tag">${stLabel[st] || st}</span>` : "";
      return `<div class="node type-${n.type} ${n.id === state.node ? "sel" : ""}" data-node="${n.id}"
        data-st="${st}" style="left:${n.x}px;top:${n.y}px;width:${n.w}px;height:${n.h}px">
        ${badge}<span class="nt">${esc(n.title)}</span>${n.sub ? `<span class="ns">${esc(n.sub)}</span>` : ""}${tag}</div>`;
    }).join("");
    return `<div class="canvas-scroll"><div class="canvas">
      <svg class="wires"><defs><marker id="arrow" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto">
        <path d="M0,0 L8,4 L0,8 z" fill="var(--line-strong)"/></marker></defs>${wires}</svg>
      ${nodes}
    </div></div>`;
  }

  /* ---------- 属性面板 ---------- */
  const field = (label, inner, hint) => `<div class="field"><label>${label}</label>${inner}${hint ? `<div class="hint">${hint}</div>` : ""}</div>`;
  const input = (v, extra = "") => `<input value="${esc(v)}" ${extra}>`;

  function inspectorHtml() {
    const flow = FLOWS[state.flow];
    const n = flow.nodes.find(x => x.id === state.node) || flow.nodes[0];
    const t = n.type;
    let head = `<h3>${esc(n.title)}</h3><div class="sub">节点类型：${({ start: "开始", exec: "执行", review: "评审", branch: "分支", join: "汇聚", end: "结束" })[t]}</div>`;
    if (t === "start") {
      const prev = nextRuns(state.cron, 5);
      const prevHtml = prev.error
        ? `<div class="err">${esc(prev.error)}</div>`
        : `<ul class="preview-times">${prev.runs.map(r => `<li><span>${esc(r)}</span><span class="simflag">仿真</span></li>`).join("")}</ul>`;
      return head +
        `<div class="field"><label>触发方式</label><div class="radio-row"><button class="on">cron 定时</button><button>手动</button></div></div>` +
        field("cron 表达式", input(state.cron, 'id="cronInput" spellcheck="false"'), "5 字段：分 时 日 月 周，例如 0 18 * * 5 = 每周五 18:00") +
        `<div id="cronPrev">${field("未来 5 次运行（Asia/Shanghai）", prevHtml)}</div>` +
        field("错过运行补偿", `<select><option>跳过（默认）</option><option>补跑一次</option></select>`) +
        field("重叠处理", `<select><option>运行中跳过本次</option><option>排队（上限 1）</option></select>`) +
        `<div class="row">${field("单次运行时长上限（分）", input("120"))}${field("单节点超时（分）", input("30"))}</div>` +
        `<div class="note warn">当前阶段仅「应用运行期间」触发；关闭应用后不会按时执行（独立 runner 未实现）。</div>`;
    }
    if (t === "exec") {
      return head +
        field("CLI", `<select><option>claude</option><option>codex</option><option>grok</option></select>`) +
        field("模型", `<select><option>继承默认路由</option><option>claude-sonnet</option><option>gpt-5-codex</option></select>`) +
        field("角色 / 提示词", `<textarea>汇总本周项目资料，输出结构化摘要与要点清单。</textarea>`) +
        field("输入", `<select><option>上游节点产物</option><option>办公文件引用…</option></select>`, "引用在运行时固定为当时内容快照") +
        field("权限挡位", `<select><option>workspace-write</option><option>read-only</option><option>danger-full-access</option></select>`) +
        `<div class="row">${field("超时（分）", input("30"))}${field("重试次数", input("1"))}</div>`;
    }
    if (t === "review") {
      const members = [["claude", "实现正确性", "claude"], ["codex", "安全与边界", "codex"], ["grok", "可维护性", "grok"]];
      const memHtml = members.map(([cli, role, cls]) => `
        <div class="member"><span class="cli-logo cli-${cls}">${cli[0].toUpperCase()}</span>
          <div class="mm">
            <select><option>${cli}</option><option>claude</option><option>codex</option><option>grok</option></select>
            <select><option>${role}</option><option>实现正确性</option><option>安全与边界</option><option>可维护性</option></select>
          </div><button class="btn ghost" title="移除">×</button></div>`).join("");
      return head +
        field(`评审成员（${members.length}，至少 2）`, memHtml + `<button class="btn">+ 添加成员</button>`) +
        field("讨论轮数", `<select><option>1 轮（默认）</option><option>2 轮</option><option>3 轮（上限）</option></select>`) +
        field("结论规则", `<select><option>${state.rule}（默认）</option><option>多数通过</option><option>主席裁决</option><option>人工终裁</option></select>`) +
        field("预算上限（tokens）", input("120000"), "达到上限停止讨论，结论记为「未完成」") +
        `<div class="note">成本估算：3 人 × 1 轮 ≈ 最多 9 次模型调用。缺席成员不计为赞成。</div>`;
    }
    if (t === "branch") {
      return head +
        field("条件来源", `<select><option>上游评审结论（verdict）</option><option>上游节点输出字段</option></select>`) +
        field("条件表达式", input('verdict == "pass"'), "真 →「通过」出边；假 → 其它出边") +
        `<div class="note">未选中的分支记为「已跳过」，不阻塞下游汇聚。</div>`;
    }
    if (t === "join") {
      return head +
        `<div class="note">汇聚语义固定为 <b>all-of</b>：等待全部「被激活」上游成功后才放行；任一被激活上游失败／取消则本节点阻塞。</div>` +
        field("被激活上游", `<div class="member"><div class="mm"><span>写正文</span></div></div><div class="member"><div class="mm"><span>做图表</span></div></div>`);
    }
    return head + field("结束状态", `<select><option>成功</option><option>失败</option><option>待人工</option></select>`);
  }

  function runHtml() {
    return `<div class="runwrap">
      <div class="run-head">
        <h2>${esc(RUN.flow)} · ${esc(RUN.id)}</h2>
        <span class="st ${RUN.status.st}">${RUN.status.text}</span>
        <div class="kv"><span>触发：${RUN.trigger}</span><span>开始：${RUN.started}</span><span>版本：v6</span></div>
        <span class="spacer"></span><button class="btn">取消运行</button>
      </div>
      <div class="rundetail">
        <div class="card"><h4>节点进度</h4>
          ${RUN.rows.map((r, i) => `<div class="node-row">
            <span class="idx">${i + 1}</span>
            <div><b>${esc(r.n)}</b><div class="reason">${esc(r.r)}</div></div>
            <span class="reason">${esc(r.cli)}</span>
            <span class="st ${r.st}">${({ succeeded: "成功", running: "运行中", blocked: "阻塞", failed: "失败", pending: "等待", skipped: "跳过" })[r.st]}</span>
          </div>`).join("")}
          <div class="note" style="margin-top:10px">${esc(RUN.note)}</div>
        </div>
        <div class="card"><h4>日志</h4><div class="logbox">${esc(RUN.log)}</div>
          <h4 style="margin-top:12px">失败分类说明</h4>
          <div class="reason">配置缺失 · 权限不足 · 额度/模型不可用 · 超时 · 执行失败 · 评审未通过</div>
        </div>
      </div>
    </div>`;
  }

  function reviewHtml() {
    const members = [
      ["claude", "实现正确性", "claude", "结论：通过。3 处实现与需求一致；建议补充空值处理测试。"],
      ["codex", "安全与边界", "codex", "结论：不通过。发现未校验越权路径读取，需修复后复审。"],
      ["grok", "可维护性", "grok", "结论：通过（附条件）。命名与分层清晰，建议拆分超长函数。"],
    ];
    const msgs = [
      { who: "claude", round: "独立评审", stance: "", text: "实现与需求一致；仅一处空值分支缺测试。" },
      { who: "codex", round: "独立评审", stance: "", text: "发现越权读取风险：路径未做授权复检，判定不通过。" },
      { who: "grok", round: "独立评审", stance: "", text: "结构清晰，建议拆分超长函数；条件通过。" },
      { who: "codex", round: "第 1 轮讨论", stance: "supplement", text: "补充证据：请求可传外部路径，未命中工作区白名单。" },
      { who: "claude", round: "第 1 轮讨论", stance: "agree", text: "认同安全意见，越权读取应阻断；我同意改为不通过。" },
      { who: "grok", round: "第 1 轮讨论", stance: "agree", text: "同意，安全优先；返工后再复核。" },
    ];
    return `<div class="review">
      <div class="review-head"><h2 style="margin:0 0 4px;font-size:15px">三方评审 · 第 1 轮讨论</h2>
        <div class="reason">规则：全员通过（默认）　成员：3　预算：≈ 9 次调用　<span class="simflag">仿真</span></div></div>
      <div class="members-row">${members.map(([cli, role, cls]) => `
        <div class="member-card"><div class="who"><span class="cli-logo cli-${cls}">${cli[0].toUpperCase()}</span>${cli}</div>
          <div class="role">角色：${role}</div></div>`).join("")}</div>
      <div class="thread">
        ${msgs.map(m => `<div class="msg"><span class="cli-logo cli-${m.who}">${m.who[0].toUpperCase()}</span>
          <div class="bubble"><div class="hdr"><b>${m.who}</b><span>${m.round}</span>
            ${m.stance ? `<span class="stance ${m.stance}">${({ agree: "同意", disagree: "反驳", supplement: "补充" })[m.stance]}</span>` : ""}</div>
            ${esc(m.text)}</div></div>`).join("")}
      </div>
      <div class="verdict fail">
        <h4>结论：不通过（verdict = fail）</h4>
        <div>综合理由：安全成员发现越权读取风险，另两成员在讨论中认同并转为不通过。</div>
        <div style="margin-top:6px">遗留问题：① 路径授权复检缺失 ② 空值分支缺测试</div>
        <div style="margin-top:6px">反对意见：无（全员最终一致）</div>
        <div class="votes">
          <span class="vote">claude · 不通过</span><span class="vote">codex · 不通过</span><span class="vote">grok · 不通过</span>
        </div>
        <div style="margin-top:8px" class="reason">该结论将驱动「不通过」分支进入返工节点。</div>
      </div>
    </div>`;
  }

  function render() {
    renderTabs();
    if (state.view === "run") {
      body.innerHTML = (state.mode === "code" ? sidebarHtml() : "") + runHtml();
    } else if (state.view === "review") {
      body.innerHTML = (state.mode === "code" ? sidebarHtml() : "") + reviewHtml();
    } else {
      const flow = FLOWS[state.flow];
      body.innerHTML =
        (state.mode === "code" ? sidebarHtml() : "") +
        `<div class="list-col">
          <div class="list-head"><h2>流程</h2><button class="btn primary">+ 新建</button></div>
          <div class="list">${flowListHtml()}</div>
        </div>
        <div class="canvas-col">
          <div class="canvas-bar"><span class="title">${esc(flow.name)}</span>
            <span class="pill ${flow.trigger.startsWith("cron") ? "cron" : ""}">${esc(flow.trigger)}</span>
            <span class="spacer"></span>
            <span class="simflag">校验通过</span>
            <button class="btn">保存</button><button class="btn primary">发布</button><button class="btn">立即运行</button>
          </div>
          ${canvasHtml(flow, false)}
        </div>
        <aside class="inspector">${inspectorHtml()}</aside>`;
    }
    bind();
  }

  function sidebarHtml() {
    return `<nav class="sidebar" aria-label="任务页二级菜单">
      <button class="side-item"><span class="ico"></span>任务记录</button>
      <button class="side-item on"><span class="ico"></span>编排</button>
      <div class="side-note">编排与任务同页；派发入口仍在「需求」页。办公项目无此菜单，改用页签。</div>
    </nav>`;
  }

  function bind() {
    document.querySelectorAll("[data-flow]").forEach(el => el.onclick = () => {
      state.flow = el.dataset.flow; state.node = "start"; render();
    });
    document.querySelectorAll("[data-node]").forEach(el => el.onclick = () => {
      state.node = el.dataset.node; render();
    });
    document.querySelectorAll("[data-view]").forEach(el => el.onclick = () => {
      state.view = el.dataset.view; syncViewButtons(); render();
    });
    const ci = document.getElementById("cronInput");
    if (ci) ci.oninput = e => {
      state.cron = e.target.value;
      const box = document.getElementById("cronPrev");
      if (box) {
        const prev = nextRuns(state.cron, 5);
        box.innerHTML = field("未来 5 次运行（Asia/Shanghai）", prev.error
          ? `<div class="err">${esc(prev.error)}</div>`
          : `<ul class="preview-times">${prev.runs.map(r => `<li><span>${esc(r)}</span><span class="simflag">仿真</span></li>`).join("")}</ul>`);
      }
    };
    const modeBtn = document.getElementById("modeBtn");
    if (modeBtn) modeBtn.onclick = () => { state.mode = state.mode === "code" ? "work" : "code"; render(); };
  }

  function syncViewButtons() {
    document.querySelectorAll("[data-view]").forEach(b => b.classList.toggle("on", b.dataset.view === state.view));
  }

  /* 顶部：入口切换（编码 / 办公） */
  const modeBtn = document.createElement("button");
  modeBtn.className = "chip host"; modeBtn.id = "modeBtn";
  modeBtn.title = "切换编码 / 办公入口";
  modeBtn.textContent = "编码入口";
  document.querySelector(".topbar").insertBefore(modeBtn, document.getElementById("themeBtn"));

  const themeBtn = document.getElementById("themeBtn");
  document.documentElement.dataset.theme = state.theme;
  themeBtn.lastChild.textContent = state.theme === "light" ? "浅色" : "深色";
  themeBtn.onclick = () => {
    state.theme = state.theme === "light" ? "dark" : "light";
    document.documentElement.dataset.theme = state.theme;
    themeBtn.lastChild.textContent = state.theme === "light" ? "浅色" : "深色";
  };

  // 初始化：按 mode 更新入口切换按钮文案
  const refreshModeLabel = () => { modeBtn.textContent = state.mode === "code" ? "编码入口" : "办公入口"; };
  const origRender = render;
  render = function () { refreshModeLabel(); origRender(); };

  syncViewButtons();
  render();
})();
