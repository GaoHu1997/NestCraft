# WP-CR159-FEAT016：服务器机架遥测重设计与卡片宽高统一执行工作包

- 单特性执行身份：`projectId = NestCraft` · `featureId = FEAT-016`（唯一所属 Feature：[FEAT-016 主机列表与连接工作台](../Plan/Feature/FEAT-016-主机列表与连接工作台.md)）
- 关联需求与 Story：[CR-159](../PRD/CR-159-知识库与服务器管理差异化特色重设计.md) ／ [STORY-035 CR-159 增量（AC-CR159-SRV-01～05）](../Plan/Story/STORY-035-服务器管理正式实现.md#cr-159-服务器机架遥测特色重设计与宽高统一2026-12-17)
- 采用有效 UI 设计版本：[UI-CR159-SRV-v1](../UI/文档/UI-CR159-知识库与服务器管理差异化特色设计.md)
  - `docs/UI/workbench-v4/cr159-kb-servers.css`：`C236632D59D8D4E231419C25B1EEDE44B35C4B83B42907352011F348088AC747`
  - `docs/UI/workbench-v4/cr159-kb-servers.js`：`F5D68019AA5F0C2D3A8CD0E37FF03FC00EC441413BBBE7E657B1D685C3D7E3E0`
- 正式编码授权记录：
  - 时间：`2026-12-17`
  - 用户原话：「授权编码」
  - 本包允许修改的正式源码文件范围（严格收敛于 `FEAT-016` 服务器列表首页）：
    1. `src/modules/servers/HostList.tsx`（完整保留 `observeServerChanges` 导出签名、事件监听、删除确认与 `HostForm` 调用！）
    2. `src/modules/servers/servers.css`（仅修改顶部列表页 `.srv-page` / `.srv-head` / `.srv-cards` / `.srv-card` 及对应响应式规则，完整保留工作台 `.srv-wb` / `.srv-term` / `.srv-monitor` / `.srv-trust-dialog` 等其余所有样式！）
- 数据设计结论：**DB 不适用**——100% 复用现有 `ServerHost`（`id, name, host, port, username, authType, groupTag, connected, os, lastSeenAt, cpuPct, memPct, diskPct`）与 `hostVisual.ts` 工具函数，零后端与数据库改动。

## 1. 实现设计契约（严格照稿 `UI-CR159-SRV-v1`）

1. **顶栏与机群态势控制栏（`HostList.tsx`，严守 CR-075 精简文案原则）**：
   - 容器 `.srv-page.c159-srv-page`（带 `data-ui-version="UI-CR159-SRV-v1"`，`scrollbar-gutter: stable; padding: 24px 28px 44px; display: flex; flex-direction: column; gap: 16px`，直接子元素 `flex-shrink: 0`）。
   - 页头 `.srv-head.c159-srv-head`：左侧 `<h1>服务器管理</h1>`（不加冗余解释性长副标题，遵守 CR-075 §2.1 第 4 条），右侧主操作按钮 `<button className="btn primary" onClick={() => openForm(null)}><Icon name="plus" size={14} /> 添加主机</button>`（窄屏 `≤720px` 保持同行两端对齐）。
   - 机群控制栏 `.c159-srv-toolbar`（当 `hosts` 非空或正在筛选时展示；加载中/空主机也可保留简洁栏或仅在有主机时展示，建议当 `hosts && hosts.length > 0` 时展示完整分组与搜索栏，结构与设计稿一致）：
     - 左侧分组分段器 `.c159-kb-seg`（`role="group" aria-label="主机环境分组"`）：`全部`（`hosts.length`）+ 从 `hosts` 动态聚合的非空 `groupTag` 按钮（含对应台数徽章 `.c159-seg-n`；若当前选中的 `groupFilter` 因主机编辑/删除不再存在，自动回退到 `"all"`）。
     - 中部终端风搜索框 `.c159-search`：`<Icon name="search" size={14} />` + 受控输入框 `placeholder="搜索主机名、IP 端口或系统"`（匹配 `h.name`、`hostAddress(h)`、`h.os`、`h.groupTag`）+ 有输入时显示一键清除按钮 `.c159-search-clear`。
     - 右侧机群态势徽章 `.c159-srv-fleet`：若存在任一指标 `≥ 85%` 的主机，显示 `<span className="c159-fleet-chip"><i className="c159-fleet-dot warn" />高负载 {highLoadCount}</span>`；旁附 `<span className="c159-fleet-chip"><i className="c159-fleet-dot" />已采样 {sampledCount} / {hosts.length} 台</span>`。

2. **机架刀片与三联硬件遥测卡（定高 `212px` + 等宽机架栅格）**：
   - **栅格 `.srv-cards`**：`≥2160px` **4 列** `repeat(4, minmax(0, 1fr))`、桌面 `1181～2159px` **3 列** `repeat(3, minmax(0, 1fr))`、中屏 `721～1180px` **2 列** `repeat(2, minmax(0, 1fr))`、窄屏 `≤720px` **1 列** `minmax(0, 1fr)`，`gap: 16px`。少量筛选结果保持单列轨道宽不拉伸。
   - **定高 `212px` 机架外观**：
     - `.srv-card` 设置 `position: relative; box-sizing: border-box; height: 212px; min-height: 212px; max-height: 212px; padding: 16px 16px 14px; display: grid; grid-template-rows: 48px 78px 30px; row-gap: 11px; border-radius: 12px; overflow: hidden`（`16 + 48 + 11 + 78 + 11 + 30 + 16?` 注意：`16(top) + 48 + 11 + 78 + 11 + 32 + 14(bottom) + 2(border) = 212px`！务必确保 `grid-template-rows: 48px 78px 32px; row-gap: 11px; padding: 16px 16px 14px` 精确等于 `212px`）。
     - 顶部 `3px` 状态色导轨 `::before`：正常采样为蓝青渐变 `linear-gradient(90deg, var(--primary), var(--teal))`；任一指标 `≥85%`（`.is-highload`）为橙红警示渐变 `linear-gradient(90deg, var(--warning), var(--danger))`；从未采样（`.is-unsampled`）为中性灰 `var(--line-strong)`。
   - **三段固定轨道（严守 CR-075 无连接开关、官方系统图标不可配置）**：
     - **第 1 段 `.srv-card-top.c159-srv-top`（`48px`）**：
       - 左 `.c159-os-wrap`：`42×42px` 纯白高对比官方 OS 铭牌 `.srv-os`（使用 `osLogoSrc(h.os)` 与 `osLabel(h.os)`，未知系统显示中性 `<Icon name="server" size={18} />`）+ 右下角 `11px` 采样指示灯 `.c159-sample-led`（有采样快照为绿灯，未采样 `.idle` 为灰灯）。
       - 中 `.srv-card-id.c159-host-id`：第一行主机名 `<b title={h.name}>{h.name}</b>` + 可选分组胶囊 `.c159-group-badge`；第二行 `.c159-ssh-row` 展示内嵌等宽终端端点胶囊 `<span className="srv-card-addr c159-ssh-pill mono" title={address}>{address}</span>` + 认证方式微标（`h.authType === "password" ? "密码" : h.authType === "none" ? "免密" : "密钥"`）。
       - 右 `.srv-card-acts.c159-host-acts`：保留 `编辑`（`aria-label="编辑 {h.name}"`）与 `删除`（`aria-label="删除 {h.name}"`）两枚 `28×28px` 图标按钮（默认 `.72` 透明度、悬停 `1`，触控与窄屏也可见可达）。
     - **第 2 段 `.srv-card-stats.c159-telemetry-pod`（`78px` 三联硬件遥测仪表舱）**：
       - 三等分列：`CPU`（`h.cpuPct`）、`内存`（`h.memPct`）、`磁盘`（`h.diskPct`），列间 `1px` 细竖线分隔。
       - 每列 `.c159-gauge` 根据数值设置等级类名：`null/NaN` → `is-null`；`≥85` → `is-crit`（珊瑚红）；`70～84` → `is-warn`（琥珀黄）；`<70` → `is-ok`（主色蓝）。
       - 每列内部：顶部指标名 `CPU / 内存 / 磁盘`、中部 `18px` 大号等宽百分比 `{pctText(val)}`（未采样显示 `—`）、底部 `5px` 水位条 `.c159-meter`（已采样按百分比填充对应等级色，未采样显示分段虚线空轨）。
     - **第 3 段 `.srv-card-foot.c159-srv-foot`（`32px`）**：
       - 左侧系统名 `<span className="c159-srv-os-name">{h.os?.trim() && h.os !== "未知" ? h.os : "系统未知"}</span>`。
       - 右侧 `{lastSeenText(h.lastSeenAt)}`（可将 `上次采样` 简洁呈现或沿用 `lastSeenText`）+ 悬停浮现的 `终端 →` 微提示。
   - **同尺寸异常与加载态**：`hosts === null && !loadErr` 时渲染 6 张 `212px` `.c159-srv-skel` 骨架卡；覆盖错误重试卡、零主机引导卡、筛选无匹配卡（含「清空筛选条件」按钮）与简洁底栏统计。

## 2. 义务清单（含 `UI-SCROLL-001`）

| 义务编号 | 要求 | 验证 |
| --- | --- | --- |
| `AC-CR159-SRV-01～05` | 机架状态导轨 + 官方 OS 铭牌 + SSH 终端胶囊 + 三联阈值水位仪表舱；定高 `212px`（差值 `0px`）；2560(4列)/1440(3列)/1100(2列)/≤720(1列) 等宽且筛选 1～2 项不拉伸；CR-075 无连接开关与自动连接保持；同尺寸骨架与深浅主题 | 自动化几何测量 + 成对截图对照 |
| `UI-SCROLL-001` | 必读 [UI-CR049-v1](../UI/文档/UI-CR049-滚动条按需显示.md)；`.srv-page` 滚动容器保持原生按需滚动（700ms 停止隐藏，悬停不唤醒，`clientWidth` 不变），禁止新增常显滚动条样式 | 真实浏览器动态四态验证 |
