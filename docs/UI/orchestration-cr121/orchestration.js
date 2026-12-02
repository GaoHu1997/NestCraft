/* UI-CR121-v3 设计稿：任务编排入口与画布（纯静态仿真，无网络、无真实调度） */
(() => {
  "use strict";

  const params = new URLSearchParams(location.search);
  const state = {
    mode: params.get("mode") === "work" ? "work" : "code",
    view: ["run", "review", "artifacts"].includes(params.get("view")) ? params.get("view") : "edit",
    flow: params.get("flow") === "parallel" ? "parallel" : "weekly",
    node: params.get("node") || "start",
    theme: params.get("theme") === "dark" ? "dark" : "light",
    cron: "0 18 * * 5",
    scenario: params.get("state") || "normal",
    trigger: "cron",
    authorized: params.get("state") !== "readonly",
    rounds: 1,
    members: [{id:"claude", cli:"claude", model:"claude-sonnet", role:"实现正确性"},{id:"codex",cli:"codex",model:"gpt-5-codex",role:"安全与边界"}],
    history: [], notice: "", record: false, drawer: false,
    rule: "全员通过",
    inputSource: params.get("input") === "files" ? "files" : "upstream",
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
        { id: "reviewB", type: "review", x: 244, y: 218, w: 108, h: 60, title: "双人评审", sub: "claude·codex", badge: "×2" },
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
        { id: "review", type: "review", x: 520, y: 220, w: 96, h: 56, title: "复核", sub: "claude·codex", badge: "×2" },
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
  function nextRuns(cron, count) {
    const parts=cron.trim().split(/\s+/), bounds=[[0,59],[0,23],[1,31],[1,12],[0,6]];
    if(parts.length!==5)return {error:"需要 5 个字段：分 时 日 月 周，例如 0 18 * * 5"};
    let sets;
    try { sets=parts.map((part,i)=>{
      const set=new Set(),[min,max]=bounds[i];
      for(const piece of part.split(',')){
        if(!/^(?:\*|\d+(?:-\d+)?)(?:\/\d+)?$/.test(piece))throw Error('表达式含非法字符或空分段');
        const [range,stepText]=piece.split('/'),step=stepText===undefined?1:Number(stepText);
        let [lo,hi]=range==='*'?[min,max]:range.split('-').map(Number);
        if(hi===undefined)hi=stepText===undefined?lo:max;
        if(step<1||lo<min||hi>max||lo>hi)throw Error(`第 ${i+1} 字段超出 ${min}～${max} 或步长无效`);
        for(let n=lo;n<=hi;n+=step)set.add(n);
      }return set;
    }); } catch(e){return {error:e.message+'；示例 0 18 * * 5'};}
    const after=new Date(), day=new Date(after.getFullYear(),after.getMonth(),after.getDate());
    const out=[], wd=['周日','周一','周二','周三','周四','周五','周六'],pad=n=>String(n).padStart(2,'0');
    for(let i=0;i<366*32&&out.length<count;i++,day.setDate(day.getDate()+1)){
      if(!sets[3].has(day.getMonth()+1))continue;
      const dm=sets[2].has(day.getDate()),dw=sets[4].has(day.getDay());
      if(!(parts[2].includes('*')||parts[4].includes('*')?dm&&dw:dm||dw))continue;
      for(const h of [...sets[1]].sort((a,b)=>a-b))for(const m of [...sets[0]].sort((a,b)=>a-b)){
        const date=new Date(day.getFullYear(),day.getMonth(),day.getDate(),h,m);
        if(date<=after||date.getHours()!==h||date.getMinutes()!==m||out.length>=count)continue;
        out.push(`${date.getFullYear()}-${pad(date.getMonth()+1)}-${pad(date.getDate())} ${wd[date.getDay()]} ${pad(h)}:${pad(m)}`);
      }
    }
    return {runs:out};
  }

  /* ---------- 渲染 ---------- */
  const body = document.getElementById("body");
  const tabsEl = document.getElementById("tabs");
  const projName = document.getElementById("projName");

  function esc(s) { return String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c])); }

  function renderAuthControl() {
    const el = document.getElementById("authControl");
    if (!el) return;
    el.className = `auth-control ${state.authorized ? "ok" : "off"}`;
    el.innerHTML = `<span class="auth-state"><span class="auth-dot"></span>${state.authorized ? "项目执行已授权" : "项目执行未授权"}</span><button class="btn" data-action="authorize">${state.authorized ? "撤销授权" : "授权执行"}</button>`;
    el.title = state.authorized ? "编排执行默认已授权；撤销后阻止新的执行" : "编排执行已撤销；授权后恢复";
  }

  function renderTabs() {
    tabsEl.innerHTML = (state.mode === "code"
      ? ["工作台", "需求", "设计", "任务", "编码"]
      : ["工作台", "文档", "编排", "成果"])
      .map(t => `<button class="tab ${(t === "任务" || (t === "编排" && state.view !== "artifacts") || (t === "成果" && state.view === "artifacts")) ? "on" : ""}" ${t === "成果" ? 'data-office-tab="artifacts"' : t === "编排" ? 'data-office-tab="edit"' : ''}>${t}</button>`).join("");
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
          <span>上次：${esc(f.lastAt)}</span><span>下次：${esc(f.next)}</span><button class="btn ghost" data-toggle="${k}">${f.enabled ? "暂停" : "恢复"}</button>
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
      return `<div tabindex="0" role="button" aria-label="${esc(n.title)}" class="node type-${n.type} ${n.id === state.node ? "sel" : ""}" data-node="${n.id}"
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
    let head = `<button class="btn inspector-close" id="closeInspector">关闭属性</button><h3>${esc(n.title)}</h3><div class="sub">节点类型：${({ start: "开始", exec: "执行", review: "评审", branch: "分支", join: "汇聚", end: "结束" })[t]}</div>` + field("节点名称",input(n.title,'id="nodeTitle" maxlength="100"'));
    if (t === "start") {
      const prev = nextRuns(state.scenario === "invalid" ? "0 25 * * *" : state.cron, 5);
      const prevHtml = prev.error
        ? `<div class="err">${esc(prev.error)}</div>`
        : `<ul class="preview-times">${prev.runs.map(r => `<li><span>${esc(r)}</span><span class="simflag">仿真</span></li>`).join("")}</ul>`;
      return head +
        `<div class="field"><label>触发方式</label><div class="radio-row"><button data-trigger="cron" class="${state.trigger === "cron" ? "on" : ""}">cron 定时</button><button data-trigger="manual" class="${state.trigger === "manual" ? "on" : ""}">手动</button></div></div>` +
        field("cron 表达式", input(state.cron, 'id="cronInput" spellcheck="false"'), "5 字段：分 时 日 月 周，例如 0 18 * * 5 = 每周五 18:00") +
        `<div id="cronPrev">${field(`未来 5 次运行（${Intl.DateTimeFormat().resolvedOptions().timeZone}）`, prevHtml)}</div>` +
        field("错过运行补偿", `<select><option>跳过（默认）</option><option>补跑一次</option></select>`) +
        field("重叠处理", `<select id="overlapSelect"><option value="skip">运行中跳过本次</option><option value="queue">排队</option></select>`) + `<div id="queueField" hidden>${field("排队上限", input("1", 'type="number" min="1" max="100"'))}</div>` +
        field("单次运行时长上限（分）", input("120",'type="number" min="1" max="1440"')) + field("项目并发槽",input("2",'type="number" min="1" max="8"'),"就绪节点超过槽数时显示等待执行槽；单节点超时在执行节点设置。") +
        `<div class="note warn">当前阶段仅「应用运行期间」触发；关闭应用后不会按时执行（独立 runner 未实现）。</div>`;
    }
    if (t === "exec") {
      return head +
        field("CLI", `<select><option>claude</option><option>codex</option><option>grok</option></select>`) +
        field("模型", `<select><option>继承默认路由</option><option>claude-sonnet</option><option>gpt-5-codex</option></select>`) +
        field("角色 / 提示词", `<textarea>汇总本周项目资料，输出结构化摘要与要点清单。</textarea>`) +
        field("输入", `<select id="inputSource"><option value="upstream" ${state.inputSource==='upstream'?'selected':''}>上游节点产物</option><option value="files" ${state.inputSource==='files'?'selected':''}>项目文件引用…</option></select>`, "流程开始时固定全部引用文件的内容快照；原件后续修改不影响本次运行。") +
        (state.inputSource==='files'?`<div class="input-file-tree" role="group" aria-label="可引用项目文件"><details open><summary>资料</summary><label><input type="checkbox" checked> 本周资料.md</label><label><input type="checkbox"> 项目台账.csv</label></details><label><input type="checkbox"> 项目说明.txt</label></div><p class="hint">来自本项目授权目录。这里为合成路径样例；软件读取真实目录，旧办公内存样例不能冒充磁盘文件。</p>`:'') +
        field("权限挡位", `<select><option>计划 · 只读</option><option>默认</option><option>代理 · 可编辑</option><option>自动审核</option><option>完全访问</option></select>`, "沿用所选 CLI 支持的权限挡位，未支持的挡位不可选。") +
        `<div class="row">${field("超时（分）", input("30"))}${field("重试次数", input("1"))}</div>` +
        `<label class="check-field"><input type="checkbox" ${state.node==='execD'?'checked':''}> 输出存为新 Markdown 草稿</label><p class="hint">使用独立文件名，不覆盖输入；评审未通过不会保存成果。</p><label class="check-field"><input type="checkbox" disabled> 原生 Office 转换／导出（未接入）</label>`;
    }
    if (t === "review") {
      const members = state.members.map(m=>[m.cli,m.role,m.cli,m.model]);
      const memHtml = members.map(([cli, role, cls, model], index) => `
        <div class="member"><span class="cli-logo cli-${cls}">${cli[0].toUpperCase()}</span>
          <div class="mm">
            <select><option>${cli}</option><option>claude</option><option>codex</option><option>grok</option></select>
            <input aria-label="成员模型" value="${esc(model)}"><input aria-label="角色提示词" value="${esc(role)}">
          </div><button class="btn ghost" data-remove-member="${index}" title="移除">×</button></div>`).join("");
      return head +
        field(`评审成员（${members.length}，至少 2）`, memHtml + `<button class="btn" id="addMember">+ 添加成员</button>${members.length<2?'<div class="err">至少需要两位成员，无法保存</div>':''}`) +
        field("讨论轮数", `<select id="rounds">${[1,2,3].map(r=>`<option value="${r}" ${r===state.rounds?"selected":""}>${r} 轮</option>`).join("")}</select>`) +
        field("结论规则", `<select id="rule">${["全员通过","多数通过","主席裁决","人工终裁"].map(r=>`<option ${r===state.rule?"selected":""}>${r}</option>`).join("")}</select>`) + (state.rule==="主席裁决"?field("主席成员",`<select>${members.map(m=>`<option>${m[0]}</option>`).join("")}</select>`):"") +
        field("预算上限（tokens）", input("120000"), "按返回用量累计，达到上限停止后续讨论并记为「未完成」；本轮并行调用可能超出阈值。") +
        field("费用上限", input("", 'placeholder="未设置；币种随供应商"'), "计量缺失时显示未知并停止后续讨论；不将未知记为零，也不保证单次调用绝不超额。") + `<div class="note">调用上限：${members.length} 人 ×（1 次独立评审＋${state.rounds} 轮讨论）＝${members.length*(state.rounds+1)} 次。结论规则合成不额外调用模型。缺席不计赞成。</div>`;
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
    return head + field("结束状态", `<select id="endStatus"><option value="succeeded">成功</option><option value="failed">失败</option><option value="waiting_human">待人工</option></select>`, "待人工时暂停收尾，由本机用户填写理由后确认成功或失败；流程完成不代替需求验收。");
  }

  function runHtml() {
    return `<div class="runs-page"><div class="run-filters"><label>流程 <select aria-label="按流程筛选运行"><option>全部流程</option><option>周报流水线</option><option>资料并行汇总</option></select></label><label>状态 <select aria-label="按状态筛选运行"><option>全部状态</option><option>运行中</option><option>排队中</option><option>等待人工</option><option>成功</option><option>失败</option><option>停止中</option><option>已停止</option></select></label><button class="btn">刷新</button></div><div class="run-layout"><div class="run-history" aria-label="流程运行历史"><button class="run-card on"><b>周报流水线 · v6</b><span class="st running">运行中</span><span>cron · 2/6 节点</span><span>开始：2026-12-01 18:00:03</span><span>结束：— · 耗时：2分05秒</span><span>Token 未知 · 费用 未知</span></button><button class="run-card"><b>周报流水线 · v5</b><span class="st succeeded">成功</span><span>手动 · 6/6 节点</span><span>开始：2026-11-27 18:00:00</span><span>结束：2026-11-27 18:03:10 · 耗时：3分10秒</span><span>Token 12,600 · 费用 未知</span></button></div><div class="runwrap">
      <div class="run-head">
        <h2>${esc(RUN.flow)} · ${esc(RUN.id)}</h2>
        <span class="st ${RUN.status.st}">${RUN.status.text}</span>
        <div class="kv"><span>触发：${RUN.trigger}</span><span>开始：${RUN.started}</span><span>版本：v6</span></div>
        <span class="spacer"></span><button class="btn" data-action="cancel">取消运行</button>
      </div>
      <div class="canvas-bar"><span class="reason">计划：2026-12-01 18:00:00 · 实际：18:00:03 · 偏差：3秒 · 节点 2 / 6</span><button class="btn" data-action="rerun">整体重跑</button></div><p class="reason">本次运行使用固定 v6。编辑草稿或发布新版本不会改变此运行。</p><div class="rundetail">
        <div class="card"><h4>节点进度</h4>
          ${RUN.rows.map((r, i) => `<div class="node-row">
            <span class="idx">${i + 1}</span>
            <div><b>${esc(r.n)}</b><div class="reason">${esc(r.r)}</div></div>
            <span class="reason">${esc(r.cli)}</span>
            <span class="st ${r.st}">${({ succeeded: "成功", running: "运行中", blocked: "阻塞", failed: "失败", pending: "等待", skipped: "跳过" })[r.st]}</span>
          </div>`).join("")}
          <div class="note" style="margin-top:10px">${esc(RUN.note)}</div>
        </div>
        <div class="card run-selected"><h4>三方评审 · 尝试 1</h4><span class="st running">运行中</span>
          <dl class="run-fields"><dt>CLI / 模型</dt><dd>claude / claude-sonnet；codex / gpt-5-codex；grok / grok-code</dd><dt>开始</dt><dd>2026-12-01 18:00:48</dd><dt>结束</dt><dd>—</dd><dt>耗时 / 重试</dt><dd>1分20秒 / 0 次</dd><dt>Token / 费用</dt><dd>未知 / 未知</dd></dl>
          <div class="run-upstream"><b>依赖上游</b><p>汇总周资料 <span class="st succeeded">成功</span></p></div>
          <div class="note">第 1 轮讨论中（2/3 已回复）</div><p><button class="btn primary" data-view="review">查看评审讨论</button></p><p class="reason">重试追加新的尝试，保留原记录；消费的输入版本见下方快照。</p>
          <details><summary>固定输入与消费版本</summary><pre class="logbox">资料摘要 · v3 · sha256:合成示例\n运行采用发布版本 v6；引用上游尝试 1。</pre></details><details><summary>输出 / 日志</summary><pre class="logbox">${esc(RUN.log)}</pre></details><details><summary>产物引用</summary><p class="reason">当前节点尚无产物。</p></details>
        </div>
      </div>
      <details class="card run-extra"><summary>依赖图与运行状态</summary><div class="reason">开始 → 汇总周资料 → 三方评审 → 是否通过 → 保存成果 → 结束（通过）</div></details><details class="card run-extra"><summary>历史尝试（1）</summary><p>汇总周资料 · 尝试 1 · 成功 · 资料摘要 v3</p></details><details class="card run-extra"><summary>事件时间线</summary><pre class="logbox">${esc(RUN.log)}</pre></details>
    </div></div></div>`;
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
    if(state.scenario==='absent'){const missing=msgs.find(m=>m.who==='codex'&&m.round==='第 1 轮讨论');missing.stance='';missing.text='调用超时，未返回本轮有效意见。';missing.absent=true;}
    return `<div class="review">
      <div class="review-head"><h2 style="margin:0 0 4px;font-size:15px">三方评审 · 第 1 轮讨论 · 历史发布版本 v6</h2>
        <div class="reason">规则：全员通过（默认）　成员：3　调用上限：6 次（3 人 × 独立评审及 1 轮讨论）　<span class="simflag">仿真</span></div></div>
      <div class="members-row">${members.map(([cli, role, cls, model], index) => `
        <div class="member-card"><div class="who"><span class="cli-logo cli-${cls}">${cli[0].toUpperCase()}</span>${cli}</div>
          <div class="role">角色：${role}</div></div>`).join("")}</div>
      <div class="thread">
        ${(state.scenario === "scroll" ? Array.from({length:6},()=>msgs).flat() : msgs).map(m => `<div class="msg"><span class="cli-logo cli-${m.who}">${m.who[0].toUpperCase()}</span>
          <div class="bubble"><div class="hdr"><b>${m.who}</b><span>${m.round}</span>
            ${m.stance ? `<span class="stance ${m.stance}">${({ agree: "同意", disagree: "反驳", supplement: "补充" })[m.stance]}</span>` : ""}<span class="message-vote">${m.absent?'缺席':m.round==='独立评审'&&m.who!=='codex'?'通过':'不通过'}</span></div>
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
    renderAuthControl();
    renderTabs();
    if (state.view === "artifacts") {
      const hints={empty:'尚无流程成果草稿。',loading:'正在读取草稿…',error:'草稿读取失败，请重试。'};
      body.innerHTML=`<div class="artifacts-page"><section class="artifact-section"><div class="artifact-heading"><h2>流程成果草稿</h2><button class="btn" data-action="reload">刷新</button></div><p class="hint">本项目流程生成的新 Markdown 草稿；原件不覆盖。原生 Office 转换／导出未接入。</p>${hints[state.scenario]?`<p class="${state.scenario==='error'?'err':'hint'}" role="status">${hints[state.scenario]}</p>`:`<div class="artifact-row"><span class="pill idle">草稿</span><span class="artifact-path">流程草稿／周报-本次运行.md</span><span class="hint">2026-12-01 18:03</span><button class="btn" data-action="artifact-preview">查看正文</button></div>`}</section><section class="artifact-section"><h2>办公成果</h2><p class="hint">保留既有办公成果区域及其仿真来源标记；此处仅展示新增流程草稿的设计范围。</p></section></div>`;
    } else if (state.view === "run") {
      body.innerHTML = (state.mode === "code" ? sidebarHtml() : "") + runHtml();
    } else if (state.view === "review") {
      body.innerHTML = (state.mode === "code" ? sidebarHtml() : "") + reviewHtml();
    } else {
      const flow = FLOWS[state.flow];
      body.innerHTML =
        (state.mode === "code" ? sidebarHtml() : "") +
        `<div class="list-col">
          <div class="list-head"><h2>流程</h2><button class="btn primary" data-action="new">+ 新建</button></div><button class="btn" data-action="template">从周报模板新建</button>
          <div class="list">${flowListHtml()}</div>
        </div>
        <div class="canvas-col">
          <div class="canvas-bar"><span class="title">${esc(flow.name)}</span>
            <span class="pill ${flow.trigger.startsWith("cron") ? "cron" : ""}">${esc(flow.trigger)}</span>
            <span class="spacer"></span>
            <span class="simflag">校验通过</span>
            <button class="btn" data-action="save">保存</button><button class="btn primary" data-action="publish">发布</button><button class="btn" data-action="run">立即运行</button>
          </div>
          <div class="canvas-tools" aria-label="画布工具">
          ${['start','exec','review','branch','join','end'].map((t,i)=>`<button class="btn" data-add-node="${t}">＋${['开始','执行','评审','分支','汇聚','结束'][i]}</button>`).join('')}
          <button class="btn" data-action="undo">撤销</button><button class="btn" data-action="delete">删除选中</button><button class="btn" data-action="connect">连线</button><button class="btn" data-action="fit">适应画布</button></div>
          ${canvasHtml(flow, false)}
        </div>
        <aside class="inspector ${state.drawer?"open":""}" aria-label="节点属性">${inspectorHtml()}</aside>`;
    }
    applyScenario();
    bind();
  }

  function sidebarHtml() {
    return `<nav class="sidebar" aria-label="任务页二级菜单">
      <button class="side-item" data-action="records"><span class="ico"></span>任务记录</button>
      <button class="side-item on" data-action="orchestration"><span class="ico"></span>编排</button>
      <div class="side-note">编排与任务同页；派发入口仍在「需求」页。办公项目无此菜单，改用页签。</div>
    </nav>`;
  }

  function bind() {
    const titleInput=document.getElementById('nodeTitle');if(titleInput)titleInput.oninput=()=>{const n=FLOWS[state.flow].nodes.find(n=>n.id===state.node);if(n){n.title=titleInput.value;const label=body.querySelector(`[data-node="${CSS.escape(n.id)}"] .nt`);if(label)label.textContent=n.title;}};
    const overlapSelect=document.getElementById('overlapSelect');if(overlapSelect)overlapSelect.onchange=()=>{document.getElementById('queueField').hidden=overlapSelect.value!=='queue';};
    document.querySelectorAll('[data-office-tab]').forEach(el=>el.onclick=()=>{state.view=el.dataset.officeTab;render();});
    const inputSource=document.getElementById('inputSource');if(inputSource)inputSource.onchange=()=>{state.inputSource=inputSource.value;render();document.getElementById('inputSource')?.focus();};
    document.querySelectorAll("[data-flow]").forEach(el => el.onclick = () => {
      state.flow = el.dataset.flow; state.node = "start"; render();
    });
    document.querySelectorAll("[data-node]").forEach(el => el.onclick = () => {
      state.node = el.dataset.node; state.drawer=true; render();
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
        box.innerHTML = field(`未来 5 次运行（${Intl.DateTimeFormat().resolvedOptions().timeZone}）`, prev.error
          ? `<div class="err">${esc(prev.error)}</div>`
          : `<ul class="preview-times">${prev.runs.map(r => `<li><span>${esc(r)}</span><span class="simflag">仿真</span></li>`).join("")}</ul>`);
      }
    };
    document.querySelectorAll('[data-action]').forEach(el=>el.onclick=()=>action(el.dataset.action));
    document.querySelectorAll('[data-trigger]').forEach(el=>el.onclick=()=>{state.trigger=el.dataset.trigger;render();});
    document.querySelectorAll('[data-toggle]').forEach(el=>el.onclick=()=>{FLOWS[el.dataset.toggle].enabled=!FLOWS[el.dataset.toggle].enabled;render();});
    document.querySelectorAll('[data-add-node]').forEach(el=>el.onclick=()=>{remember();const type=el.dataset.addNode;const id='node'+Date.now();FLOWS[state.flow].nodes.push({id,type,x:270,y:40,w:108,h:56,title:el.textContent.slice(1),sub:'待配置'});state.node=id;state.drawer=true;render();});
    document.querySelectorAll('[data-remove-member]').forEach(el=>el.onclick=()=>{state.members.splice(Number(el.dataset.removeMember),1);render();});
    const add=document.getElementById('addMember');if(add)add.onclick=()=>{state.members.push({id:'member'+Date.now(),cli:'codex',model:'gpt-5-codex',role:'可维护性'});render();};
    const rounds=document.getElementById('rounds');if(rounds)rounds.onchange=()=>{state.rounds=Number(rounds.value);render();};
    const rule=document.getElementById('rule');if(rule)rule.onchange=()=>{state.rule=rule.value;render();};
    const close=document.getElementById('closeInspector');if(close)close.onclick=()=>{state.drawer=false;render();document.querySelector(`[data-node="${state.node}"]`)?.focus();};
    document.querySelectorAll('[data-node]').forEach(el=>{el.onkeydown=e=>{if(e.key==='Enter'){state.node=el.dataset.node;state.drawer=true;render();document.querySelector('.inspector input,.inspector button')?.focus();}};el.onpointerdown=e=>{if(e.button!==0)return;const node=FLOWS[state.flow].nodes.find(n=>n.id===el.dataset.node);const sx=e.clientX,sy=e.clientY,ox=node.x,oy=node.y;let moved=false;el.setPointerCapture(e.pointerId);el.onpointermove=ev=>{if(Math.abs(ev.clientX-sx)+Math.abs(ev.clientY-sy)>4){if(!moved)remember();moved=true;node.x=Math.max(0,ox+(ev.clientX-sx)/(Number(el.parentElement.style.zoom)||1));node.y=Math.max(0,oy+(ev.clientY-sy)/(Number(el.parentElement.style.zoom)||1));el.style.left=node.x+'px';el.style.top=node.y+'px';}};el.onpointerup=()=>{el.onpointermove=null;if(moved)render();};};});
    const modeBtn = document.getElementById("modeBtn");
    if (modeBtn) modeBtn.onclick = () => { state.mode = state.mode === "code" ? "work" : "code"; render(); };
  }

  function remember(){state.history.push(JSON.stringify(FLOWS[state.flow]));}
  function action(name){
    if(name==='artifact-preview'){
      const dialog=document.createElement('dialog');dialog.className='flow-dialog artifact-dialog';dialog.innerHTML=`<h3>流程成果草稿</h3><p class="hint">流程草稿／周报-本次运行.md · 设计合成正文</p><pre class="artifact-preview"># 本周项目周报\n\n## 已完成\n汇总本周资料并形成草稿，等待人工审阅。\n\n## 待办\n- 核对项目进展\n- 补充下周计划\n\n此为可视设计样例，无真实文件写入。</pre><button class="btn" id="closeArtifact">关闭</button>`;document.body.append(dialog);dialog.showModal();dialog.querySelector('#closeArtifact').onclick=()=>dialog.close();dialog.onclose=()=>{dialog.remove();document.querySelector('[data-action="artifact-preview"]')?.focus();};return;
    }
    if(name==='undo'&&state.history.length){FLOWS[state.flow]=JSON.parse(state.history.pop());render();return;}
    if(name==='delete'){remember();const flow=FLOWS[state.flow];flow.nodes=flow.nodes.filter(n=>n.id!==state.node);flow.edges=flow.edges.filter(e=>!e.includes(state.node));state.node=flow.nodes[0]?.id;render();return;}
    if(name==='records'){state.record=true;render();return;}
    if(name==='orchestration'){state.record=false;render();return;}
    if(name==='authorize'){
      const dialog=document.createElement('dialog');dialog.className='flow-dialog';dialog.innerHTML=`<form method="dialog"><h3>${state.authorized?'撤销项目编排授权':'授权项目编排执行'}</h3><p>本项目默认已授权编排执行；撤销后阻止新的手动与 cron 执行，可随时重新授权。</p><p>仅限当前项目中的已发布流程；使用节点选择的 CLI 和权限挡位，不扩大项目目录或知识库访问范围。</p><p>编码目录：项目当前根目录。定时执行仅在应用运行期间；费用计入所选供应商。</p>${field('授权／撤销说明','<input id="authReason" required placeholder="例如：允许本项目每周汇总资料">')}<button class="btn" value="cancel">关闭</button><button class="btn primary" id="authAccept" value="ok">${state.authorized?'确认撤销':'确认授权'}</button></form>`;document.body.append(dialog);dialog.showModal();const accept=dialog.querySelector('#authAccept'),reason=dialog.querySelector('#authReason');accept.disabled=true;reason.oninput=()=>{accept.disabled=!reason.value.trim();};accept.onclick=()=>{if(!reason.value.trim())return;state.authorized=!state.authorized;state.scenario=state.authorized?'normal':'readonly';state.notice=state.authorized?'本项目编排授权已恢复（仿真）':'授权已撤销（仿真），禁止新增调用；已有运行需要取消时请进入运行详情';};dialog.onclose=()=>{dialog.remove();render();document.querySelector('[data-action="authorize"]')?.focus();};return;
    }
    if(name==='reload'){state.scenario='normal';render();return;}
    if(name==='focus'){state.node='start';state.drawer=true;render();document.getElementById('cronInput')?.focus();return;}
    if(name==='save'||name==='publish'){if(state.scenario==='invalid'||state.members.length<2){state.notice='校验失败：请修复配置后保存';render();return;}}
    if(name==='run'){state.view='run';syncViewButtons();render();return;}
    if(name==='cancel'){state.scenario='stopping';render();return;}
    if(name==='fit'){document.querySelector('.canvas-scroll')?.scrollTo({left:0,top:0});return;}
    if(name==='new'||name==='template'||name==='connect'){
      const dialog=document.createElement('dialog');dialog.className='flow-dialog';
      const nodes=FLOWS[state.flow].nodes;const options=nodes.map(n=>`<option value="${n.id}">${esc(n.title)}</option>`).join('');
      dialog.innerHTML=`<form method="dialog"><h3>${name==='connect'?'连接节点':name==='template'?'从模板新建':'新建流程'}</h3>${name==='connect'?field('起点',`<select id="edgeFrom">${options}</select>`)+field('终点',`<select id="edgeTo">${options}</select>`):field('流程名称','<input id="flowName" required value="新流程">')+`<p>${name==='template'?'资料汇总 → 生成周报 → 双人评审 → 通过后存草稿':'创建开始 → 结束，可继续添加节点'}</p>`}<div class="err" id="dialogError"></div><button class="btn" value="cancel">取消</button><button class="btn primary" id="dialogAccept" value="ok">确定</button></form>`;
      document.body.append(dialog);dialog.showModal();dialog.querySelector('#dialogAccept').onclick=e=>{
        if(name==='connect'){const from=dialog.querySelector('#edgeFrom').value,to=dialog.querySelector('#edgeTo').value;if(from===to){e.preventDefault();dialog.querySelector('#dialogError').textContent='不能连接到自身';return;}remember();FLOWS[state.flow].edges.push([from,to]);}
        else{const id='flow'+Date.now();FLOWS[id]=JSON.parse(JSON.stringify(FLOWS[name==='template'?'weekly':'parallel']));FLOWS[id].name=dialog.querySelector('#flowName').value||'新流程';FLOWS[id].enabled=false;if(name==='new'){FLOWS[id].nodes=[{id:'start',type:'start',x:50,y:210,w:100,h:56,title:'开始',sub:'手动'},{id:'end',type:'end',x:500,y:210,w:100,h:56,title:'结束'}];FLOWS[id].edges=[['start','end']];}state.flow=id;state.node='start';state.scenario='normal';}
      };dialog.onclose=()=>{dialog.remove();render();document.querySelector(`[data-action="${name}"]`)?.focus();};return;
    }
    state.notice=({save:'草稿已保存（仿真），发布版本不变',publish:'已发布新版本（仿真），已有运行继续采用原版本',rerun:'创建新运行（仿真），历史记录保留',retry:'创建新节点尝试（仿真），保留旧日志',resume:'从当前节点继续（仿真），引用已完成上游版本'})[name]||'操作已记录（仿真）';render();
  }
  function applyScenario(){
    if(state.record){body.innerHTML=sidebarHtml()+'<div class="runwrap"><h2>任务记录</h2><p>沿用既有批次、筛选和运行详情；切回编排保留草稿。</p><label>批次筛选 <input value="最近批次" aria-label="批次筛选"></label></div>';return;}
    const col=body.querySelector('.canvas-col'),list=body.querySelector('.list');
    const messages={empty:['还没有流程','创建空白流程，或从周报模板开始。'],loading:['正在加载流程','请稍候…'],error:['流程加载失败','连接失败，请重试。'],readonly:['当前项目未授权执行','流程可查看。配置 CLI 和模型并授权后才能启用调度或运行。']};
    if(messages[state.scenario]&&list){const [title,hint]=messages[state.scenario];list.innerHTML=`<div class="empty"><strong>${title}</strong><p>${hint}</p>${state.scenario==='error'?'<button class="btn" data-action="reload">重试</button>':''}</div>`;if(col&&state.scenario!=='readonly'){col.innerHTML='<div class="empty">'+hint+'</div>';body.querySelector('.inspector')?.remove();}}
    if(state.scenario==='readonly')body.querySelectorAll('[data-action="run"],[data-action="publish"],[data-add-node="exec"],[data-toggle]').forEach(el=>{el.disabled=true;el.title='CLI 未安装／模型未配置／项目未授权执行';});
    if(state.scenario==='invalid'&&col)col.insertAdjacentHTML('afterbegin','<div class="banner"><strong>校验失败</strong> 开始节点 cron 小时超出范围；请修复后保存。<button class="btn" data-action="focus">定位开始节点</button></div>');
    if(state.scenario==='scroll'&&list)list.innerHTML+=Array.from({length:18},(_,i)=>`<div class="flow-card"><h3>合成流程 ${i+1}</h3><p>手动 · 尚未运行</p></div>`).join('');
    if(state.view==='run'){
      const target=body.querySelector('.runwrap');
      const kinds={failed:'执行失败：上游失败，汇聚阻塞。重跑前请检查节点日志。',stopping:'停止中：已禁止未启动节点，正在等待进程确认退出。',cancelled:'已停止：本次运行已取消，不放行下游。',blocked:'汇聚阻塞：等待「做图表」成功；「写正文」已完成。',permission:'权限不足：文件超出项目授权目录。请调整输入路径。',quota:'额度或模型不可用：请在设置中检查模型配置。',timeout:'超时：已达到节点时长上限，后续节点阻塞。',config:'配置缺失：请选择已安装 CLI 与模型。'};
      if(kinds[state.scenario])target?.insertAdjacentHTML('afterbegin',`<div class="banner">${kinds[state.scenario]}</div>`);
      if(kinds[state.scenario]&&!['stopping','cancelled'].includes(state.scenario))target?.querySelector('.run-selected')?.insertAdjacentHTML('afterbegin','<div class="note warn">'+kinds[state.scenario]+'</div><p><button class="btn" data-action="retry">重跑当前节点</button> <button class="btn" data-action="resume">从该节点继续</button></p>');
      if(state.scenario==='end-human'){
        target.querySelector('.run-head .st').textContent='等待人工';target.querySelector('.run-head .st').className='st waiting_human';
        const history=body.querySelector('.run-card.on');history.querySelector('.st').textContent='等待人工';history.querySelector('.st').className='st waiting_human';history.children[2].textContent='cron · 5/6 节点';
        target.querySelector('.canvas-bar .reason').textContent='计划：2026-12-01 18:00:00 · 实际：18:00:03 · 偏差：3秒 · 节点 5 / 6';
        target.querySelectorAll('.node-row').forEach((row,index)=>{const tag=row.querySelector('.st');tag.textContent=index===5?'等待人工':'成功';tag.className='st '+(index===5?'waiting_human':'succeeded');row.querySelector('div .reason').textContent=index===5?'等待本机用户确认':'前置步骤已完成';});
        target.querySelector('.rundetail .note').textContent='全部前置步骤已完成，结束节点等待人工确认。';
        target.querySelector('.run-selected').innerHTML='<h4>结束（待人工） · 尝试 1</h4><div class="note warn">全部前置步骤已完成，等待本机用户确认结束结果。</div><div class="field"><label for="endReason">确认理由</label><textarea id="endReason" required></textarea></div><button class="btn primary" data-end-decision="succeeded">确认成功</button> <button class="btn" data-end-decision="failed">确认失败</button><p class="reason">记录决定人、时间和理由；确认后不能覆盖首次决定。流程成功不代替需求验收。</p>';
        target.querySelectorAll('[data-end-decision]').forEach(el=>el.onclick=()=>{const input=target.querySelector('#endReason');if(!input.value.trim()){input.setCustomValidity('请填写确认理由');input.reportValidity();return;}const label=el.dataset.endDecision==='succeeded'?'成功':'失败';target.querySelector('.run-head .st').textContent=label;history.querySelector('.st').textContent=label;[...target.querySelectorAll('.node-row')].at(-1).querySelector('.st').textContent=label;target.querySelector('.run-selected').innerHTML='<h4>人工确认：'+label+'</h4><p>本机用户 · '+new Date().toLocaleString()+'</p><p>'+esc(input.value.trim())+'</p><p class="reason">首次决定已留痕（仿真）。</p>';});
      }
    }
    if(state.view==='review'){
      const target=body.querySelector('.review');
      if(state.scenario==='human')target?.insertAdjacentHTML('afterbegin','<div class="card"><h3>等待人工终裁</h3><p>模型意见与人工决定分别留痕。</p><label>决策理由<textarea id="humanReason" aria-label="决策理由"></textarea></label><button class="btn primary" data-decision="pass">通过</button> <button class="btn" data-decision="fail">不通过</button></div>');
      if(state.scenario==='budget'||state.scenario==='absent')target?.insertAdjacentHTML('afterbegin',`<div class="banner">${state.scenario==='budget'?'结论：未完成。第 1 轮达到预算或计量不可核实，已停止后续讨论。':'成员 codex 缺席：调用超时；缺席不算赞成，无法全员通过。'}</div>`);
      if(['human','budget','absent'].includes(state.scenario))target?.querySelector('.verdict')?.remove();
      if(['budget','absent'].includes(state.scenario)){
        const budget=state.scenario==='budget';
        target?.insertAdjacentHTML('beforeend',`<details class="card review-result"><summary>结构化结果 · ${budget?'未完成':'不通过'}</summary><div class="result-body"><p>综合理由：${budget?'第 1 轮达到预算或计量不可核实，已停止后续讨论。':'成员 codex 调用超时，无法满足全员通过规则。'}</p><p>遗留问题：路径授权复检缺失；空值分支缺测试</p><p>反对意见：无</p><div class="votes"><span class="vote">claude · 不通过</span><span class="vote">codex · ${budget?'不通过':'缺席'}</span><span class="vote">grok · 不通过</span></div><p class="reason">${budget?'本次未形成完整结论，不放行下游。':'该结论可驱动「不通过」分支。'} 已有意见及投票保留供追溯。</p></div></details>`);
      }
      target?.querySelectorAll('[data-decision]').forEach(el=>el.onclick=()=>{const reason=target.querySelector('#humanReason').value.trim();if(!reason){target.querySelector('#humanReason').setCustomValidity('请填写决策理由');target.querySelector('#humanReason').reportValidity();return;}el.closest('.card').innerHTML=`<h3>人工决定：${el.dataset.decision==='pass'?'通过':'不通过'}</h3><p>本机用户 · ${new Date().toLocaleString()} · ${esc(reason)}（仿真）</p>`;});
    }
    const canvas=body.querySelector('.canvas'),scroll=body.querySelector('.canvas-scroll');
    if(canvas&&scroll&&innerWidth>760)canvas.style.zoom=Math.min(1,Math.max(.3,(scroll.clientWidth-26)/720));
    for(const selector of ['.list-col','.inspector']){const pane=body.querySelector(selector);if(!pane||innerWidth<=1100)continue;const grip=document.createElement('div');grip.className='resize-grip';grip.setAttribute('role','separator');grip.setAttribute('aria-label',selector==='.list-col'?'调整流程列表宽度':'调整属性面板宽度');grip.tabIndex=0;pane.append(grip);const sign=selector==='.list-col'?1:-1;grip.onpointerdown=e=>{const x=e.clientX,w=pane.offsetWidth;grip.setPointerCapture(e.pointerId);grip.onpointermove=ev=>{pane.style.width=Math.max(180,Math.min(480,w+(ev.clientX-x)*sign))+'px';};grip.onpointerup=()=>{grip.onpointermove=null;};};grip.onkeydown=e=>{if(e.key==='ArrowLeft'||e.key==='ArrowRight'){e.preventDefault();pane.style.width=Math.max(180,Math.min(480,pane.offsetWidth+(e.key==='ArrowRight'?10:-10)*sign))+'px';}};}
    if(state.notice)body.insertAdjacentHTML('afterbegin',`<div class="demo-toast" role="status">${esc(state.notice)}</div>`);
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

  const scenario=document.createElement('select');scenario.id='scenario';scenario.setAttribute('aria-label','设计状态');scenario.innerHTML=['normal','empty','loading','error','readonly','invalid','scroll','failed','blocked','stopping','cancelled','permission','quota','timeout','config','human','absent','budget'].map(v=>`<option value="${v}" ${v===state.scenario?'selected':''}>${({normal:'正常',empty:'空态',loading:'加载',error:'加载失败',readonly:'无授权',invalid:'校验错误',scroll:'长内容',failed:'执行失败',blocked:'汇聚阻塞',stopping:'停止中',cancelled:'已停止',permission:'权限不足',quota:'额度不足',timeout:'超时',config:'配置缺失',human:'人工终裁',absent:'成员缺席',budget:'预算耗尽'})[v]}</option>`).join('');
  document.querySelector('.topbar').append(scenario);scenario.onchange=()=>{state.scenario=scenario.value;state.notice='';render();};
  document.addEventListener('keydown',e=>{if(e.key==='Escape'&&state.drawer){state.drawer=false;render();document.querySelector(`[data-node="${state.node}"]`)?.focus();}});
  syncViewButtons();
  render();
})();
