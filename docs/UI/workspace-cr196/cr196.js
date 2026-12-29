/* UI-CR196-v1 可操作设计稿脚本（仅设计演示：不接入正式软件，不读取真实项目、会话、数据库或设置）。
   场景由 URL 参数 scene 与 theme 选择；全部项目、会话、归档记录、消息均为合成业务情景夹具。 */
(function () {
  "use strict";

  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const L = (...lines) => lines.join("\n");

  /* ---------------- 图标（线稿，24 栅格，与项目 UI-ICON-001 图标语言一致） ---------------- */
  const ICONS = {
    home: '<path d="M3.5 10.5 12 3.5l8.5 7"/><path d="M5.5 9.5V20h13V9.5"/><path d="M10 20v-5h4v5"/>',
    layout: '<rect x="3" y="3.5" width="18" height="17" rx="2.5"/><path d="M3 9h18M9 9v11.5"/>',
    briefcase: '<rect x="3" y="7.4" width="18" height="12.4" rx="2"/><path d="M9 7.4V6.2A2.2 2.2 0 0 1 11.2 4h1.6A2.2 2.2 0 0 1 15 6.2v1.2"/><path d="M3 12.6h18"/><path d="M10.4 12.6v2h3.2v-2"/>',
    workspace: '<path d="M19.88 12C21.1 13.3 22.46 18.86 20.6 20.6 18.86 22.46 13.3 21.1 12 19.88 10.7 21.1 5.14 22.46 3.4 20.6 1.54 18.86 2.9 13.3 4.12 12 2.9 10.7 1.54 5.14 3.4 3.4 5.14 1.54 10.7 2.9 12 4.12 13.3 2.9 18.86 1.54 20.6 3.4 22.46 5.14 21.1 10.7 19.88 12Z"/><path d="M12.35 4.25C10.63 5.02 8.33 6.26 7.75 8.05"/><path d="M19.75 12.35C18.98 10.63 17.74 8.33 15.95 7.75"/><path d="M11.65 19.75C13.37 18.98 15.67 17.74 16.25 15.95"/><path d="M4.25 11.65C5.02 13.37 6.26 15.67 8.05 16.25"/><path d="M12 9.75V14.25M9.75 12H14.25"/>',
    folder: '<path d="M3.5 6.5a2 2 0 0 1 2-2h4l2 2h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2v-10Z"/>',
    book: '<path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v15H6.5A2.5 2.5 0 0 0 4 20.5V5.5Z"/><path d="M4 20.5A2.5 2.5 0 0 0 6.5 23H20v-5"/>',
    server: '<rect x="3" y="4" width="18" height="6.8" rx="2"/><rect x="3" y="13.2" width="18" height="6.8" rx="2"/><path d="M7 7.4h.01M7 16.6h.01"/>',
    database: '<ellipse cx="12" cy="5.5" rx="7.5" ry="3"/><path d="M4.5 5.5v6c0 1.7 3.4 3 7.5 3s7.5-1.3 7.5-3v-6"/><path d="M4.5 11.5v6c0 1.7 3.4 3 7.5 3s7.5-1.3 7.5-3v-6"/>',
    panelClose: '<rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="M9 4v16"/><path d="m16.6 9.2-2.8 2.8 2.8 2.8"/>',
    panelOpen: '<rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="M9 4v16"/><path d="m13.6 9.2 2.8 2.8-2.8 2.8"/>',
    panelRight: '<rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="M15 4v16"/>',
    search: '<circle cx="11" cy="11" r="7"/><path d="m20.5 20.5-4-4"/>',
    x: '<path d="M18 6 6 18M6 6l12 12"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    more: '<circle cx="5" cy="12" r="1.4" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.4" fill="currentColor" stroke="none"/><circle cx="19" cy="12" r="1.4" fill="currentColor" stroke="none"/>',
    chevronRight: '<path d="m9 5.5 6.5 6.5L9 18.5"/>',
    chevronDown: '<path d="m5.5 9 6.5 6.5L18.5 9"/>',
    chevronUp: '<path d="m5.5 15 6.5-6.5L18.5 15"/>',
    folderPlus: '<path d="M3.5 6.5a2 2 0 0 1 2-2h4l2 2h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2v-10Z"/><path d="M12 10.4v5.6M9.2 13.2h5.6"/>',
    trash: '<path d="M3.5 6.5h17"/><path d="M8.5 6.5v-2h7v2"/><path d="M19 6.5l-1 13H6l-1-13"/><path d="M10 10.5v5.5M14 10.5v5.5"/>',
    archive: '<rect x="3.5" y="4.5" width="17" height="4.5" rx="1.2"/><path d="M5 9v9.2A1.8 1.8 0 0 0 6.8 20h10.4a1.8 1.8 0 0 0 1.8-1.8V9"/><path d="M10 13h4"/>',
    undo: '<path d="M9.5 14 4.5 9l5-5"/><path d="M4.5 9h10a6 6 0 0 1 0 12h-3"/>',
    arrowUp: '<path d="M12 19V5M6 11l6-6 6 6"/>',
    clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
    calendar: '<rect x="3.5" y="5" width="17" height="15.5" rx="2"/><path d="M8 3v4M16 3v4M3.5 10h17M8 14h.01M12 14h.01M16 14h.01M8 17.5h.01M12 17.5h.01"/>',
    lock: '<rect x="4.5" y="10.5" width="15" height="10" rx="2.2"/><path d="M8 10.5V7.5a4 4 0 0 1 8 0v3"/>',
    wrench: '<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/>',
    monitor: '<rect x="3" y="4.5" width="18" height="12" rx="2"/><path d="M9 20.5h6M12 16.5v4"/>',
    history: '<path d="M3 12a9 9 0 1 0 2.7-6.4"/><path d="M3 4v5h5"/><path d="M12 7.5V12l3 2"/>',
    bell: '<path d="M18 9a6 6 0 0 0-12 0c0 7-2.5 7-2.5 8.5h17C20.5 16 18 16 18 9Z"/><path d="M10 20a2.2 2.2 0 0 0 4 0"/>',
    moon: '<path d="M20.5 14.2A8.5 8.5 0 0 1 9.8 3.5a8.5 8.5 0 1 0 10.7 10.7Z"/>',
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2M12 19.5v2M4.6 4.6l1.4 1.4M18 18l1.4 1.4M2.5 12h2M19.5 12h2M4.6 19.4 6 18M18 6l1.4-1.4"/>',
    minus: '<path d="M5 12h14"/>',
    square: '<rect x="4.5" y="4.5" width="15" height="15" rx="1.5"/>',
    users: '<circle cx="9" cy="8" r="3.2"/><path d="M2.8 20a6.2 6.2 0 0 1 12.4 0"/><path d="M16 5.2a3 3 0 0 1 0 5.6"/><path d="M17.5 14.4A5.5 5.5 0 0 1 21.5 20"/>',
    checkCircle: '<circle cx="12" cy="12" r="9"/><path d="m8 12.3 2.7 2.7L16 9.5"/>',
    alertTriangle: '<path d="M12 4 2.8 19.5h18.4L12 4Z"/><path d="M12 9.5v4.5"/><circle cx="12" cy="16.8" r=".8" fill="currentColor" stroke="none"/>',
    info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5.5"/><circle cx="12" cy="8" r=".9" fill="currentColor" stroke="none"/>',
    terminal: '<rect x="3" y="4" width="18" height="16" rx="2.2"/><path d="m7 9 3 3-3 3M13 15h4"/>',
    sparkles: '<path d="M12 3.5 13.6 8l4.4 1.6-4.4 1.6L12 15.6l-1.6-4.4L6 9.6 10.4 8 12 3.5Z"/><path d="M18.5 15.5l.7 2 2 .7-2 .7-.7 2-.7-2-2-.7 2-.7.7-2Z"/><path d="M5 14.5l.5 1.4 1.5.5-1.5.5L5 18.3l-.5-1.4L3 16.4l1.5-.5L5 14.5Z"/>',
    gauge: '<path d="M4 16a8.5 8.5 0 1 1 16 0"/><path d="m12 13 3.5-3.5"/><circle cx="12" cy="13" r="1.2" fill="currentColor" stroke="none"/>',
    cpu: '<rect x="6.5" y="6.5" width="11" height="11" rx="2"/><rect x="10" y="10" width="4" height="4" rx=".6"/><path d="M9 3v3.5M15 3v3.5M9 17.5V21M15 17.5V21M3 9h3.5M3 15h3.5M17.5 9H21M17.5 15H21"/>',
    globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18"/><path d="M12 3c2.5 2.6 3.8 5.7 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.7-3.8-9S9.5 5.6 12 3Z"/>',
    settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .34 1.87l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.7 1.7 0 0 0-1.87-.34 1.7 1.7 0 0 0-1 1.55V21a2 2 0 1 1-4 0v-.09a1.7 1.7 0 0 0-1.11-1.55 1.7 1.7 0 0 0-1.87.34l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.7 1.7 0 0 0 .34-1.87 1.7 1.7 0 0 0-1.55-1H3a2 2 0 1 1 0-4h.09a1.7 1.7 0 0 0 1.55-1.11 1.7 1.7 0 0 0-.34-1.87l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.7 1.7 0 0 0 1.87.34h.09a1.7 1.7 0 0 0 1-1.55V3a2 2 0 1 1 4 0v.09a1.7 1.7 0 0 0 1 1.55 1.7 1.7 0 0 0 1.87-.34l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.7 1.7 0 0 0-.34 1.87v.09a1.7 1.7 0 0 0 1.55 1H21a2 2 0 1 1 0 4h-.09a1.7 1.7 0 0 0-1.55 1Z"/>',
    layers: '<path d="m12 3 9 4.5-9 4.5-9-4.5z"/><path d="m3 12 9 4.5 9-4.5"/><path d="m3 16.5 9 4.5 9-4.5"/>',
    shield: '<path d="M12 3 4.5 6v5.5c0 4.6 3.1 7.9 7.5 9.5 4.4-1.6 7.5-4.9 7.5-9.5V6L12 3Z"/><path d="m8.5 12 2.4 2.4 4.6-4.8"/>',
    puzzle: '<path d="M10 4a2 2 0 1 1 4 0v1h3.2a1.8 1.8 0 0 1 1.8 1.8V10h-1a2 2 0 1 0 0 4h1v3.2a1.8 1.8 0 0 1-1.8 1.8H14v-1a2 2 0 1 0-4 0v1H6.8A1.8 1.8 0 0 1 5 17.2V14h1a2 2 0 1 0 0-4H5V6.8A1.8 1.8 0 0 1 6.8 5H10V4Z"/>',
    message: '<path d="M21 12a8.5 8.5 0 0 1-12.3 7.6L4 21l1.4-4.6A8.5 8.5 0 1 1 21 12Z"/>',
    arrowLeft: '<path d="M19 12H5"/><path d="m11 6-6 6 6 6"/>',
    eye: '<path d="M2.6 12S6.2 5.6 12 5.6 21.4 12 21.4 12 17.8 18.4 12 18.4 2.6 12 2.6 12Z"/><circle cx="12" cy="12" r="3"/>',
    copy: '<rect x="8" y="8" width="13" height="13" rx="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>',
    branch: '<circle cx="6" cy="5" r="2.2"/><circle cx="6" cy="19" r="2.2"/><circle cx="18" cy="8" r="2.2"/><path d="M6 7.2v9.6"/><path d="M18 10.2c0 3.8-4 4.8-7.2 5.2"/>',
    pen: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/>',
    fileText: '<path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4M9 12h6M9 16h6"/>',
    dot: '<circle cx="12" cy="12" r="2" fill="currentColor" stroke="none"/>'
  };
  const ic = (name, size = 16) => '<svg viewBox="0 0 24 24" width="' + size + '" height="' + size + '" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">' + (ICONS[name] || ICONS.dot) + '</svg>';

  /* ---------------- 业务情景夹具（合成演示数据） ---------------- */
  const PROJECT_FIXTURES = [
    { id: "booking", name: "预约服务", path: "D:/work/booking", inWorkspace: true },
    { id: "ops", name: "运维控制台", path: "D:/work/ops-console", inWorkspace: true },
    { id: "kb", name: "团队知识库", path: "D:/work/team-kb", inWorkspace: true },
    { id: "growth", name: "增长实验", path: "D:/work/growth-lab", inWorkspace: true },
    { id: "dashboard", name: "数据看板", path: "D:/work/data-board", inWorkspace: false },
    { id: "mobile", name: "移动端 App", path: "D:/work/mobile-app", inWorkspace: false }
  ];

  /* CR-201：系统默认项目。固定存在于工作区顶部，不在项目管理中显示、不可从工作区移除；
     临时任务的文件保存在默认数据目录 data 下新建的 default-project 存储中。 */
  const DEFAULT_PROJECT = { id: "default", name: "默认项目", path: "data/default-project", inWorkspace: true, isDefault: true };

  /* 归档会话的历史对话夹具（只读查看用） */
  const TRANSCRIPT_BOOKING_ARCH1 = [
    { role: "user", text: "会员积分能不能直接抵扣预约费用？先帮我看下现在积分模块和下单流程有没有关联。" },
    { role: "ai", text: "我检查了积分账户与预约订单两块实现：目前积分只用于兑换优惠券，订单结算只识别优惠券，没有直接的积分抵扣入口。\n\n可选做法有两种：下单时按固定比例直接抵扣，或先在积分页兑换成预约抵扣券再下单。" },
    { role: "user", text: "按第二种吧，复用已有优惠券链路，改动小一些。把规则和需要改的地方列出来。" },
    { role: "ai", text: "好的，按「积分兑换预约抵扣券」的方向，需要补三处：\n\n1. 积分商城新增「预约抵扣券」商品，兑换比例 100 积分 = 1 元，单次最多抵扣订单金额的 30%；\n2. 优惠券模板增加「限定业务 = 预约」字段，结算时只匹配预约订单；\n3. 订单取消或过期后，抵扣券退回账户并按原有效期顺延 7 天。\n\n本次只做方案梳理，没有改动任何代码。" },
    { role: "user", text: "如果用户部分退款，抵扣券怎么处理？" },
    { role: "ai", text: "部分退款不退回抵扣券，只按剩余实付金额重算；整单退款才原路退回抵扣券。这个规则需要在活动说明里写清楚，避免和优惠券现有规则冲突。" },
    { role: "user", text: "第三点里顺延 7 天需要用户手动点吗？" },
    { role: "ai", text: "不需要，退回时自动写回原券的有效期，用户无感知。如果遇到异常补偿，以 7 天为上限，并记录一条补偿日志便于核对。\n\n这条会话先归档保存，等积分活动排期确定后再恢复继续细化。" }
  ];
  const TRANSCRIPT_BOOKING_ARCH2 = [
    { role: "user", text: "能不能把预约日历同步到团队共享表？先评估可行性和权限范围。" },
    { role: "ai", text: "可以评估，但需要区分两件事：一是只读同步忙闲时段，二是写入完整预约信息。后者涉及客户联系方式等敏感字段，不建议同步到共享表。\n\n建议只同步「日期 + 时段 + 已约/可约」三列，并保留 15 分钟延迟；本次仅评估，不接入真实数据。" },
    { role: "user", text: "先只做只读的忙闲同步吧，后续有需要再单独评估。" },
    { role: "ai", text: "好的，方案先记录在这里：只读忙闲同步，15 分钟延迟，不含客户信息。等团队共享表的空间权限确认后再继续。" }
  ];
  const TRANSCRIPT_OPS_ARCH1 = [
    { role: "user", text: "旧版日志轮转脚本把磁盘占满了，帮我看下原因。" },
    { role: "ai", text: "检查发现旧脚本按天切分日志但没有压缩和保留上限，而且定时任务失败后不会告警。\n\n建议补充三项：历史日志保留 14 天、超过 7 天的文件压缩、磁盘使用率超过 85% 时告警。本次为只读排查记录，没有修改脚本。" },
    { role: "user", text: "先记下来，等维护窗口再改脚本。" },
    { role: "ai", text: "已记录排查结论与建议，待维护窗口确认后另开会话实施。" }
  ];
  const TRANSCRIPT_DASHBOARD_ARCH1 = [
    { role: "user", text: "周报里的新增用户数和运营口径不一致，差在哪里？" },
    { role: "ai", text: "核对后差异来自统计时区与去重键：周报按 UTC 自然日、按设备号去重；运营看板按北京时间、按账号去重。\n\n统一口径前需要先确认以哪个为准，确认前不建议改动任一报表。" },
    { role: "user", text: "先按运营口径记录，等我确认后再归档方案。" },
    { role: "ai", text: "已记录两种口径差异与影响范围。该会话所属项目当前未加入工作区，但归档记录仍按项目保留，可在此查看或恢复。" }
  ];

  function buildSessions() {
    const S = (id, projectId, title, extra) => Object.assign({ id, projectId, title, archivedAt: null, status: "done", updated: "", tokens: "—", dur: "—", unread: "" }, extra || {});
    return [
      /* 默认项目：临时任务使用，固定置顶并与普通项目保留间距（合成夹具） */
      S("t1", "default", "整理临时任务清单", { updated: "14:05", tokens: "6.2K", dur: "1m48s", status: "done" }),
      S("t2", "default", "把会议速记整理成待办", { updated: "昨天 18:40", tokens: "4.8K", dur: "1m12s", status: "done" }),
      /* 预约服务：9 条有效会话，默认显示最近 5 条 + 「查看更多 · 还有 4 条」 */
      S("b1", "booking", "让 STORY-0102 容量校验通过 AC-02 / AC-03", { updated: "14:31", tokens: "128.4K", dur: "46m31s", status: "done" }),
      S("b2", "booking", "统一预约确认邮件的模板变量", { updated: "11:08", tokens: "42.6K", dur: "12m04s", status: "done", unread: "success" }),
      S("b3", "booking", "修复候补队列并发写入重复记录", { updated: "10:22", tokens: "31.5K", dur: "8m47s", status: "failed", unread: "failed" }),
      S("b4", "booking", "补全时段管理接口的边界测试", { updated: "昨天 17:42", tokens: "56.2K", dur: "18m10s", status: "done" }),
      S("b_arch1", "booking", "讨论会员积分与预约抵扣方案", { updated: "昨天 16:30", tokens: "63.2K", dur: "21m15s", status: "done", archivedAt: "12月23日 10:40", messages: 18, transcript: TRANSCRIPT_BOOKING_ARCH1 }),
      S("b5", "booking", "梳理预订改期流程的状态机", { updated: "昨天 15:20", tokens: "24.8K", dur: "9m31s", status: "done" }),
      S("b6", "booking", "重构座位图组件的错位问题", { updated: "昨天 11:05", tokens: "19.3K", dur: "6m12s", status: "done" }),
      S("b7", "booking", "生成接口文档与调用示例", { updated: "12月22日 16:40", tokens: "37.1K", dur: "11m26s", status: "done" }),
      S("b8", "booking", "接入短信通道的失败重试", { updated: "12月21日 09:18", tokens: "45.0K", dur: "14m02s", status: "done" }),
      S("b9", "booking", "初始化项目的目录与权限约定", { updated: "12月20日 18:02", tokens: "12.4K", dur: "4m08s", status: "done" }),
      S("b_arch2", "booking", "尝试把日历同步到团队共享表", { updated: "12月19日 14:05", tokens: "28.4K", dur: "9m02s", status: "done", archivedAt: "12月20日 09:12", messages: 12, transcript: TRANSCRIPT_BOOKING_ARCH2 }),
      /* 预约服务额外 21 条归档记录：用于演示「默认收起 + 展开分组懒加载 20 条 + 加载更多」 */
      ...Array.from({ length: 21 }, (_, i) => S("x" + (i + 1), "booking", "历史归档会话 · 批次 " + String(i + 1).padStart(2, "0"), {
        updated: "12月" + String(18 - Math.floor(i / 2)) + "日 10:" + String(i % 60).padStart(2, "0"),
        archivedAt: "12月" + String(17 - Math.floor(i / 2)) + "日 09:" + String(10 + (i % 50)),
        tokens: "12.0K", dur: "3m10s", messages: 4
      })),

      /* 运维控制台：7 条有效会话，其中第 6 条正在执行 → 默认显示 6 条（前 5 + 运行中）+ 「查看更多 · 还有 1 条」 */
      S("o1", "ops", "整理网关告警的降噪规则", { updated: "13:52", tokens: "38.2K", dur: "10m15s", status: "done", unread: "pending" }),
      S("o2", "ops", "修复部署脚本在 Windows 下的路径拼接", { updated: "12:10", tokens: "22.7K", dur: "7m20s", status: "done" }),
      S("o3", "ops", "检查备份任务的失败重试策略", { updated: "11:30", tokens: "29.4K", dur: "9m55s", status: "done" }),
      S("o4", "ops", "把慢查询看板迁到新指标口径", { updated: "昨天 18:24", tokens: "33.9K", dur: "11m02s", status: "done" }),
      S("o5", "ops", "梳理主机凭据轮换的审批流", { updated: "昨天 14:06", tokens: "18.5K", dur: "6m44s", status: "done" }),
      S("o6", "ops", "排查网关 502 批量失败与回滚", { updated: "今天 14:20", tokens: "—", dur: "8m12s", status: "running" }),
      S("o7", "ops", "初始化监控探针的健康检查", { updated: "12月21日 10:11", tokens: "21.0K", dur: "7m05s", status: "done" }),
      S("o_arch1", "ops", "排查旧版日志轮转占满磁盘", { updated: "12月19日 09:40", tokens: "16.4K", dur: "6m18s", status: "done", archivedAt: "12月19日 18:05", messages: 9, transcript: TRANSCRIPT_OPS_ARCH1 }),

      /* 团队知识库：2 条会话，无折叠 */
      S("k1", "kb", "整理新员工入职知识清单", { updated: "昨天 16:30", tokens: "15.8K", dur: "5m12s", status: "done" }),
      S("k2", "kb", "合并重复的术语条目并补反链", { updated: "12月22日 14:15", tokens: "9.6K", dur: "3m44s", status: "done" }),

      /* 数据看板（默认不在工作区）：4 条有效会话 + 1 条归档 */
      S("d1", "dashboard", "统一周报的新增用户口径", { updated: "昨天 11:20", tokens: "20.6K", dur: "8m10s", status: "done" }),
      S("d2", "dashboard", "修复漏斗图在窄屏下的图例换行", { updated: "12月22日 10:05", tokens: "14.2K", dur: "5m48s", status: "done" }),
      S("d3", "dashboard", "接入新版埋点字段说明", { updated: "12月21日 15:30", tokens: "18.9K", dur: "7m12s", status: "done" }),
      S("d_arch1", "dashboard", "梳理旧版报表的取数逻辑", { updated: "12月18日 16:10", tokens: "22.1K", dur: "8m44s", status: "done", archivedAt: "12月19日 09:30", messages: 7, transcript: TRANSCRIPT_DASHBOARD_ARCH1 }),
      S("d4", "dashboard", "统一图表色板与深色对比度", { updated: "12月20日 11:02", tokens: "11.5K", dur: "4m36s", status: "done" }),

      /* 移动端 App（默认不在工作区）：3 条会话 */
      S("m1", "mobile", "修复离线草稿在切换账号后丢失", { updated: "昨天 09:15", tokens: "26.3K", dur: "10m05s", status: "done" }),
      S("m2", "mobile", "调整首页卡片的骨架屏高度", { updated: "12月22日 17:20", tokens: "16.8K", dur: "6m22s", status: "done" }),
      S("m3", "mobile", "接入推送权限的引导流程", { updated: "12月21日 13:40", tokens: "19.4K", dur: "7m50s", status: "done" })
    ];
  }
  /* ---------------- 运行时状态（仅当前页面内存，演示用） ---------------- */
  const qs = new URLSearchParams(location.search);
  const SCENE = qs.get("scene") || "workspace";
  let sessions = buildSessions();
  let newSeq = 0;
  let projectSeq = 0;
  const state = {
    scene: SCENE,
    theme: qs.get("theme") === "dark" ? "dark" : "light",
    page: "workspace",
    navMode: "narrow",
    workspace: PROJECT_FIXTURES.filter((p) => p.inWorkspace).map((p) => p.id),
    collapsed: new Set(),
    expandedMore: new Set(),
    selected: "b1",
    search: "",
    projectSearch: "",
    auxOpen: false,
    menuProject: null,
    addMenu: false,
    projectView: null,
    settingsOpen: false,
    settingsTab: "archive",
    archSearch: "",
    archProject: "",
    archExpanded: {},
    archLoaded: {},
    archLoading: {},
    archViewing: null,
    rowMenu: null,
    renameId: null,
    renameValue: "",
    modal: null,
    mobileView: "tree",
    _scroll: {},
    _resetConvScroll: false,
    _resetTreeScroll: false
  };

  function applyScene() {
    switch (SCENE) {
      case "workspace-narrow": state.navMode = "narrow"; break;
      case "workspace-aux": state.auxOpen = true; break;
      case "workspace-empty":
      case "workspace-default-only": state.workspace = []; state.selected = null; break;
      case "workspace-nosession": state.selected = null; break;
      case "usage": state.page = "usage"; break;
      case "schedule": state.page = "schedule"; break;
      case "projects": state.page = "projects"; break;
      case "project": state.projectView = "booking"; state.selected = "b1"; state.mobileView = "conv"; break;
      case "settings-archive":
        state.settingsOpen = true; state.settingsTab = "archive"; state.selected = "b1";
        break;
      case "settings-archive-empty":
        sessions.forEach((s) => { s.archivedAt = null; });
        state.settingsOpen = true; state.settingsTab = "archive"; state.selected = "b1";
        break;
      default: break;
    }
    if (qs.get("nav") === "narrow") state.navMode = "narrow";
  }

  /* ---------------- 查询辅助 ---------------- */
  function projectById(id) { if (id === DEFAULT_PROJECT.id) return DEFAULT_PROJECT; return PROJECT_FIXTURES.find((p) => p.id === id) || { id: id, name: String(id || "未知项目"), path: "" }; }
  function sessionById(id) { return sessions.find((s) => s.id === id) || null; }
  function activeSessions(projectId) {
    return sessions
      .map((s, i) => ({ s, i }))
      .filter((x) => x.s.projectId === projectId && !x.s.archivedAt)
      .sort((a, b) => ((b.s.pinnedAt ? 1 : 0) - (a.s.pinnedAt ? 1 : 0)) || (a.i - b.i))
      .map((x) => x.s);
  }
  function archivedSessions() { return sessions.filter((s) => s.archivedAt); }
  function archivedGroups() {
    return PROJECT_FIXTURES.map((p) => ({ project: p, items: sessions.filter((s) => s.projectId === p.id && s.archivedAt) })).filter((g) => g.items.length > 0);
  }
  function displaySession() { const s = state.selected ? sessionById(state.selected) : null; return s && !s.archivedAt ? s : null; }
  function messagesCount(s) { return typeof s.messages === "number" ? s.messages : (s.transcript ? s.transcript.length : 0); }
  function totalActiveSessions() { return activeSessions(DEFAULT_PROJECT.id).length + state.workspace.reduce((n, id) => n + activeSessions(id).length, 0); }
  function baseVisible(list) { return list.filter((s, i) => i < 5 || s.status === "running" || s.id === state.selected); }

  /* ---------------- 顶栏与主菜单 ---------------- */
  function topbarHTML() {
    let tabs;
    if (state.projectView) {
      const p = projectById(state.projectView);
      tabs = '<button type="button" class="win-tab" data-act="go-home" title="返回首页（工作区）" aria-label="返回首页"><span class="wt-ico">' + ic("home", 15) + '</span><span>首页</span></button>'
        + '<div class="win-tab project-tab active" aria-current="page"><span class="wt-ico">' + ic("folder", 14) + '</span><span>' + esc(p.name) + '</span><span class="wt-x" aria-hidden="true">' + ic("x", 12) + '</span></div>';
    } else {
      tabs = '<div class="win-tab active" aria-current="page"><span class="wt-ico">' + ic("home", 15) + '</span><span>首页</span></div>';
    }
    const themeLabel = state.theme === "dark" ? "切换到浅色主题" : "切换到深色主题";
    return '<header class="topbar">'
      + '<div class="brand" aria-label="栖造 NestCraft"><span class="brand-mark"><img src="../brand-assets-v2/logo-sail.png" alt=""></span><span class="brand-copy"><strong>栖造</strong><small>NESTCRAFT</small></span></div>'
      + '<span class="tb-sep" aria-hidden="true"></span>'
      + '<nav class="win-tabs" aria-label="首页与打开的对象">' + tabs + '</nav>'
      + '<span class="tb-spacer" aria-hidden="true"></span>'
      + '<span class="update-pill">更新</span>'
      + '<button type="button" class="tb-btn" id="themeBtn" data-act="toggle-theme" aria-label="' + themeLabel + '" title="' + themeLabel + '">' + ic(state.theme === "dark" ? "sun" : "moon", 16) + '</button>'
      + '<button type="button" class="tb-btn bell" aria-label="通知（设计演示）" title="通知">' + ic("bell", 16) + '</button>'
      + '<span class="tb-sep hide-narrow" aria-hidden="true"></span>'
      + '<div class="win-controls" aria-hidden="true"><span class="tb-btn">' + ic("minus", 14) + '</span><span class="tb-btn">' + ic("square", 12) + '</span><span class="tb-btn">' + ic("x", 15) + '</span></div>'
      + '</header>';
  }

  const NAV_FIXTURES = [
    { id: "usage", label: "用量统计", icon: "gauge" },
    { id: "schedule", label: "日程", icon: "calendar" },
    { id: "workspace", label: "工作区", icon: "workspace" },
    { id: "projects", label: "项目管理", icon: "folder", count: 6, title: "项目管理（6 个项目）" },
    { id: "knowledge", label: "知识库", icon: "book", count: 4, title: "知识库（4 个知识库）" },
    { id: "servers", label: "服务器管理", icon: "server", count: 3, title: "服务器管理（3 台服务器）" },
    { id: "database", label: "数据库管理", icon: "database" }
  ];

  function chevrons(dir) {
    return '<svg class="mnav-chevrons" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'
      + (dir === "left" ? '<path d="M13 6l-6 6 6 6"/><path d="M19 6l-6 6 6 6"/>' : '<path d="M11 6l6 6-6 6"/><path d="M5 6l6 6-6 6"/>') + '</svg>';
  }

  function renderMnav() {
    const narrow = state.navMode === "narrow";
    const toggleLabel = narrow ? "展开主菜单" : "收起主菜单";
    const tip = (text) => narrow ? ' data-nav-tip="' + esc(text) + '"' : ' title="' + esc(text) + '"';
    const groups = [
      { label: "用量与日程", items: NAV_FIXTURES.slice(0, 2) },
      { label: "工作与资源", items: NAV_FIXTURES.slice(2) }
    ];
    const items = groups.map((group) => '<div class="mnav-group" role="group" aria-label="' + group.label + '">' + group.items.map((item) => {
      const active = state.page === item.id;
      const itemCount = item.id === "projects" ? PROJECT_FIXTURES.length : item.count;
      const itemTitle = item.id === "projects" ? "项目管理（" + PROJECT_FIXTURES.length + " 个项目）" : (item.title || item.label);
      return '<button type="button" class="nav-item' + (active ? " active" : "") + '" data-act="nav-page" data-page="' + item.id + '"' + tip(itemTitle) + ' aria-label="' + esc(itemTitle) + '"' + (active ? ' aria-current="page"' : "") + '>'
        + '<span class="nav-ico">' + ic(item.icon, 17) + '</span><span class="nav-txt">' + esc(item.label) + '</span>'
        + (itemCount ? '<span class="nc-nav-count">' + itemCount + '</span>' : '')
        + '</button>';
    }).join("") + '</div>').join("");
    return '<aside class="mnav" id="mainNav" data-mode="' + state.navMode + '" aria-label="主菜单">'
      + '<div class="mnav-head"><span class="nav-label">工作空间</span></div>'
      + '<nav class="mnav-list" id="mainNavScroll" data-scrollbar aria-label="工作空间导航">' + items + '</nav>'
      + '<div class="mnav-spacer"></div>'
      + '<div class="mnav-foot">'
      + '<button type="button" class="mnav-toggle" id="navToggle" data-act="toggle-nav"' + tip(toggleLabel) + ' aria-label="' + toggleLabel + '" aria-expanded="' + (narrow ? "false" : "true") + '" aria-controls="mainNav">' + chevrons(narrow ? "right" : "left") + '</button>'
      + '<button type="button" class="mnav-user" id="openSettingsBtn" data-act="open-settings" data-nav-tip="设置与账户" aria-label="设置与账户" title="设置与账户">'
      + '<span class="mnav-avatar" aria-hidden="true">林</span><span class="grow"><b>林知夏</b><small>个人工作台</small></span><span class="gear">' + ic("settings", 15) + '</span>'
      + '</button></div></aside>';
  }

  /* ---------------- 概览等沿用页面（仅用于验证主菜单折叠） ---------------- */
  function renderStub(page) {
    const meta = NAV_FIXTURES.find((n) => n.id === page) || NAV_FIXTURES[0];
    const desc = {
      usage: "独立进入原「概览 → 用量」页面；统计口径、周期筛选与图表沿用现行设计，本稿只调整导航入口。",
      schedule: "独立进入原「概览 → 日程」页面；月历、日程创建与编辑沿用现行设计，本稿只调整导航入口。",
      projects: "项目管理页沿用现有实现（搜索筛选、卡片网格与新建项目），本稿不改动其内容。",
      knowledge: "知识库页沿用现有实现（三栏阅读与知识管理），本稿不改动其内容。",
      servers: "服务器管理页沿用现有实现（主机列表与连接工作台），本稿不改动其内容。",
      database: "数据库管理页沿用现有实现（数据源管理与查询工作台），本稿不改动其内容。"
    }[page] || "";
    return '<div class="page-stub"><span class="ps-ico">' + ic(meta.icon, 20) + '</span><h1>' + esc(meta.label) + '</h1><p>' + desc + '</p>'
      + '<div class="ps-card"><b>' + esc(meta.label) + '页（沿用现有实现）</b><small>本区域为静态设计夹具，仅用于演示主菜单「普通 224px ↔ 极窄 64px」切换后内容区重排与图标导航；不代表对本页视觉或功能的修改。</small></div>'
      + (page === "projects" ? '<div class="ps-proj-list" aria-label="项目管理项目列表"><span class="ps-proj-list-title">项目管理项目列表夹具（沿用项目卡片；在工作区「新增项目」创建的项目会同步出现在这里；工作区的「默认项目」不在项目管理中显示）</span>' + PROJECT_FIXTURES.map((p) => '<span class="ps-proj-chip" data-project-chip="' + esc(p.id) + '">' + ic("folder", 11) + esc(p.name) + '</span>').join("") + '<span class="ps-proj-exclude" role="note">不含工作区默认项目（仅 6 个普通项目）</span></div>' : '')
      + '<div class="ps-inherit">' + ic("lock", 11) + '设计夹具 · 非本稿改动范围</div></div>';
  }

  /* ---------------- 工作区：左侧 项目 → 会话记录 二级树 ---------------- */
  function sessionRowHTML(s) {
    const running = s.status === "running";
    const active = state.selected === s.id;
    const draft = s.status === "draft";
    const meta = draft ? "刚刚 · 草稿" : esc(s.updated + " · " + s.tokens + " · " + s.dur);
    // CR-202 / BUG-069：已读或当前选中会话不显示状态点；仅非运行且非选中的未读会话显示状态点，运行中优先显示旋转标记。
    const unread = String(s.unread || "").toLowerCase();
    const unreadCls = running || active || !unread || unread === "none" ? ""
      : ["success", "green", "done"].includes(unread) ? "ok"
      : ["failed", "failure", "error", "red"].includes(unread) ? "fail"
      : "warn";
    const unreadLabel = unreadCls === "ok" ? "未读 · 成功" : unreadCls === "fail" ? "未读 · 失败" : unreadCls === "warn" ? "待处理" : "";
    const markCls = running ? "run" : unreadCls;
    const disabledTip = running ? "会话正在执行，停止后可" : "";
    const menuOpen = state.rowMenu === s.id;
    const renaming = state.renameId === s.id;
    const titleHtml = renaming
      ? '<input id="wsRenameInput" class="ws-rename-input" data-rename-id="' + s.id + '" value="' + esc(state.renameValue) + '" maxlength="200" aria-label="重命名会话标题">'
      : '<div class="ws-sess-title" title="' + esc(s.title) + '">' + (s.pinnedAt ? '<span class="ws-pin-ic">' + ic("arrowUp", 11) + '</span>' : '') + esc(s.title) + '</div>';
    const menu = menuOpen ? '<div class="ws-row-menu" role="menu" aria-label="会话操作">'
      + '<button type="button" role="menuitem" data-act="copy-id" data-session="' + s.id + '">' + ic("copy", 13) + '复制会话 ID</button>'
      + '<button type="button" role="menuitem" data-act="fork-session" data-session="' + s.id + '"' + (running ? ' disabled' : '') + ' title="' + (running ? '会话正在执行，结束或停止后再分叉' : '') + '">' + ic("branch", 13) + '分叉会话</button>'
      + '<button type="button" role="menuitem" data-act="pin-session" data-session="' + s.id + '">' + ic("arrowUp", 13) + (s.pinnedAt ? '取消置顶' : '置顶') + '</button>'
      + '<button type="button" role="menuitem" data-act="rename-session" data-session="' + s.id + '">' + ic("pen", 13) + '重命名</button>'
      + '<div class="ws-row-menu-sep" aria-hidden="true"></div>'
      + '<button type="button" role="menuitem" data-act="archive-session" data-session="' + s.id + '"' + (running ? ' disabled' : '') + ' title="' + (running ? disabledTip + "归档" : "") + '">' + ic("archive", 13) + '归档会话</button>'
      + '<button type="button" role="menuitem" class="danger" data-act="ask-delete-session" data-session="' + s.id + '"' + (running ? ' disabled' : '') + ' title="' + (running ? disabledTip + "删除" : "") + '">' + ic("trash", 13) + '删除会话</button>'
      + '</div>' : "";
    return '<div class="ws-sess' + (active ? " active" : "") + (running ? " running" : "") + (menuOpen ? " menu-open" : "") + '" role="listitem" tabindex="0" data-session="' + s.id + '" data-project="' + s.projectId + '"' + (active ? ' aria-current="true"' : "") + ' aria-label="' + esc(s.title) + (running ? "（执行中）" : "") + '">'
      + (markCls ? '<span class="ws-mk ' + markCls + '"' + (running ? ' role="status" aria-label="运行中" title="运行中"' : ' role="img" aria-label="' + unreadLabel + '" title="' + unreadLabel + '" data-ws-unread') + '></span>' : '')
      + '<div class="ws-sess-main">' + titleHtml + (running ? '' : '<div class="ws-sess-meta">' + meta + '</div>') + '</div>'
      + '<div class="ws-sess-actions">'
      + '<button type="button" class="ws-more-btn" data-act="row-menu" data-session="' + s.id + '" aria-haspopup="menu" aria-expanded="' + (menuOpen ? 'true' : 'false') + '" title="更多操作" aria-label="更多操作：' + esc(s.title) + '">' + ic("more", 14) + '</button>'
      + '</div>' + menu + '</div>';
  }
  function projectGroupHTML(p, opts) {
    const searchMode = Boolean(opts.searchList);
    const all = activeSessions(p.id);
    const expanded = opts.forceExpanded ? true : !state.collapsed.has(p.id);
    const base = baseVisible(all);
    let shown = [];
    let hiddenCount = 0;
    let canCollapse = false;
    if (searchMode) {
      shown = opts.searchList;
    } else if (expanded) {
      if (state.expandedMore.has(p.id)) {
        shown = all;
        canCollapse = all.length > base.length;
      } else {
        shown = base;
        hiddenCount = all.length - base.length;
      }
    }
    const isDefault = Boolean(p.isDefault);
    const menuOpen = !isDefault && state.menuProject === p.id;
    let inner = "";
    if (searchMode) {
      inner = shown.length ? shown.map(sessionRowHTML).join("") : '<div class="ws-proj-empty">项目名称匹配，当前没有有效会话</div>';
    } else if (expanded) {
      if (!all.length) {
        inner = '<div class="ws-proj-empty">暂无会话，点击项目右侧 + 新建会话</div>';
      } else {
        inner = shown.map(sessionRowHTML).join("")
          + (hiddenCount > 0 ? '<button type="button" class="ws-more" data-act="toggle-more" data-project="' + p.id + '" aria-expanded="false">' + ic("chevronDown", 12) + '查看更多 · 还有 ' + hiddenCount + ' 条</button>' : "")
          + (canCollapse ? '<button type="button" class="ws-more" data-act="toggle-less" data-project="' + p.id + '" aria-expanded="true">' + ic("chevronUp", 12) + '收起</button>' : "");
      }
    }
    return '<div class="ws-proj' + (isDefault ? ' ws-proj--default' : '') + '" data-project="' + p.id + '"' + (isDefault ? ' data-default-project="true"' : '') + '>'
      + '<div class="ws-proj-head' + (menuOpen ? " menu-open" : "") + '">'
      + '<button type="button" class="ws-proj-toggle" data-act="toggle-project" data-project="' + p.id + '" aria-expanded="' + (expanded ? "true" : "false") + '" aria-controls="ws-sess-' + p.id + '"' + (isDefault ? ' title="默认项目 · 临时任务文件存放在 data/default-project"' : '') + '>'
      + '<span class="ws-chev">' + ic("chevronRight", 12) + '</span><span class="ws-proj-ico">' + ic(isDefault ? "sparkles" : "folder", 13) + '</span><span class="ws-proj-name">' + esc(p.name) + '</span>'
      + (isDefault ? '<span class="ws-proj-badge">默认</span>' : '')
      + '</button>'
      + '<div class="ws-proj-actions">'
      + '<button type="button" class="ws-mini" data-act="new-session" data-project="' + p.id + '" title="' + (isDefault ? '在默认项目新建临时会话' : '在「' + esc(p.name) + '」新建会话') + '" aria-label="' + (isDefault ? '在默认项目新建临时会话' : '在「' + esc(p.name) + '」新建会话') + '">' + ic("plus", 14) + '</button>'
      + (isDefault ? '' : '<button type="button" class="ws-mini" data-act="project-menu" data-project="' + p.id + '" aria-haspopup="menu" aria-expanded="' + (menuOpen ? "true" : "false") + '" title="项目操作" aria-label="「' + esc(p.name) + '」项目操作">' + ic("more", 14) + '</button>')
      + '</div></div>'
      + (menuOpen
        ? '<div class="ws-menu" role="menu" aria-label="「' + esc(p.name) + '」项目操作"><button type="button" role="menuitem" data-act="open-project" data-project="' + p.id + '">' + ic("monitor", 13) + '在项目中打开</button><button type="button" role="menuitem" class="danger" data-act="ask-remove-project" data-project="' + p.id + '">' + ic("x", 13) + '从工作区移除</button></div>'
        : "")
      + '<div class="ws-sessions" id="ws-sess-' + p.id + '" role="list" aria-label="' + esc(p.name) + ' 的会话"' + (expanded ? "" : " hidden") + '>' + inner + '</div>'
      + '</div>';
  }

  function treeGroupsHTML() {
    const raw = state.search.trim();
    const q = raw.toLowerCase();
    const def = DEFAULT_PROJECT;
    if (q) {
      const groups = [];
      let matches = 0;
      const defAll = activeSessions(def.id);
      const defProjMatch = def.name.toLowerCase().includes(q);
      const defList = defProjMatch ? defAll : defAll.filter((s) => s.title.toLowerCase().includes(q));
      const defMatch = defProjMatch || defList.length > 0;
      if (defMatch) matches += defList.length;
      for (const pid of state.workspace) {
        const p = projectById(pid);
        const all = activeSessions(pid);
        const projMatch = p.name.toLowerCase().includes(q);
        const list = projMatch ? all : all.filter((s) => s.title.toLowerCase().includes(q));
        if (projMatch || list.length) { groups.push({ project: p, list: list }); matches += list.length; }
      }
      if (!defMatch && !groups.length) {
        return '<div class="ws-empty"><span class="ws-empty-ico">' + ic("search", 22) + '</span><b>没有匹配「' + esc(raw) + '」的项目或会话</b><p>试试更短的关键词，或清空搜索查看全部项目。</p><button type="button" class="btn sm" data-act="clear-search">清空搜索</button></div>';
      }
      return '<div class="ws-search-hint" role="status">搜索「' + esc(raw) + '」· 找到 ' + matches + ' 个会话，显示全部匹配</div>'
        + (defMatch ? '<div class="ws-default-group" aria-label="系统默认项目">' + projectGroupHTML(def, { searchList: defList, forceExpanded: true }) + '</div>' : '')
        + groups.map((g) => projectGroupHTML(g.project, { searchList: g.list, forceExpanded: true })).join("");
    }
    const normal = state.workspace.map((pid) => projectGroupHTML(projectById(pid), {})).join("");
    return '<div class="ws-default-group" aria-label="系统默认项目">' + projectGroupHTML(def, {}) + '</div>'
      + (normal ? '<div class="ws-proj-list" aria-label="普通项目">' + normal + '</div>' : "");
  }

  function renderWorkspace() {
    const totalProjects = state.workspace.length + 1;
    let treeContent = treeGroupsHTML();
    if (!state.workspace.length && !state.search.trim()) {
      treeContent += '<div class="ws-empty ws-empty--inline"><b>尚未添加常用项目</b><p>默认项目用于临时任务；常用项目可通过右上角「添加项目」加入工作区。</p><button type="button" class="btn sm" data-act="open-add-project">' + ic("folderPlus", 13) + '添加项目</button></div>';
    }
    const searchBar = '<div class="ws-search">' + ic("search", 13) + '<input id="wsSearch" type="search" autocomplete="off" spellcheck="false" placeholder="搜索项目或会话" aria-label="搜索项目或会话" value="' + esc(state.search) + '">' + (state.search ? '<button type="button" class="search-clear" data-act="clear-search" aria-label="清空搜索" title="清空搜索">' + ic("x", 11) + '</button>' : '') + '</div>';
    const sess = displaySession();
    const conv = sess ? renderConversation(sess) : renderConvEmpty();
    const addMenu = state.addMenu
      ? '<div class="ws-add-menu" role="menu" aria-label="添加项目">'
        + '<button type="button" role="menuitem" data-act="choose-existing-project"><span class="ws-add-menu-ico">' + ic("folder", 14) + '</span><span><b>已有项目</b><small>从项目管理选择未加入的项目</small></span></button>'
        + '<button type="button" role="menuitem" data-act="choose-new-project"><span class="ws-add-menu-ico">' + ic("folderPlus", 14) + '</span><span><b>新增项目</b><small>新建项目，同时显示在项目管理</small></span></button>'
        + '</div>'
      : "";
    return '<div class="ws" data-mobile-view="' + state.mobileView + '" data-aux="' + (state.auxOpen ? "open" : "closed") + '" data-nav="' + state.navMode + '">'
      + '<aside class="ws-tree" aria-label="工作区会话">'
      + '<div class="ws-tree-head"><span class="ws-tree-ico">' + ic("workspace", 15) + '</span><b>工作区</b><span class="ws-count" title="' + totalProjects + ' 个项目 · ' + totalActiveSessions() + ' 个会话">' + totalProjects + ' 个项目</span><span class="ws-head-spacer"></span><span class="ws-add-wrap"><button type="button" class="ws-add-btn" id="addProjectBtn" data-act="open-add-project" aria-haspopup="menu" aria-expanded="' + (state.addMenu ? "true" : "false") + '" title="添加项目" aria-label="添加项目">' + ic("folderPlus", 14) + '</button>' + addMenu + '</span></div>'
      + searchBar
      + '<div class="ws-tree-scroll" id="wsTreeScroll" data-scrollbar>' + treeContent + '</div>'
      + '</aside>'
      + conv
      + (state.auxOpen ? renderAux() : '')
      + '</div>';
  }

  /* ---------------- 当前会话（工作区与项目 AI 工作台共用） ---------------- */
  function convBodyHTML(s) {
    if (s.status === "running") {
      return '<div class="turn">'
        + '<div class="time-sep">' + esc(s.updated) + '</div>'
        + '<div class="proc-line">' + ic("chevronRight", 11) + '<b>执行过程</b> 进行中 · 3 / 5 步</div>'
        + '<div class="msg-ai"><p>已确认问题集中在回滚阶段：前两步开关检查通过，但批量回滚时有个别实例状态没有同步。我先用只读方式核对最近的发布记录与实例状态，不会改动现有发布配置。</p>'
        + '<div class="tool-line"><span class="ok">' + ic("checkCircle", 13) + '</span><span>读取文件</span><span class="mono">deploy/rollback.ps1</span><span class="tool-status">已完成 · 18ms</span></div>'
        + '<p>核对结果显示有 3 个实例需要重试回滚；我正在以预演模式确认参数，确认无误后再继续。</p></div>'
        + '<div class="msg-user">先确认影响范围，再继续回滚，保持现有回滚脚本的接口不变。<span class="msg-time">14:22</span></div>'
        + '<div class="proc-line">' + ic("chevronRight", 11) + '<b>执行过程</b> 进行中 · 4 / 5 步</div>'
        + '<div class="msg-ai"><p>影响范围已确认为单个可用区内的 3 个实例，其余实例状态正常；会继续按原有参数执行回滚。</p>'
        + '<div class="tool-line"><span class="ok">' + ic("checkCircle", 13) + '</span><span>运行命令</span><span class="mono">deploy/rollback.ps1 --dry-run</span><span class="tool-status">进行中</span></div></div>'
        + '<div class="running-line"><span class="spin" aria-hidden="true"></span>正在执行 <span class="mono">deploy/rollback.ps1 --dry-run</span>…</div>'
        + '</div>';
    }
    if (s.status === "failed") {
      return '<div class="turn">'
        + '<div class="time-sep">' + esc(s.updated) + '</div>'
        + '<div class="proc-line">' + ic("chevronRight", 11) + '<b>执行过程</b> 已结束 · 3 步 · 12.6s</div>'
        + '<div class="msg-ai"><p>已按「' + esc(s.title) + '」补上并发写入保护并运行相关测试，但其中一个用例失败，正在核对失败原因。</p>'
        + '<div class="tool-line"><span class="fail">' + ic("alertTriangle", 13) + '</span><span>运行命令</span><span class="mono">npm test -- waitlist</span><span class="tool-status" style="color:var(--danger)">失败 · 退出码 1</span></div>'
        + '<p>失败集中在「同一用户重复提交」用例：测试夹具的时间戳精度与断言不一致，不是业务逻辑失败；本次未改动断言，留待确认处理方式。</p></div>'
        + '<div class="msg-user">先别改测试断言，把失败原因和复现步骤整理出来。<span class="msg-time">10:29</span></div>'
        + '<div class="msg-ai"><p>已整理：复现需要连续两次提交相同用户与时段，第二次请求命中唯一索引；失败只出现在测试夹具生成的时间戳相同的情况下。建议下一步单独处理夹具，不扩大到业务改动。</p></div>'
        + '</div>';
    }
    return '<div class="turn">'
      + '<div class="time-sep">' + esc(s.updated) + '</div>'
      + '<div class="proc-line">' + ic("chevronRight", 11) + '<b>执行过程</b> 已结束 · 4 步 · 18.2s</div>'
      + '<div class="msg-ai"><p>已按「' + esc(s.title) + '」完成本轮推进：先核对了现有实现与测试，再做最小改动并运行本地验证。</p>'
      + '<div class="tool-line"><span class="ok">' + ic("checkCircle", 13) + '</span><span>读取文件</span><span class="mono">src/booking/capacity.ts</span><span class="tool-status">已完成 · 12ms</span></div>'
      + '<p>改动集中在容量校验与失败提示两处，没有改动对外接口。新增用例覆盖「剩余为 0 时不接受预订」和「扣减成功后剩余减一」两个边界。</p></div>'
      + '<div class="msg-user">继续，把剩下的验证补上，不要改动已有接口。<span class="msg-time">14:33</span></div>'
      + '<div class="proc-line">' + ic("chevronRight", 11) + '<b>执行过程</b> 已结束 · 3 步 · 9.4s</div>'
      + '<div class="msg-ai">'
      + '<div class="tool-line"><span class="ok">' + ic("checkCircle", 13) + '</span><span>运行命令</span><span class="mono">npm test -- capacity</span><span class="tool-status">已完成 · 4.1s</span></div>'
      + '<p>本地检查已通过：相关测试全部通过，类型检查没有新增告警。我也核对了错误分支的文案，确保与现有提示风格一致。</p>'
      + '<p>为了避免遗漏，我同时检查了取消预订和时段已满两条错误路径的返回结构，字段与改动前保持一致；前端不需要额外适配。</p>'
      + '<p>接下来可以继续补充端到端验证，或把这次改动整理成变更说明；需要我继续哪一项？</p></div>'
      + '<div class="msg-user">先整理一份变更说明，列清楚改了哪些文件和为什么。<span class="msg-time">14:36</span></div>'
      + '<div class="msg-ai"><p>好的，变更说明会按「容量校验、失败提示、测试覆盖」三部分整理，并标注每处改动对应的验收条目，不改动任何代码。</p></div>'
      + '<div class="proc-line">' + ic("chevronRight", 11) + '<b>执行过程</b> 已结束 · 2 步 · 5.2s</div>'
      + '<div class="msg-ai"><p>变更说明初稿已整理为三部分：容量校验（src/booking/capacity.ts）、失败提示（src/booking/waitlist.ts）、测试覆盖（capacity.test.ts 新增 2 个用例），每部分都标注了对应的验收条目与回退方式。</p>'
      + '<div class="tool-line"><span class="ok">' + ic("checkCircle", 13) + '</span><span>读取文件</span><span class="mono">docs/changes/STORY-0102.md</span><span class="tool-status">已完成 · 9ms</span></div>'
      + '<p>说明里还补充了未改动的边界：不改动对外接口、不调整数据库结构、不修改既有测试断言。如果你确认这个结构，我可以继续把说明保存到项目的变更记录里。</p></div>'
      + '</div>';
  }

  function convWelcomeHTML() {
    return '<div class="conv-welcome"><span class="cw-ico">' + ic("message", 22) + '</span><b>开始一个新会话</b><p>在下方输入你的目标即可开始。新会话是草稿状态，同时出现在项目 AI 工作台的历史记录中。</p></div>';
  }

  function composerHTML(s) {
    const stats = s.status === "running"
      ? '<span>' + ic("gauge", 12) + '执行中 · 第 4 / 5 步</span><span>' + ic("database", 12) + '6.1M tok · 缓存命中 95%</span><span>' + ic("cpu", 12) + '6%</span>'
      : '<span>' + ic("gauge", 12) + '4 轮 · 148 tok/s</span><span>' + ic("database", 12) + '6.1M tok · 缓存命中 95%</span><span>' + ic("cpu", 12) + '6%</span>';
    return '<div class="composer-wrap"><div class="composer" role="group" aria-label="会话输入区（设计演示）">'
      + '<div class="ph">' + (s.status === "draft" ? "描述你想构建的内容，引用文件或对话" : "继续输入，或引用文件与对话") + '</div>'
      + '<div class="composer-tools"><span class="c-btn">' + ic("plus", 14) + '</span><span class="c-chip">' + ic("terminal", 13) + 'CLI 进程</span><span class="c-chip">' + ic("sparkles", 13) + '默认模式</span><span class="c-model">' + ic("lock", 11) + 'MagpieGateway · DeepSeek V4.1 Flash</span><span class="c-send">' + ic("arrowUp", 15) + '</span></div>'
      + '</div><div class="stats-row">' + stats + '</div></div>';
  }

  function renderConversation(s) {
    const project = projectById(s.projectId);
    const running = s.status === "running";
    const draft = s.status === "draft";
    const statusLabel = running ? "执行中" : s.status === "failed" ? "执行失败" : draft ? "草稿" : "已完成";
    return '<section class="ws-conv" aria-label="当前会话">'
      + (state.projectView ? '' : '<button type="button" class="conv-back" data-act="mobile-back-tree" aria-label="返回会话列表" title="返回会话列表">' + ic("arrowLeft", 16) + '</button>')
      + '<button type="button" class="conv-aux-toggle" id="auxToggle" data-act="toggle-aux" aria-label="' + (state.auxOpen ? "关闭侧边栏" : "打开侧边栏") + '" title="' + (state.auxOpen ? "关闭侧边栏" : "打开侧边栏") + '" aria-expanded="' + (state.auxOpen ? "true" : "false") + '" aria-controls="wsAux">' + ic("panelRight", 16) + '</button>'
      + '<header class="conv-head"><div class="conv-title-row"><b>' + esc(s.title) + '</b>' + (running ? '<span class="chip-mini run-chip"><span class="mini-spin"></span>执行中</span>' : '') + '</div>'
      + '<div class="conv-sub"><span>' + esc(project.name) + '</span><span class="dot">·</span><span>' + statusLabel + '</span>'
      + (draft ? '' : '<span class="chip-mini">' + ic("users", 11) + '4 智能体</span><span class="chip-mini">5 后台任务</span>')
      + '</div></header>'
      + '<div class="conv-scroll" id="wsConvScroll" data-scrollbar>' + (draft ? convWelcomeHTML() : convBodyHTML(s)) + '</div>'
      + composerHTML(s)
      + '</section>';
  }

  function renderConvEmpty() {
    return '<section class="ws-conv" aria-label="当前会话">'
      + '<header class="conv-head"><div class="conv-title-row"><b>工作区会话</b></div><div class="conv-sub"><span>未选择会话</span></div></header>'
      + '<div class="conv-scroll"><div class="conv-welcome"><span class="cw-ico">' + ic("message", 22) + '</span><b>从左侧选择一个会话</b><p>默认项目用于临时任务，点击它右侧的 + 可新建临时会话；普通项目可通过右上角「添加项目」加入工作区。</p></div></div></section>';
  }

  function renderProjectConvEmpty(project) {
    return '<section class="ws-conv" aria-label="当前会话">'
      + '<button type="button" class="conv-aux-toggle" id="auxToggle" data-act="toggle-aux" aria-label="' + (state.auxOpen ? "关闭侧边栏" : "打开侧边栏") + '" title="' + (state.auxOpen ? "关闭侧边栏" : "打开侧边栏") + '" aria-expanded="' + (state.auxOpen ? "true" : "false") + '" aria-controls="wsAux">' + ic("panelRight", 16) + '</button>'
      + '<header class="conv-head"><div class="conv-title-row"><b>' + esc(project.name) + '</b></div><div class="conv-sub"><span>项目 AI 工作台</span></div></header>'
      + '<div class="conv-scroll"><div class="conv-welcome"><span class="cw-ico">' + ic("message", 22) + '</span><b>该项目还没有会话</b><p>在左侧点击右上角 + 新建会话；新会话与工作区共用同一份历史记录。</p></div></div></section>';
  }

  /* ---------------- 右侧辅助栏（沿用 UI-CR195 工具卡片页） ---------------- */
  function renderAux() {
    const vw = window.innerWidth;
    const docked = state.projectView
      ? (vw > 960 && (vw - 288 - 360) >= 360)
      : (vw > 960 && (vw - (state.navMode === "narrow" ? 64 : 224) - 288 - 360) >= 360);
    return '<aside class="ws-aux' + (docked ? '' : ' overlay') + '" id="wsAux" aria-label="辅助栏">'
      + '<div class="aux-head"><b>工具</b><span class="tag">只读</span><span class="spacer"></span><button type="button" class="icon-btn" data-act="close-aux" aria-label="关闭辅助栏" title="关闭辅助栏">' + ic("x", 14) + '</button></div>'
      + '<div class="aux-body" data-scrollbar><div class="aux-inner">'
      + '<div class="aux-hero"><span class="aux-tile">' + ic("wrench", 22) + '</span><b>工作台工具</b><p>选择一个工具在侧栏打开，不会打断当前会话。</p></div>'
      + '<div class="tool-cards">'
      + '<button type="button" class="tool-card" data-tool="files"><span class="tool-ico files">' + ic("folder", 18) + '</span><span class="tool-text"><span class="tool-title">文件管理</span><span class="tool-desc">浏览项目目录，点击文件在右侧只读预览</span></span><span class="tool-arrow">' + ic("chevronRight", 15) + '</span></button>'
      + '<button type="button" class="tool-card" data-tool="browser"><span class="tool-ico browser">' + ic("globe", 18) + '</span><span class="tool-text"><span class="tool-title">浏览器</span><span class="tool-desc">在侧栏内打开网页，交给 AI 搜索与验证</span></span><span class="tool-arrow">' + ic("chevronRight", 15) + '</span></button>'
      + '</div>'
      + '<div class="aux-note">' + ic("lock", 11) + '只读访问，不会修改项目文件</div>'
      + '<div class="aux-inherit">沿用 AI 工作台辅助栏（UI-CR195 工具卡片页）</div>'
      + '</div></div></aside>';
  }

  /* ---------------- 项目 AI 工作台视图（验证会话历史互通） ---------------- */
  function renderProject() {
    const project = projectById(state.projectView);
    const all = activeSessions(project.id);
    const raw = state.projectSearch.trim();
    const q = raw.toLowerCase();
    const list = q ? all.filter((s) => s.title.toLowerCase().includes(q)) : all;
    const sess = displaySession();
    const conv = sess ? renderConversation(sess) : renderProjectConvEmpty(project);
    const rows = list.length ? list.map((s) => {
      const running = s.status === "running";
      const active = state.selected === s.id;
      const draft = s.status === "draft";
      const meta = running ? '<span class="run-tag">正在执行 · ' + esc(s.dur) + '</span>' : draft ? "草稿 · 刚刚" : esc(s.updated + " · " + s.tokens + " · " + s.dur);
      // CR-202 / BUG-069：项目历史同样只在未读且非当前选中时显示状态点（运行中优先旋转标记），已读不留灰点。
      const unread = String(s.unread || "").toLowerCase();
      const unreadCls = running || active || !unread || unread === "none" ? ""
        : ["success", "green", "done"].includes(unread) ? "ok"
        : ["failed", "failure", "error", "red"].includes(unread) ? "fail"
        : "warn";
      const unreadLabel = unreadCls === "ok" ? "未读 · 成功" : unreadCls === "fail" ? "未读 · 失败" : unreadCls === "warn" ? "待处理" : "";
      return '<div class="hist-item' + (active ? " active" : "") + '" role="button" tabindex="0" data-session="' + s.id + '"' + (active ? ' aria-current="true"' : "") + ' aria-label="' + esc(s.title) + '">'
        + (running ? '<span class="hist-dot run" role="status" aria-label="运行中" title="运行中"></span>' : unreadCls ? '<span class="hist-dot ' + unreadCls + '" role="img" aria-label="' + unreadLabel + '" title="' + unreadLabel + '" data-hist-unread></span>' : '')
        + '<div class="hist-title">' + esc(s.title) + '</div><div class="hist-meta">' + meta + '</div></div>';
    }).join("") : '<div class="hist-empty">' + (q ? '没有匹配「' + esc(raw) + '」的会话，试试更短的关键词。' : '该项目还没有会话，点击右上角 + 新建会话。') + '</div>';
    return topbarHTML()
      + '<div class="project-tabs" role="tablist" aria-label="项目页签">'
      + '<button type="button" class="ptab active" role="tab" aria-selected="true">' + ic("monitor", 15) + '工作台</button>'
      + ['需求', '设计', '任务', '编码'].map((label) => '<button type="button" class="ptab" role="tab" aria-selected="false" data-act="project-tab-stub">' + label + '</button>').join('')
      + '<span class="share-pill">' + ic("users", 12) + '项目级共享</span></div>'
      + '<div class="project-body"><div class="wb-shell">'
      + '<aside class="wb-hist" aria-label="会话历史">'
      + '<div class="hist-head"><span class="hist-ico">' + ic("history", 15) + '</span><b>会话历史</b><span class="hist-count" title="已加载 / 全部">' + all.length + ' / ' + all.length + '</span><span class="spacer"></span><button type="button" class="icon-btn" data-act="new-session" data-project="' + project.id + '" title="新会话" aria-label="新会话">' + ic("plus", 15) + '</button></div>'
      + '<div class="hist-search">' + ic("search", 13) + '<input id="histSearch" type="search" autocomplete="off" spellcheck="false" placeholder="搜索本项目会话标题" aria-label="搜索本项目会话标题" value="' + esc(state.projectSearch) + '"></div>'
      + '<div class="hist-list" id="histScroll" data-scrollbar>' + rows + '</div>'
      + '</aside>'
      + conv
      + (state.auxOpen ? renderAux() : '')
      + '</div></div>';
  }

  /* ---------------- 设置中心：归档会话 ---------------- */
  const SET_TABS = [
    { id: "general", label: "通用", icon: "settings" },
    { id: "archive", label: "归档会话", icon: "archive" },
    { id: "models", label: "模型管理", icon: "cpu" },
    { id: "routes", label: "模型路由", icon: "layers" },
    { id: "probe", label: "模型检测", icon: "shield" },
    { id: "sdk", label: "SDK 与 CLI", icon: "terminal" },
    { id: "abilities", label: "能力管理", icon: "layers" },
    { id: "plugins", label: "插件", icon: "puzzle" }
  ];

  const ARCH_PAGE = 20;

  function archGroupKey(projectId) { return projectId || "__none__"; }
  function archProjectName(key) { return key === "__none__" ? "未归属项目" : projectById(key).name; }

  function archVisibleGroups() {
    const raw = state.archSearch.trim();
    const kw = raw.toLowerCase();
    const allGroups = archivedGroups();
    const withMatch = allGroups.map((g) => {
      const items = kw ? g.items.filter((s) => s.title.toLowerCase().includes(kw)) : g.items;
      return { project: g.project, key: archGroupKey(g.project.id), total: g.items.length, items };
    }).filter((g) => !kw || g.items.length > 0);
    const visible = state.archProject ? withMatch.filter((g) => g.key === state.archProject) : withMatch;
    return { raw: raw, kw: kw, totalAll: archivedSessions().length, visible: visible, matched: visible.reduce((n, g) => n + g.items.length, 0) };
  }

  function resetArchLazy(autoExpand) {
    state.archExpanded = {};
    state.archLoaded = {};
    state.archLoading = {};
    if (!autoExpand) return;
    const info = archVisibleGroups();
    if (!(state.archProject || info.kw)) return;
    for (const g of info.visible) {
      state.archExpanded[g.key] = true;
      loadArchGroup(g.key, g.items, false);
    }
  }

  function loadArchGroup(key, items, append) {
    if (state.archLoading[key]) return;
    const current = state.archLoaded[key] || 0;
    if (!append && current > 0) return;
    const target = Math.min(items.length, (append ? current : 0) + ARCH_PAGE);
    state.archLoading[key] = true;
    render();
    setTimeout(() => {
      state.archLoading[key] = false;
      state.archLoaded[key] = target;
      render();
    }, 180);
  }

  function toggleArchGroup(key) {
    if (state.archExpanded[key]) {
      state.archExpanded[key] = false;
      delete state.archLoaded[key];
      delete state.archLoading[key];
      state.rowMenu = null;
      render();
      return;
    }
    state.archExpanded[key] = true;
    const info = archVisibleGroups();
    const g = info.visible.find((x) => x.key === key);
    if (g) loadArchGroup(key, g.items, false); else render();
  }

  function refreshArchLazy() {
    const prev = state.archExpanded;
    state.archLoaded = {};
    state.archLoading = {};
    const info = archVisibleGroups();
    const next = {};
    for (const g of info.visible) if (prev[g.key] || state.archProject || info.kw) next[g.key] = true;
    state.archExpanded = next;
    let kicked = false;
    for (const g of info.visible) if (next[g.key]) { loadArchGroup(g.key, g.items, false); kicked = true; }
    if (!kicked) render();
  }

  function loadMoreArchived(key) {
    const info = archVisibleGroups();
    const g = info.visible.find((x) => x.key === key);
    if (g) loadArchGroup(key, g.items, true);
  }

  function archRowHTML(s) {
    return '<div class="arch-row" role="button" tabindex="0" data-arch-id="' + s.id + '" aria-label="查看归档会话：' + esc(s.title) + '">'
      + '<div class="arch-row-main"><div class="arch-row-title">' + esc(s.title) + '</div><div class="arch-row-meta">归档于 ' + esc(s.archivedAt) + ' · 最后更新 ' + esc(s.updated) + ' · ' + messagesCount(s) + ' 条消息</div></div>'
      + '<div class="arch-row-actions">'
      + '<button type="button" class="arch-restore" data-act="open-archived" data-session="' + s.id + '" title="查看归档会话（只读）" aria-label="查看归档会话：' + esc(s.title) + '">' + ic("eye", 12) + '查看</button>'
      + '<button type="button" class="arch-restore" data-act="restore-archived" data-session="' + s.id + '" title="恢复到原项目历史" aria-label="恢复会话：' + esc(s.title) + '">' + ic("undo", 12) + '恢复</button>'
      + '<button type="button" class="icon-btn danger" data-act="ask-delete-archived" data-session="' + s.id + '" title="永久删除" aria-label="永久删除归档会话：' + esc(s.title) + '">' + ic("trash", 13) + '</button>'
      + '</div></div>';
  }

  function archDetailHTML() {
    if (!state.archViewing) return "";
    const s = sessionById(state.archViewing);
    if (!s || !s.archivedAt) return "";
    const p = projectById(s.projectId);
    const entries = s.transcript && s.transcript.length ? s.transcript : [{ role: "user", text: s.title }, { role: "ai", text: "（此合成夹具未提供完整历史消息，仅用于演示归档条目的只读查看。）" }];
    const body = entries.map((m) => m.role === "user"
      ? '<div class="msg-user">' + esc(m.text) + '</div>'
      : '<div class="msg-ai">' + String(m.text).split(/\n{2,}/).map((par) => '<p>' + esc(par).replace(/\n/g, "<br>") + '</p>').join("") + '</div>').join("");
    return '<div class="arch-modal-mask"><div class="arch-modal" role="dialog" aria-modal="true" aria-labelledby="archModalTitle">'
      + '<header class="arch-modal-head"><div class="arch-modal-info">'
      + '<div class="arch-v-title-row"><span class="arch-badge">已归档</span><b id="archModalTitle">' + esc(s.title) + '</b></div>'
      + '<div class="arch-v-sub"><span>' + esc(p.name) + '</span><span class="sep">·</span><span>归档于 ' + esc(s.archivedAt) + '</span><span class="sep">·</span><span>最后更新 ' + esc(s.updated) + '</span><span class="sep">·</span><span>' + messagesCount(s) + ' 条消息</span></div>'
      + '</div><div class="arch-modal-actions"><button type="button" class="btn primary sm" data-act="restore-archived" data-session="' + s.id + '">' + ic("undo", 13) + '恢复会话</button><button type="button" class="icon-btn arch-modal-close" data-act="close-archived" aria-label="关闭归档会话查看" title="关闭">' + ic("x", 15) + '</button></div></header>'
      + '<div class="arch-v-scroll" id="archViewerScroll" data-scrollbar>'
      + '<div class="arch-note">' + ic("lock", 12) + '归档会话仅供只读查看；恢复后将回到「' + esc(p.name) + '」的会话历史，可继续对话。本页消息为合成演示夹具。</div>'
      + '<div class="turn"><div class="time-sep">历史对话（只读）</div>' + body + '</div>'
      + '</div></div></div>';
  }

  function archivePageHTML() {
    const info = archVisibleGroups();
    if (info.totalAll === 0) {
      return '<div class="arch-page"><div class="arch-empty"><span class="arch-empty-ico">' + ic("archive", 22) + '</span><b>还没有归档的会话</b><p>在工作区的会话列表中点击「归档会话」，会话会移到此处并按项目分组保存。</p></div></div>';
    }
    const selectedProject = state.archProject ? archProjectName(state.archProject) : "";
    const summaryText = info.kw
      ? '搜索「' + info.raw + '」· 找到 ' + info.matched + ' 条归档会话'
      : '共 ' + info.matched + ' 条已归档会话 · ' + info.visible.length + ' 个项目';
    const selectHtml = '<select id="archProject" class="arch-select" aria-label="按项目筛选归档会话">'
      + '<option value="">全部项目</option>'
      + PROJECT_FIXTURES.map((p) => '<option value="' + p.id + '"' + (state.archProject === p.id ? ' selected' : '') + '>' + esc(p.name) + '</option>').join("")
      + '</select>';
    const searchHtml = '<div class="arch-search">' + ic("search", 13) + '<input id="archSearch" type="search" autocomplete="off" spellcheck="false" placeholder="搜索归档会话名称" aria-label="搜索归档会话名称" value="' + esc(state.archSearch) + '">' + (state.archSearch ? '<button type="button" class="search-clear" data-act="clear-arch-search" aria-label="清空搜索" title="清空搜索">' + ic("x", 11) + '</button>' : '') + '</div>';
    let body;
    if (info.visible.length === 0) {
      if (info.kw) {
        body = '<div class="arch-empty"><span class="arch-empty-ico">' + ic("search", 22) + '</span><b>没有匹配「' + esc(info.raw) + '」的归档会话</b><p>试试更短的关键词，或清空搜索查看全部归档记录。</p><button type="button" class="btn sm" data-act="clear-arch-search">清空搜索</button></div>';
      } else {
        body = '<div class="arch-empty"><span class="arch-empty-ico">' + ic("archive", 22) + '</span><b>「' + esc(selectedProject) + '」暂无归档会话</b><p>可选择其他项目，或切换为「全部项目」查看。</p><button type="button" class="btn sm" data-act="clear-arch-project">查看全部项目</button></div>';
      }
    } else {
      body = info.visible.map((g) => {
        const p = g.project;
        const inWs = state.workspace.includes(p.id);
        const key = g.key;
        const expanded = Boolean(state.archExpanded[key]);
        const loading = Boolean(state.archLoading[key]);
        const loaded = Math.min(g.items.length, state.archLoaded[key] || 0);
        const more = g.items.length - loaded;
        return '<section class="arch-group" data-arch-project="' + p.id + '" data-arch-key="' + key + '" aria-label="' + esc(p.name) + ' 的归档会话">'
          + '<button type="button" class="arch-group-head" data-act="toggle-arch-group" data-group-key="' + key + '" aria-expanded="' + (expanded ? "true" : "false") + '" aria-controls="arch-group-' + key + '">'
          + '<span class="arch-group-chev">' + ic("chevronRight", 12) + '</span><span class="arch-group-ico">' + ic("folder", 12) + '</span><span class="arch-group-name">' + esc(p.name) + '</span>' + (inWs ? '' : '<span class="tag">未加入工作区</span>') + '<span class="arch-group-count" title="' + g.items.length + ' 条已归档">' + g.items.length + '</span>'
          + '</button>'
          + '<div class="arch-group-body" id="arch-group-' + key + '"' + (expanded ? '' : ' hidden') + '>'
          + (expanded && loading && loaded === 0 ? '<div class="arch-loading" role="status"><span class="spin" aria-hidden="true"></span>正在加载归档记录…</div>' : '')
          + (expanded ? g.items.slice(0, loaded).map((s) => archRowHTML(s)).join("") : '')
          + (expanded && !loading && more > 0 ? '<button type="button" class="arch-load-more" data-act="load-more-archived" data-group-key="' + key + '">' + ic("chevronDown", 11) + '加载更多 · 还有 ' + more + ' 条</button>' : '')
          + (expanded && loading && loaded > 0 ? '<div class="arch-loading" role="status"><span class="spin" aria-hidden="true"></span>正在加载更多…</div>' : '')
          + '</div>'
          + '</section>';
      }).join("");
    }
    return '<div class="arch-page"><div class="arch-toolbar">' + selectHtml + searchHtml + '<span class="arch-summary" role="status">' + esc(summaryText) + '</span></div><div class="arch-list-scroll" id="archListScroll" data-scrollbar>' + body + '</div></div>';
  }
  function renderSettings() {
    if (!state.settingsOpen) return "";
    const tab = SET_TABS.find((t) => t.id === state.settingsTab) || SET_TABS[1];
    const tabsHtml = SET_TABS.map((t) => '<button type="button" class="set-nav-btn' + (t.id === tab.id ? " active" : "") + '" data-act="set-tab" data-tab="' + t.id + '"' + (t.id === tab.id ? ' aria-current="page"' : "") + '><span class="nav-ico">' + ic(t.icon, 15) + '</span><span>' + t.label + '</span></button>').join("");
    const content = tab.id === "archive"
      ? archivePageHTML()
      : '<div class="set-stub"><span class="ws-empty-ico">' + ic(tab.icon, 22) + '</span><b>' + tab.label + '</b><p>该设置分类沿用现有设置中心（本稿不改动）。本稿只新增并演示「归档会话」分类。</p><button type="button" class="btn sm" data-act="set-tab" data-tab="archive">返回归档会话</button></div>';
    const sub = tab.id === "archive" ? "已归档的会话不会出现在项目与工作区的历史记录中；可在此按项目搜索、查看、恢复或永久删除。" : "沿用现有设置页（设计演示未改动）。";
    return '<div class="settings-mask"><div class="set-modal" role="dialog" aria-modal="true" aria-label="设置与账户">'
      + '<div class="set-shell">'
      + '<nav class="set-nav" aria-label="设置分类"><div class="set-user"><span class="mnav-avatar" aria-hidden="true">林</span><div><b>林知夏</b><small>lin.zhixia@example.com</small></div></div><div class="set-nav-list">' + tabsHtml + '</div></nav>'
      + '<section class="set-body"><div class="set-head"><h2>' + tab.label + '</h2><span class="set-sub">' + sub + '</span></div>'
      + '<button type="button" class="set-close" data-act="close-settings" aria-label="关闭设置" title="关闭设置">' + ic("x", 17) + '</button>'
      + content
      + '</section></div></div></div>' + (state.archViewing ? archDetailHTML() : '');
  }

  /* ---------------- 弹窗：添加项目 / 移除项目 / 删除会话 ---------------- */
  function renderModal() {
    const m = state.modal;
    if (!m) return "";
    if (m.type === "add-project") {
      const avail = PROJECT_FIXTURES.filter((p) => !state.workspace.includes(p.id));
      const rows = avail.map((p) => {
        const count = activeSessions(p.id).length;
        const checked = m.selected.includes(p.id);
        return '<label class="add-row"><input type="checkbox" data-add-project="' + p.id + '"' + (checked ? " checked" : "") + '><span class="add-ico">' + ic("folder", 14) + '</span><span class="add-main"><b>' + esc(p.name) + '</b><small>' + esc(p.path) + '</small></span><span class="add-count">' + count + ' 个会话</span></label>';
      }).join("");
      return '<div class="modal-mask"><div class="modal" role="dialog" aria-modal="true" aria-labelledby="modalTitle">'
        + '<div class="modal-head"><span class="modal-ico primary">' + ic("folderPlus", 15) + '</span><h3 id="modalTitle">添加项目到工作区</h3><button type="button" class="modal-x" data-act="close-modal" aria-label="关闭" title="关闭">' + ic("x", 14) + '</button></div>'
        + '<p class="add-desc">选择要加入工作区左侧树的项目。添加只改变工作区的展示列表，不会移动、复制或删除任何项目和会话记录。</p>'
        + (avail.length ? '<div class="add-list" id="addListScroll" data-scrollbar>' + rows + '</div>' : '<div class="add-empty">所有项目都已加入工作区。</div>')
        + '<div class="modal-foot"><button type="button" class="btn" data-act="close-modal">取消</button><button type="button" class="btn primary" data-act="confirm-add"' + (m.selected.length ? "" : " disabled") + '>' + (m.selected.length ? "添加（" + m.selected.length + "）" : "添加") + '</button></div>'
        + '</div></div>';
    }
    if (m.type === "new-project") {
      return '<div class="modal-mask"><div class="modal proj-modal" role="dialog" aria-modal="true" aria-labelledby="modalTitle">'
        + '<div class="modal-head"><span class="modal-ico primary">' + ic("folderPlus", 15) + '</span><h3 id="modalTitle">新建项目</h3><button type="button" class="modal-x" data-act="close-modal" aria-label="关闭" title="关闭">' + ic("x", 14) + '</button></div>'
        + '<div class="np-note">' + ic("info", 12) + '<span>沿用项目管理「新建项目」表单：创建成功后项目会出现在「项目管理」中，并自动加入当前工作区。</span></div>'
        + '<div class="proj-form-grid">'
        + '<div class="np-field"><label for="npName">项目名称</label><div class="np-name-row"><span class="np-tile" aria-hidden="true">' + ic("folder", 17) + '</span><input class="np-input" id="npName" data-np="name" value="' + esc(m.name) + '" maxlength="80" placeholder="例如：活动签到" autocomplete="off"></div></div>'
        + '<div class="form-two">'
        + '<div class="np-field"><label for="npId">项目标识（可选）</label><input class="np-input" id="npId" data-np="projectId" value="' + esc(m.projectId) + '" maxlength="64" placeholder="留空则自动生成" autocomplete="off"><span class="np-hint">1～64 位字母、数字、- 或 _，字母或数字开头；创建后不可修改。</span></div>'
        + '<div class="np-field"><label for="npKind">类型</label><select class="np-select" id="npKind" data-np="kind"><option value="code"' + (m.kind === "code" ? " selected" : "") + '>编码项目</option><option value="work"' + (m.kind === "work" ? " selected" : "") + '>办公项目</option></select></div>'
        + '</div>'
        + '<div class="np-field"><label for="npOwner">负责人</label><input class="np-input" id="npOwner" data-np="owner" value="' + esc(m.owner) + '" placeholder="填写负责人" autocomplete="off"></div>'
        + '<div class="np-field"><label for="npDescription">项目描述</label><textarea class="np-textarea" id="npDescription" data-np="description" rows="3" placeholder="一句话说明项目目标">' + esc(m.description) + '</textarea></div>'
        + '<div class="np-field"><label for="npTags">项目标签</label><input class="np-input" id="npTags" data-np="tags" value="' + esc(m.tags) + '" placeholder="核心、研究" autocomplete="off"><span class="np-hint">用顿号或逗号分隔，例如：核心、基础设施、研究</span></div>'
        + '<div class="np-field"><label for="npRoot">本地目录</label><div class="np-row"><input class="np-input mono" id="npRoot" data-np="rootUri" value="' + esc(m.rootUri) + '" placeholder="尚未选择" readonly><button type="button" class="btn" data-act="browse-new-project">浏览…</button></div><span class="np-hint">从本机目录选择；取消选择后保留当前表单。设计原型以 D:/work/new-project 演示。</span></div>'
        + '</div>'
        + '<div class="modal-foot"><button type="button" class="btn" data-act="close-modal">取消</button><button type="button" class="btn primary" data-act="confirm-new-project">创建项目</button></div>'
        + '</div></div>';
    }
    if (m.type === "remove-project") {
      const p = projectById(m.projectId);
      const active = activeSessions(p.id);
      const running = active.filter((s) => s.status === "running");
      return '<div class="modal-mask"><div class="modal" role="dialog" aria-modal="true" aria-labelledby="modalTitle">'
        + '<div class="modal-head"><span class="modal-ico warn">' + ic("briefcase", 15) + '</span><h3 id="modalTitle">从工作区移除「' + esc(p.name) + '」？</h3><button type="button" class="modal-x" data-act="close-modal" aria-label="关闭" title="关闭">' + ic("x", 14) + '</button></div>'
        + '<p>只是把 <b>「' + esc(p.name) + '」</b>从左侧工作区列表移出。<b>项目和它的 ' + active.length + ' 条会话记录都会保留</b>，可随时通过「添加项目」重新加入。<b>项目管理中的项目不会被删除，会话记录也不做任何处理</b>；如需真正删除项目，请在「项目管理」中操作。</p>'
        + (running.length ? '<div class="warn-box">' + ic("info", 13) + '<span>该项目有 ' + running.length + ' 个正在执行的会话（' + running.map((s) => "「" + esc(s.title) + "」").join("、") + '）。移除后会话继续执行、不会被中断，可稍后在项目的 AI 工作台中查看。</span></div>' : '')
        + '<div class="modal-foot"><button type="button" class="btn" data-act="close-modal">取消</button><button type="button" class="btn danger-line" data-act="confirm-remove">从工作区移除</button></div>'
        + '</div></div>';
    }
    if (m.type === "delete-session") {
      const s = sessionById(m.sessionId);
      if (!s) return "";
      return '<div class="modal-mask"><div class="modal" role="dialog" aria-modal="true" aria-labelledby="modalTitle">'
        + '<div class="modal-head"><span class="modal-ico danger">' + ic("trash", 15) + '</span><h3 id="modalTitle">删除会话？</h3><button type="button" class="modal-x" data-act="close-modal" aria-label="关闭" title="关闭">' + ic("x", 14) + '</button></div>'
        + '<p>将永久删除会话 <b>「' + esc(s.title) + '」</b> 及其全部消息，<b>无法恢复</b>。不会删除项目或其他会话；项目和项目的 AI 工作台历史中都会同步移除。</p>'
        + '<div class="hint-line">' + ic("info", 12) + '<span>只想从历史记录里隐藏？可在会话行改用「归档会话」，之后可在「设置 → 归档会话」中查看或恢复。</span></div>'
        + '<div class="modal-foot"><button type="button" class="btn" data-act="close-modal">取消</button><button type="button" class="btn danger" data-act="confirm-delete-session" data-session="' + s.id + '">删除会话</button></div>'
        + '</div></div>';
    }
    if (m.type === "delete-archived") {
      const s = sessionById(m.sessionId);
      if (!s) return "";
      return '<div class="modal-mask"><div class="modal" role="dialog" aria-modal="true" aria-labelledby="modalTitle">'
        + '<div class="modal-head"><span class="modal-ico danger">' + ic("trash", 15) + '</span><h3 id="modalTitle">永久删除归档会话？</h3><button type="button" class="modal-x" data-act="close-modal" aria-label="关闭" title="关闭">' + ic("x", 14) + '</button></div>'
        + '<p>将永久删除归档会话 <b>「' + esc(s.title) + '」</b> 及其全部消息，<b>无法恢复</b>。不会影响项目和其他会话。</p>'
        + '<div class="modal-foot"><button type="button" class="btn" data-act="close-modal">取消</button><button type="button" class="btn danger" data-act="confirm-delete-archived" data-session="' + s.id + '">永久删除</button></div>'
        + '</div></div>';
    }
    return "";
  }

  /* ---------------- 状态变更动作 ---------------- */
  function selectNextAfterRemoval(removed) {
    const remain = activeSessions(removed.projectId);
    state.selected = remain.length ? remain[0].id : null;
    state._resetConvScroll = true;
  }
  function selectSession(id) {
    const s = sessionById(id);
    if (!s) return;
    if (s.unread) s.unread = "";
    state.selected = id;
    state.menuProject = null;
    state.rowMenu = null;
    state.renameId = null;
    state.renameValue = "";
    state.mobileView = "conv";
    state._resetConvScroll = true;
    render();
  }
  function openProjectView(projectId) {
    state.projectView = projectId;
    state.menuProject = null;
    state.projectSearch = "";
    const cur = displaySession();
    if (!cur || cur.projectId !== projectId) {
      const first = activeSessions(projectId)[0];
      state.selected = first ? first.id : null;
    }
    state.auxOpen = false;
    state.mobileView = "conv";
    state._resetConvScroll = true;
    render();
  }
  function createSession(projectId) {
    const p = projectById(projectId);
    const id = "new-" + (++newSeq);
    sessions.unshift({ id: id, projectId: projectId, title: "新会话", archivedAt: null, status: "draft", updated: "刚刚", tokens: "—", dur: "—" });
    state.collapsed.delete(projectId);
    state.selected = id;
    state.menuProject = null;
    state.mobileView = "conv";
    state._resetConvScroll = true;
    render();
    showToast(p.isDefault ? "已在「默认项目」新建临时会话（草稿），文件存放在 data/default-project" : "已在「" + p.name + "」新建会话（草稿），同时出现在项目 AI 工作台的历史中");
  }
  function archiveSession(id) {
    const s = sessionById(id);
    if (!s || s.archivedAt) return;
    if (s.status === "running") { showToast("会话正在执行，停止后才能归档"); return; }
    s.archivedAt = "刚刚";
    if (state.selected === id) selectNextAfterRemoval(s);
    state.menuProject = null;
    render();
    showToast("已归档会话「" + s.title + "」", {
      label: "撤销",
      onClick: function () {
        s.archivedAt = null;
        state.selected = id;
        state._resetConvScroll = true;
        render();
        showToast("已撤销归档，会话回到原位置");
      }
    });
  }
  function restoreArchivedSession(id) {
    const s = sessionById(id);
    if (!s || !s.archivedAt) return;
    s.archivedAt = null;
    if (state.archViewing === id) state.archViewing = null;
    if (state.workspace.includes(s.projectId) || state.projectView === s.projectId) {
      state.selected = id;
      state._resetConvScroll = true;
    }
    state.rowMenu = null;
    if (state.settingsOpen) refreshArchLazy();
    render();
    showToast("已恢复会话「" + s.title + "」到「" + projectById(s.projectId).name + "」的历史中");
  }
  function createProjectFromForm() {
    const m = state.modal;
    if (!m || m.type !== "new-project") return;
    const name = String(m.name || "").trim();
    if (!name) { showToast("项目名称不能为空", "warn"); return; }
    const rootUri = String(m.rootUri || "").trim();
    if (!rootUri) { showToast("必须选择项目目录", "warn"); return; }
    const idRaw = String(m.projectId || "").trim();
    if (idRaw && !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(idRaw)) { showToast("项目标识格式不正确：1～64 位字母、数字、- 或 _，字母或数字开头", "warn"); return; }
    if (PROJECT_FIXTURES.some((p) => p.name.toLowerCase() === name.toLowerCase())) { showToast("项目名称已存在", "warn"); return; }
    const id = idRaw || ("proj-new-" + (++projectSeq));
    if (PROJECT_FIXTURES.some((p) => p.id === id)) { showToast("项目标识已存在", "warn"); return; }
    PROJECT_FIXTURES.push({ id: id, name: name, path: rootUri, inWorkspace: true });
    if (!state.workspace.includes(id)) state.workspace.push(id);
    state.collapsed.delete(id);
    state.addMenu = false;
    state.modal = null;
    state._scrollToProject = id;
    render();
    showToast("已创建项目「" + name + "」并加入工作区，项目管理已同步出现");
  }
  function confirmAddProjects() {
    const m = state.modal;
    if (!m || m.type !== "add-project") return;
    const ids = m.selected.slice();
    if (!ids.length) return;
    for (const id of ids) {
      if (!state.workspace.includes(id)) state.workspace.push(id);
      state.collapsed.delete(id);
    }
    state.modal = null;
    const cur = sessionById(state.selected);
    if (!cur || !state.workspace.includes(cur.projectId)) {
      for (const id of ids) {
        const list = activeSessions(id);
        if (list.length) { state.selected = list[0].id; state._resetConvScroll = true; break; }
      }
    }
    render();
    showToast("已添加 " + ids.length + " 个项目到工作区");
  }
  function removeProjectFromWorkspace(projectId) {
    if (projectId === DEFAULT_PROJECT.id) { state.modal = null; state.menuProject = null; render(); showToast("默认项目固定在工作区，不能移除", "warn"); return; }
    const p = projectById(projectId);
    state.workspace = state.workspace.filter((x) => x !== projectId);
    state.modal = null;
    state.menuProject = null;
    render();
    showToast("已从工作区移除「" + p.name + "」，项目和会话记录不受影响");
  }
  function deleteSession(id) {
    const idx = sessions.findIndex((s) => s.id === id);
    if (idx < 0) return;
    const removed = sessions[idx];
    sessions.splice(idx, 1);
    if (state.selected === id) selectNextAfterRemoval(removed);
    state.modal = null;
    render();
    showToast("已删除会话「" + removed.title + "」");
  }
  function deleteArchivedSession(id) {
    const idx = sessions.findIndex((s) => s.id === id);
    if (idx < 0) return;
    const removed = sessions[idx];
    sessions.splice(idx, 1);
    if (state.archViewing === id) state.archViewing = null;
    if (state.selected === id) selectNextAfterRemoval(removed);
    state.modal = null;
    state.rowMenu = null;
    if (state.settingsOpen) refreshArchLazy();
    render();
    showToast("已永久删除归档会话「" + removed.title + "」");
  }

  function forkSession(id) {
    const s = sessionById(id);
    if (!s) return;
    if (s.status === "running") { showToast("会话正在执行，结束或停止后再分叉"); return; }
    const nid = "fork-" + (++newSeq);
    const clone = { ...s, id: nid, title: "分叉 · " + (s.title || "未命名会话"), pinnedAt: 0, archivedAt: null, updated: "刚刚", tokens: "—", dur: "—", status: s.status === "draft" ? "draft" : "done" };
    sessions.unshift(clone);
    state.rowMenu = null;
    state.collapsed.delete(s.projectId);
    state.selected = nid;
    state.mobileView = "conv";
    state._resetConvScroll = true;
    render();
    showToast("已分叉会话，上下文已保留");
  }
  function pinSession(id) {
    const s = sessionById(id);
    if (!s) return;
    s.pinnedAt = s.pinnedAt ? 0 : 1;
    state.rowMenu = null;
    render();
    showToast(s.pinnedAt ? "已置顶会话" : "已取消置顶");
  }
  function commitRename() {
    const id = state.renameId;
    const s = id ? sessionById(id) : null;
    const next = String(state.renameValue || "").trim();
    if (!s) { state.renameId = null; render(); return; }
    if (!next) { showToast("标题不能为空", "warn"); return; }
    s.title = next;
    state.renameId = null;
    state.renameValue = "";
    render();
    showToast("已重命名");
  }
  function handleAct(act, el) {
    const data = el.dataset;
    switch (act) {
      case "toggle-theme": state.theme = state.theme === "dark" ? "light" : "dark"; render(); break;
      case "toggle-nav": state.navMode = state.navMode === "normal" ? "narrow" : "normal"; render(); break;
      case "nav-page":
        state.page = data.page; state.projectView = null; state.menuProject = null; state.addMenu = false;
        if (data.page === "workspace") state.mobileView = state.mobileView || "tree";
        render(); break;
      case "toggle-project":
        if (state.collapsed.has(data.project)) state.collapsed.delete(data.project); else state.collapsed.add(data.project);
        render(); break;
      case "project-menu": state.addMenu = false; state.menuProject = state.menuProject === data.project ? null : data.project; render(); break;
      case "new-session": createSession(data.project); break;
      case "open-project": openProjectView(data.project); break;
      case "ask-remove-project": state.modal = { type: "remove-project", projectId: data.project }; state.menuProject = null; render(); break;
      case "open-add-project": state.addMenu = !state.addMenu; state.menuProject = null; state.rowMenu = null; state.renameId = null; render(); break;
      case "choose-existing-project": state.addMenu = false; state.modal = { type: "add-project", selected: [] }; render(); break;
      case "choose-new-project": state.addMenu = false; state.modal = { type: "new-project", name: "", projectId: "", kind: "code", owner: "", description: "", tags: "", rootUri: "" }; render(); break;
      case "browse-new-project": if (state.modal && state.modal.type === "new-project") { state.modal.rootUri = "D:/work/new-project"; render(); } break;
      case "confirm-new-project": createProjectFromForm(); break;
      case "close-modal": state.modal = null; render(); break;
      case "confirm-add": confirmAddProjects(); break;
      case "confirm-remove": removeProjectFromWorkspace(state.modal.projectId); break;
      case "toggle-more": state.expandedMore.add(data.project); render(); break;
      case "toggle-less": state.expandedMore.delete(data.project); render(); break;
      case "clear-search": state.search = ""; state._resetTreeScroll = true; render(); break;
      case "row-menu": state.addMenu = false; state.renameId = null; state.rowMenu = state.rowMenu === data.session ? null : data.session; render(); break;
      case "copy-id": { const s = sessionById(data.session); state.rowMenu = null; render(); if (s) showToast("已复制会话 ID：" + s.id); break; }
      case "fork-session": forkSession(data.session); break;
      case "pin-session": pinSession(data.session); break;
      case "rename-session": { const s = sessionById(data.session); state.rowMenu = null; if (s) { state.renameId = s.id; state.renameValue = s.title; } render(); break; }
      case "archive-session": archiveSession(data.session); break;
      case "ask-delete-session": state.rowMenu = null; state.modal = { type: "delete-session", sessionId: data.session }; render(); break;
      case "confirm-delete-session": deleteSession(data.session); break;
      case "open-settings":
        state.addMenu = false;
        state.settingsOpen = true; state.settingsTab = "archive";
        state.archSearch = ""; state.archProject = ""; state.archViewing = null;
        resetArchLazy(false);
        render(); break;
      case "open-archived": state.archViewing = data.session; render(); break;
      case "close-archived": state.archViewing = null; render(); break;
      case "toggle-arch-group": toggleArchGroup(data.groupKey); break;
      case "load-more-archived": loadMoreArchived(data.groupKey); break;
      case "clear-arch-project": state.archProject = ""; resetArchLazy(false); render(); break;
      case "clear-arch-search": state.archSearch = ""; state.archViewing = null; resetArchLazy(true); render(); break;
      case "close-settings": state.settingsOpen = false; state.archViewing = null; state.archSearch = ""; state.archProject = ""; resetArchLazy(false); render(); break;
      case "set-tab": state.settingsTab = data.tab; render(); break;
      case "restore-archived": restoreArchivedSession(data.session); break;
      case "ask-delete-archived": state.modal = { type: "delete-archived", sessionId: data.session }; render(); break;
      case "confirm-delete-archived": deleteArchivedSession(data.session); break;
      case "toggle-aux": state.auxOpen = !state.auxOpen; render(); break;
      case "close-aux": state.auxOpen = false; render(); break;
      case "mobile-back-tree": state.mobileView = "tree"; render(); break;
      case "go-home": state.projectView = null; state.page = "workspace"; state.projectSearch = ""; state.mobileView = "tree"; render(); break;
      case "project-tab-stub": showToast("本稿只演示项目「工作台」页签（设计演示）"); break;
      default: break;
    }
  }

  /* ---------------- 提示、滚动条与焦点 ---------------- */
  let toastTimer = 0;
  let toastAction = null;
  function showToast(msg, action) {
    const el = document.getElementById("toast");
    if (!el) return;
    el.innerHTML = '<span class="toast-msg">' + esc(msg) + '</span>' + (action ? '<button type="button" class="toast-act">' + esc(action.label) + '</button>' : "");
    el.classList.add("show");
    toastAction = action || null;
    if (action) {
      const btn = el.querySelector(".toast-act");
      if (btn) btn.addEventListener("click", function () {
        const a = toastAction; toastAction = null; el.classList.remove("show");
        if (a && a.onClick) a.onClick();
      });
    }
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.classList.remove("show"); toastAction = null; }, action ? 6000 : 2400);
  }

  const SCROLL_IDS = ["wsTreeScroll", "wsConvScroll", "histScroll", "archListScroll", "archViewerScroll", "addListScroll"];
  function captureScroll() {
    state._scroll = {};
    for (const id of SCROLL_IDS) { const el = document.getElementById(id); if (el) state._scroll[id] = el.scrollTop; }
  }
  function restoreScroll() {
    for (const id of SCROLL_IDS) { const el = document.getElementById(id); if (el && typeof state._scroll[id] === "number") el.scrollTop = state._scroll[id]; }
    if (state._resetConvScroll) { const el = document.getElementById("wsConvScroll"); if (el) el.scrollTop = 0; state._resetConvScroll = false; }
    if (state._resetTreeScroll) { const el = document.getElementById("wsTreeScroll"); if (el) el.scrollTop = 0; state._resetTreeScroll = false; }
  }
  function captureFocus() {
    const el = document.activeElement;
    if (el && el.id && (el.id === "wsSearch" || el.id === "histSearch" || el.id === "archSearch")) return { id: el.id, pos: typeof el.selectionStart === "number" ? el.selectionStart : String(el.value || "").length };
    return null;
  }
  function restoreFocus(f) {
    if (!f) return;
    const el = document.getElementById(f.id);
    if (el && typeof el.focus === "function") {
      el.focus({ preventScroll: true });
      try { el.setSelectionRange(f.pos, f.pos); } catch (e) { /* 忽略原型中的选区恢复失败 */ }
    }
  }
  function bindScrollbars(root) {
    root.querySelectorAll("[data-scrollbar]").forEach((el) => {
      if (el.dataset.sbBound) return;
      el.dataset.sbBound = "1";
      let timer = 0;
      el.addEventListener("scroll", () => {
        el.classList.add("scrollbar-active");
        clearTimeout(timer);
        timer = setTimeout(() => el.classList.remove("scrollbar-active"), 700);
      }, { passive: true });
    });
  }

  /* ---------------- 渲染入口 ---------------- */
  function render() {
    hideNavTip();
    const focus = captureFocus();
    captureScroll();
    document.documentElement.dataset.theme = state.theme;
    let html;
    if (state.projectView) {
      html = renderProject();
    } else {
      html = topbarHTML() + '<div class="nc-body">' + renderMnav() + '<main class="main">' + (state.page === "workspace" ? renderWorkspace() : renderStub(state.page)) + '</main></div>';
    }
    html += renderSettings() + renderModal();
    const app = document.getElementById("app");
    app.innerHTML = html;
    document.body.dataset.scene = state.scene;
    document.body.dataset.view = state.projectView ? "project" : "home";
    document.body.dataset.page = state.page;
    document.body.dataset.nav = state.navMode;
    document.body.dataset.aux = state.auxOpen ? "open" : "closed";
    bindScrollbars(app);
    restoreScroll();
    restoreFocus(focus);
    if (state._scrollToProject) {
      const target = document.querySelector('.ws-proj[data-project="' + state._scrollToProject + '"]');
      if (target && typeof target.scrollIntoView === "function") target.scrollIntoView({ block: "nearest" });
      state._scrollToProject = null;
    }
    if (state.rowMenu) {
      const menu = document.querySelector('.ws-sess[data-session="' + state.rowMenu + '"] .ws-row-menu');
      const scroller = document.querySelector('.ws-tree-scroll');
      if (menu && scroller) {
        const mr = menu.getBoundingClientRect();
        const cr = scroller.getBoundingClientRect();
        const row = menu.parentElement.getBoundingClientRect();
        if (mr.bottom > cr.bottom - 4 && row.top - mr.height >= cr.top) menu.classList.add('up');
      }
    }
    if (state.renameId) {
      const ren = document.getElementById("wsRenameInput");
      if (ren) {
        ren.focus({ preventScroll: true });
        const n = String(state.renameValue || "").length;
        try { ren.setSelectionRange(n, n); } catch (e) {}
        ren.addEventListener("blur", () => { if (state.renameId) commitRename(); });
      }
    }
  }

  /* ---------------- 事件 ---------------- */
  document.addEventListener("click", (e) => {
    const t = e.target instanceof Element ? e.target : null;
    if (!t) return;
    if (t.classList.contains("modal-mask")) { state.modal = null; render(); return; }
    if (t.classList.contains("arch-modal-mask")) { state.archViewing = null; render(); return; }
    if (t.classList.contains("settings-mask")) { state.settingsOpen = false; state.archViewing = null; state.archSearch = ""; state.archProject = ""; resetArchLazy(false); render(); return; }
    if (state.addMenu && !t.closest(".ws-add-wrap")) state.addMenu = false;
    const actEl = t.closest("[data-act]");
    if (actEl) { handleAct(actEl.dataset.act, actEl); return; }
    if (t.closest(".ws-rename-input") || t.closest(".ws-row-menu")) return;
    const toolEl = t.closest("[data-tool]");
    if (toolEl) { showToast((toolEl.dataset.tool === "files" ? "文件管理" : "浏览器") + "视图沿用 AI 工作台辅助栏（UI-CR195，设计演示不展开）"); return; }
    const archRow = t.closest(".arch-row[data-arch-id]");
    if (archRow) { state.archViewing = archRow.dataset.archId; render(); return; }
    const sessRow = t.closest(".ws-sess[data-session], .hist-item[data-session]");
    if (sessRow) { selectSession(sessRow.dataset.session); return; }
    if (state.menuProject) { state.menuProject = null; render(); return; }
    if (state.rowMenu) { state.rowMenu = null; render(); return; }
    if (state.addMenu) { state.addMenu = false; render(); }
  });

  document.addEventListener("input", (e) => {
    const t = e.target;
    if (!(t instanceof HTMLElement) || t.isComposing) return;
    if (t.id === "wsSearch") {
      state.search = t.value;
      state._resetTreeScroll = true;
      render();
    } else if (t.id === "histSearch") {
      state.projectSearch = t.value;
      render();
    } else if (t.id === "archSearch") {
      state.archSearch = t.value;
      state.archViewing = null;
      resetArchLazy(true);
      render();
    } else if (t.dataset && t.dataset.renameId) {
      state.renameValue = t.value;
    } else if (t.dataset && t.dataset.np && state.modal && state.modal.type === "new-project") {
      state.modal[t.dataset.np] = t.value;
    }
  });

  document.addEventListener("change", (e) => {
    const t = e.target;
    if (t instanceof HTMLElement && t.id === "archProject") { state.archProject = t.value; state.archViewing = null; resetArchLazy(true); render(); return; }
    if (t instanceof HTMLElement && t.dataset && t.dataset.np === "kind" && state.modal && state.modal.type === "new-project") { state.modal.kind = t.value; return; }
    if (!(t instanceof HTMLInputElement) || !t.matches("input[data-add-project]")) return;
    if (!state.modal || state.modal.type !== "add-project") return;
    const id = t.dataset.addProject;
    if (t.checked) { if (!state.modal.selected.includes(id)) state.modal.selected.push(id); }
    else state.modal.selected = state.modal.selected.filter((x) => x !== id);
    const btn = document.querySelector('[data-act="confirm-add"]');
    if (btn) {
      const n = state.modal.selected.length;
      btn.disabled = n === 0;
      btn.textContent = n ? "添加（" + n + "）" : "添加";
    }
  });

  document.addEventListener("keydown", (e) => {
    if (e.target instanceof Element && e.target.id === "wsRenameInput") {
      if (e.key === "Enter") { e.preventDefault(); commitRename(); return; }
      if (e.key === "Escape") { e.preventDefault(); state.renameId = null; state.renameValue = ""; render(); return; }
      return;
    }
    if (e.key === "Escape") {
      if (state.modal) { state.modal = null; render(); e.preventDefault(); return; }
      if (state.archViewing) { state.archViewing = null; render(); e.preventDefault(); return; }
      if (state.addMenu) { state.addMenu = false; render(); e.preventDefault(); return; }
      if (state.menuProject) { state.menuProject = null; render(); e.preventDefault(); return; }
      if (state.rowMenu) { state.rowMenu = null; render(); e.preventDefault(); return; }
      if (state.settingsOpen) { state.settingsOpen = false; state.archViewing = null; state.archSearch = ""; state.archProject = ""; resetArchLazy(false); render(); e.preventDefault(); return; }
      if (state.search) { state.search = ""; render(); e.preventDefault(); }
      return;
    }
    if ((e.key === "Enter" || e.key === " ") && e.target instanceof Element) {
      const row = e.target.closest(".arch-row[data-arch-id], .ws-sess[data-session], .hist-item[data-session]");
      if (row && e.target === row) {
        e.preventDefault();
        if (row.dataset.archId) { state.archViewing = row.dataset.archId; render(); }
        else if (row.dataset.session) selectSession(row.dataset.session);
      }
    }
  });

  let resizeRaf = 0;
  window.addEventListener("resize", () => {
    if (resizeRaf) return;
    resizeRaf = requestAnimationFrame(() => { resizeRaf = 0; render(); });
  });

  /* 极窄图标栏悬浮提示：自绘浮层，60ms 出现（与原型的鼠标操作同步验证）。 */
  let navTipTimer = 0;
  function hideNavTip() {
    if (navTipTimer) { clearTimeout(navTipTimer); navTipTimer = 0; }
    const el = document.getElementById("ncNavTip");
    if (el) el.remove();
  }
  document.addEventListener("mouseover", (e) => {
    const t = e.target instanceof Element ? e.target.closest(".mnav [data-nav-tip]") : null;
    if (!t) return;
    if (navTipTimer) clearTimeout(navTipTimer);
    navTipTimer = window.setTimeout(() => {
      navTipTimer = 0;
      const cur = document.querySelector(".mnav [data-nav-tip]:hover");
      if (!cur) return;
      let tip = document.getElementById("ncNavTip");
      if (!tip) { tip = document.createElement("div"); tip.id = "ncNavTip"; tip.className = "nc-nav-tip"; tip.setAttribute("role", "tooltip"); document.body.appendChild(tip); }
      const r = cur.getBoundingClientRect();
      const nav = cur.closest("#mainNav")?.getBoundingClientRect();
      tip.textContent = cur.dataset.navTip;
      tip.style.top = Math.round(r.top + r.height / 2) + "px";
      tip.style.left = Math.round(Math.max(r.right, nav ? nav.right : 0) + 10) + "px";
    }, 60);
  });
  document.addEventListener("mouseout", (e) => {
    const t = e.target instanceof Element ? e.target.closest(".mnav [data-nav-tip]") : null;
    if (t && !(e.relatedTarget instanceof Node && t.contains(e.relatedTarget))) hideNavTip();
  });

  applyScene();
  render();
})();
