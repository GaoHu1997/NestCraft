/* UI-CR203-v1 主菜单图标重设计候选 · 设计稿脚本
   仅用于设计评审演示：不接入正式软件，不读取真实项目、会话或设置；用户名与计数均为合成夹具。 */
(function () {
  "use strict";

  const ICONS = [
    { key: "usage", label: "用量统计", aux: false },
    { key: "schedule", label: "日程", aux: false },
    { key: "workspace", label: "工作区", aux: false },
    { key: "projects", label: "项目管理", aux: false },
    { key: "knowledge", label: "知识库", aux: false },
    { key: "servers", label: "服务器管理", aux: false },
    { key: "database", label: "数据库管理", aux: false },
    { key: "collapse", label: "收起主菜单", aux: true },
    { key: "expand", label: "展开主菜单", aux: true },
    { key: "settings", label: "设置", aux: true }
  ];

  const NAV_ITEMS = [
    { id: "usage", icon: "usage", label: "用量统计" },
    { id: "schedule", icon: "schedule", label: "日程" },
    { id: "workspace", icon: "workspace", label: "工作区" },
    { id: "projects", icon: "projects", label: "项目管理", count: 6, title: "项目管理（6 个项目）" },
    { id: "knowledge", icon: "knowledge", label: "知识库", count: 4, title: "知识库（4 个知识库）" },
    { id: "servers", icon: "servers", label: "服务器管理", count: 3, title: "服务器管理（3 台服务器）" },
    { id: "database", icon: "database", label: "数据库管理" }
  ];

  const SETS = [
    {
      id: "a",
      letter: "A",
      name: "清线",
      en: "Clearline",
      tagline: "克制的单线稿 · 现行图标的精修延续",
      desc: "沿用平台 24 栅格线稿语言，把描边统一到 1.7px，重画全部七个入口：拐角更圆润、轮廓更饱满；尽量减少零碎点阵，改用一两处实心小部件（事件药丸、搭扣、指示灯）提高 18px 下的辨识度。",
      chips: ["1.7px 描边", "无填充", "圆头圆角", "改动最小 · 最稳妥"],
      tips: [
        "统一外轮廓落在 18×18 视觉盒内，圆角半径 2.5–3.2，线端全部圆头。",
        "用量统计＝半圆仪表弧＋斜指针＋实心轴点；日程＝日历内嵌实心事件药丸与「今天」圆点，替代原先 6 个容易糊成灰点的小点。",
        "工作区保留公文包，改为独立搭扣轮廓，肩线在搭扣处断开；知识库由合上的书改为摊开的书页；服务器加实心指示灯与右侧槽位短线。",
        "数据库仍为三段圆柱，放大椭圆半径，顶部更稳、筒身更饱满。"
      ],
      fit: "适合希望「只把图标换得更精致、不动整体气质」的稳妥方案；与现行浅／深主题、活动态主色完全兼容。"
    },
    {
      id: "b",
      letter: "B",
      name: "柔填",
      en: "Softfill",
      tagline: "线稿＋同色淡彩 · 有层次但不喧哗",
      desc: "在清线的骨架上为主体加一层同色淡彩（约 11%–30% currentColor），关键部件用实心强调：搭扣、书签、事件药丸、指示灯、仪表指针。选中时整枚图标随主色一起点亮，颜色仍只取单一 currentColor，不需要额外色板。",
      chips: ["1.6px 描边", "同色淡彩 11–30%", "实心强调件", "层次最丰富"],
      tips: [
        "淡彩直接取 currentColor 透明度：默认随主题、悬停加深、活动态自动变主色，深浅主题无需另配颜色。",
        "用两档明度制造前后关系：日程头部条带、文件夹前袋、服务器上层机架各深一档（约 20%–22%）。",
        "知识库改为「带书签的笔记本」：竖向书脊线＋实心丝带书签，比打开的书更紧凑、更耐小尺寸。",
        "数据库顶面 30% 淡彩、筒身 13%，保留中段弧线分层。"
      ],
      fit: "适合想要更现代、更有质感的界面，同时保持克制；在活动项与悬停态收益最明显。"
    },
    {
      id: "c",
      letter: "C",
      name: "墨块",
      en: "Solid",
      tagline: "实心剪影＋负形镂空 · 小尺寸最清晰",
      desc: "完全放弃描边，用实心块面与镂空细节（圆点、槽位、事件孔、搭扣）塑造图形。20px 的极窄图标栏里笔画最粗、辨识距离最远；活动态整枚转为主色实心，形成强定位。",
      chips: ["实心填充", "evenodd 镂空", "负形细节", "最醒目 · 适合极窄栏"],
      tips: [
        "所有镂空用 fill-rule=evenodd 做真镂空，不是白色遮罩：活动态变主色或叠在任何底色上都不会露底。",
        "日历拆成「顶部横条＋两枚活页钉＋带镂空事件条的主体」；每条服务器机架带「指示灯＋槽位」两个镂空。",
        "数据库由「顶面椭圆＋两条弧形带」三段叠成，弧带等厚 3px、间隙 1px，小尺寸也不会糊成实心桶。",
        "收起／展开＝实心面板＋竖向开缝＋负形三角箭头；配色仍走 currentColor，活动态自动取主色。"
      ],
      fit: "适合以极窄 64px 图标栏为主、或希望导航更醒目有分量的方向；比柔填更硬朗、更系统级。"
    },
    {
      id: "d",
      letter: "D",
      name: "墨砖",
      en: "Tile",
      tagline: "圆角方砖＋图形 · 最有家族感",
      desc: "每枚图标都坐在一块 24 栅格内 21.6px 的圆角方砖（圆角 6.6）上：砖面默认中性灰蓝、图形取砖面对比色；活动项整块砖变为主色、图形反白。导航栏因此拥有统一的视觉节奏，也天然适配 64px 极窄栏的 40px 按钮。",
      chips: ["方砖底 r6.6", "中性默认 · 主色活动", "反白图形", "最强家族统一感"],
      tips: [
        "默认：砖面 #E9EDF3、图形 #5C6877（深色 #2B3038 / #C2C8D0）；悬停砖面加深；活动：砖面主色 #2B6CF6、图形纯白。",
        "砖面与图形是两枚 CSS 变量（--tile-bg / --tile-ink），仍随主题令牌切换，不引入业务色。",
        "图形比清线更简：线宽 1.9、笔画最少；日历只留事件条，知识库回到经典打开的书，服务器只留指示灯与短线。",
        "底栏设置齿轮同样坐在小砖上；极窄栏中砖块自动居中于 40×40 按钮。"
      ],
      fit: "适合想建立强产品家族识别、或未来还要扩充更多主菜单入口的方向；方砖能容纳更多图标而不显散。"
    },
    {
      id: "e",
      letter: "E",
      name: "巢织",
      en: "Nestwoven",
      tagline: "品牌手作线 · 圆润、有温度",
      desc: "以「栖造＝筑巢」为出发点：线宽加到 1.8px，圆角更大（3.4–4），并加入手工编织般的柔曲线——手提包的弧形翻盖、文件夹的软折线、书本如展开的羽翼、服务器的波浪散热纹、数据库的三层巢环（完整椭圆叠成线圈）。是最有品牌个性的方向。",
      chips: ["1.8px 描边", "大圆角 3.4–4", "柔曲线 · 巢环", "最有品牌温度"],
      tips: [
        "用量统计的指针改为一片微弯的「草叶」，轴心是一枚实心圆点；日程的活页钉改为两个小圆环。",
        "工作区＝圆角手提包：弧形翻盖缝线＋实心扣点；项目管理＝带软折线的文件夹口袋。",
        "知识库＝两页舒展的书翼＋实心书签；服务器右侧的散热槽画成波浪短线，暗示编织纹理。",
        "数据库＝三枚完整椭圆（半径 8.2×2.6）等距 6.2 叠成「巢环」，两侧竖线收口，辨识依旧清晰。"
      ],
      fit: "适合希望导航带一点手作温度与品牌叙事、拉近与用户距离的方向；视觉重量略高于清线、低于柔填与墨块。"
    }
  ];

  const iconSvg = (setId, key, size, cls) =>
    `<svg class="ic${cls ? " " + cls : ""}" width="${size}" height="${size}" aria-hidden="true" focusable="false"><use href="#${setId}-${key}"></use></svg>`;

  /* ---------- 总览对照矩阵 ---------- */
  function renderMatrix() {
    const table = document.getElementById("matrix-table");
    const cols = [{ id: "base", name: "现行", sub: "CR-196 / 197" }].concat(
      SETS.map((s) => ({ id: s.id, name: `方案 ${s.letter}`, sub: s.name }))
    );
    const head = `<thead><tr><th scope="col">图标 / 入口</th>${cols
      .map((c) => `<th scope="col" class="col-${c.id}">${c.name}<small>${c.sub}</small></th>`)
      .join("")}</tr></thead>`;
    let auxOpened = false;
    const rows = ICONS.map((ic) => {
      let rowCls = "";
      if (ic.aux && !auxOpened) { rowCls = ' class="aux-start"'; auxOpened = true; }
      const cells = cols
        .map((c) => {
          const title = `${c.id === "base" ? "现行" : "方案 " + c.id.toUpperCase()} · ${ic.label}`;
          return `<td class="cell cell--${c.id}" title="${title}">${iconSvg(c.id, ic.key, c.id === "base" ? 24 : 26)}</td>`;
        })
        .join("");
      return `<tr${rowCls}><th scope="row">${ic.label}${ic.aux ? "<i>辅助</i>" : ""}<small>${ic.aux ? "主菜单头部 / 底栏" : "主菜单入口"}</small></th>${cells}</tr>`;
    }).join("");
    table.innerHTML = `${head}<tbody>${rows}</tbody>`;
  }

  /* ---------- 方案速览卡片 ---------- */
  function renderQuick() {
    const box = document.getElementById("quick");
    box.innerHTML = SETS.map(
      (s) => `<a href="#set-${s.id}">
        <span class="q-top"><span class="q-letter">${s.letter}</span><b>${s.name}</b><em>${s.en}</em></span>
        <p>${s.tagline}</p>
        <span class="q-icons" aria-hidden="true">${["usage", "workspace", "knowledge", "database"].map((k) => iconSvg(s.id, k, 20)).join("")}</span>
      </a>`
    ).join("");
  }

  /* ---------- 主菜单实景预览 ---------- */
  function navMock(setId, opts) {
    const narrow = opts.mode === "narrow";
    const themeCls = opts.theme === "dark" ? "scope-dark" : "scope-light";
    const ico = (key, size) => iconSvg(setId, key, size);
    const items = NAV_ITEMS.map((it) => {
      const on = it.id === opts.active;
      const cls = `nav-item${on ? " is-active" : ""}`;
      const current = on ? ' aria-current="page"' : "";
      if (narrow) {
        return `<button type="button" class="${cls}" data-item="${it.id}"${current} title="${it.title || it.label}" aria-label="${it.title || it.label}"><span class="nav-ico">${ico(it.icon, 20)}</span></button>`;
      }
      return `<button type="button" class="${cls}" data-item="${it.id}"${current}><span class="nav-ico">${ico(it.icon, 18)}</span><span class="nav-label">${it.label}</span>${it.count ? `<span class="nav-count">${it.count}</span>` : ""}</button>`;
    });
    const groups = `<div class="mnav-group" role="group" aria-label="统计与日程">${items[0]}${items[1]}</div><div class="mnav-group" role="group" aria-label="工作区与管理">${items.slice(2).join("")}</div>`;
    const foot = narrow
      ? `<div class="mnav-foot"><span class="mnav-avatar" aria-hidden="true">林</span></div>`
      : `<div class="mnav-foot"><span class="mnav-avatar" aria-hidden="true">林</span><span class="mnav-user"><b>林知夏</b><small>管理员</small></span><span class="mnav-gear" title="设置" aria-label="设置" role="img">${ico("settings", 15)}</span></div>`;
    const foldKey = narrow ? "expand" : "collapse";
    const foldLabel = narrow ? "展开主菜单" : "收起主菜单";
    return `<div class="nav-demo ${themeCls}"><aside class="mnav" data-mode="${opts.mode}" aria-label="主菜单实景预览（${narrow ? "极窄" : "普通"}）">
      <div class="mnav-head">${narrow ? "" : '<span class="mnav-title">工作空间</span>'}<button type="button" class="mnav-fold" title="${foldLabel}" aria-label="${foldLabel}">${ico(foldKey, 18)}</button></div>
      <nav class="mnav-list" aria-label="主菜单">${groups}</nav>${foot}
    </aside></div>`;
  }

  /* ---------- 方案板 ---------- */
  function boardHtml(s) {
    const cards = ICONS.map((ic) =>
      `<figure class="icon-card" data-icon="${ic.key}">${ic.aux ? '<i class="aux-tag">辅助</i>' : ""}<div class="stage"><span class="gridbox" aria-hidden="true"></span>${iconSvg(s.id, ic.key, 72, "big")}</div><figcaption><b>${ic.label}</b><span>${s.id}-${ic.key}</span></figcaption></figure>`
    ).join("");
    return `<section class="card board" id="set-${s.id}" data-set="${s.id}" aria-labelledby="title-${s.id}">
      <header class="board-head">
        <span class="board-letter" aria-hidden="true">${s.letter}</span>
        <div class="board-title"><h2 id="title-${s.id}">方案 ${s.letter} · ${s.name}<small>${s.en}</small></h2><p>${s.tagline}</p></div>
        <ul class="chips">${s.chips.map((c) => `<li>${c}</li>`).join("")}</ul>
      </header>
      <p class="board-desc">${s.desc}</p>
      <div class="icon-row" role="list" aria-label="方案 ${s.letter} 图标（${s.name}）">${cards}</div>
      <div class="board-lower">
        <div class="previews">
          <div class="nav-wrap">${navMock(s.id, { mode: "normal", theme: "light", active: "workspace" })}<span class="nav-cap"><b>普通 224px</b> · 浅色 · 18px · 活动项「工作区」</span></div>
          <div class="nav-wrap">${navMock(s.id, { mode: "narrow", theme: "light", active: "workspace" })}<span class="nav-cap"><b>极窄 64px</b> · 浅色 · 20px 图标</span></div>
          <div class="nav-wrap">${navMock(s.id, { mode: "normal", theme: "dark", active: "schedule" })}<span class="nav-cap"><b>普通 224px</b> · 深色 · 活动项「日程」</span></div>
        </div>
        <div class="board-notes">
          <h3>设计要点</h3>
          <ul>${s.tips.map((t) => `<li>${t}</li>`).join("")}</ul>
          <p class="fit"><b>适配建议</b>${s.fit}</p>
        </div>
      </div>
    </section>`;
  }

  function renderBoards() {
    document.getElementById("boards").innerHTML = SETS.map(boardHtml).join("");
  }

  /* ---------- 墨砖状态示例（默认／悬停／活动） ---------- */
  function renderStateDemo() {
    const box = document.getElementById("stateDemo");
    if (!box) return;
    const ico = iconSvg("d", "servers", 18);
    box.innerHTML = [
      ['state-chip', '默认 · 中性砖面'],
      ['state-chip is-hover', '悬停 · 砖面加深'],
      ['state-chip is-active', '活动 · 主色砖面＋反白']
    ].map(([cls, label]) => `<span class="${cls}">${ico}${label}</span>`).join("");
  }

  /* ---------- 交互：主题、网格、预览活动项 ---------- */
  function initControls() {
    const params = new URLSearchParams(location.search);
    const themeBtns = [...document.querySelectorAll("[data-set-theme]")];
    const applyTheme = (theme) => {
      document.body.dataset.theme = theme === "dark" ? "dark" : "light";
      themeBtns.forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.setTheme === document.body.dataset.theme)));
    };
    themeBtns.forEach((b) => b.addEventListener("click", () => applyTheme(b.dataset.setTheme)));
    applyTheme(params.get("theme") === "dark" ? "dark" : "light");

    const gridBtn = document.getElementById("gridBtn");
    gridBtn.addEventListener("click", () => {
      const on = gridBtn.getAttribute("aria-pressed") !== "true";
      gridBtn.setAttribute("aria-pressed", String(on));
      document.querySelectorAll(".icon-row").forEach((row) => row.classList.toggle("show-grid", on));
    });

    document.addEventListener("click", (e) => {
      const btn = e.target.closest(".mnav .nav-item");
      if (!btn) return;
      const nav = btn.closest(".mnav");
      nav.querySelectorAll(".nav-item").forEach((b) => {
        const on = b === btn;
        b.classList.toggle("is-active", on);
        if (on) b.setAttribute("aria-current", "page");
        else b.removeAttribute("aria-current");
      });
    });
  }

  renderMatrix();
  renderQuick();
  renderBoards();
  renderStateDemo();
  initControls();
})();
