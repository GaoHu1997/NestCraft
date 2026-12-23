# UI-CR168-v1：设置中心跨页统一骨架与模型检测页重构

- 状态：**已授权编码并已实现，待验收**（2026-12-18 用户直接要求统一／重构／修复）；2026-12-21 通用页滚动边界回归修订见 §5。
- 关联：[CR-168](../../PRD/CR-168-设置中心统一与模型视觉及Office打开修复.md) · [LLD-CR168](../../LLD/LLD-CR168-设置中心统一与模型视觉及Office打开修复方案.md) · STORY-232 / STORY-233
- 唯一可操作入口：[仿真原型UI.html](../仿真原型UI.html?design=settings-cr168) → 场景 `settings-cr168` → `settings-cr168/index.html`
- 适用视口／主题：1440×900、1100×700、390×844；浅色、深色。文字沿用 `src/theme/tokens.css` 和设置的 `--set-*` 语义令牌。
- 设计验证：[cr168-design-results.json](../../Test/cr168-design-results.json)；软件验证：[cr168-software-results.json](../../Test/cr168-software-results.json)（见 REPORT-CR168）。

## 1. 页面结构：七页同一壳

| 区域 | UI-CR168-v1 规格 |
| --- | --- |
| 设置弹窗 | 桌面 1040×700；受限视口宽 `100vw-32`、高 `100dvh-40`；**七页任何切换都不改变宽高**（去掉路由页 760 的 `:has` 特判、Tools max-width 特判） |
| 左分类 | 224px（可拖 176–320）不变，7 项导航保持 |
| 页头 | 固定 68px：18px/650 标题 + 一行 11.5px 说明（统一取 `TABS[].sub`）；右留 58px 给 X 关闭；页头下 1px `--set-line-soft` |
| 正文 | `.set-scroll` 统一 `padding:18px 24px 28px`；**2026-12-21 UI-CR140-013-v2／BUG-053 修订：可见通用页顶部为 0px（`.g-bar` 粘附条贴滚动区顶边，左右 24／底部 28 不变），其它页保持本行原值**；全部滚动均遵循 UI-SCROLL-001（UI-CR049-v1，700ms） |
| 二级页签 | 统一 42px 高、12.5px 字号、4px 间隔、0 11px 内边距、2px 主色下划线；数量徽章 10.5px 同圆角。适用：模型管理的「供应商配置／模型配置」、SDK 与 CLI 的「CLI 管理／SDK 管理」、能力管理四页签、插件三筛选项；路由 `.route-tab` 保留筛选胶囊语义不当作页签 |
| 卡片 | 统一 10px 圆角、1px `--set-line`、`--set-card-shadow`；标题 13.5px/650，正文 12px，辅助 11.5px `--set-muted` |
| 按钮 | 主按钮 `btn primary` 30px 高；次按钮 `btn`；文本操作 `set-link`；图标按钮 28×28 / 32×32 的既有 `set-icon-btn` |

## 2. 模型检测页重构（STORY-233）

| 场景 | 内容 |
| --- | --- |
| SC-168-01 空闲 | 三张 10px 卡片：配置卡（检测目标 + 供应商/模型下拉 + 开始检测 + 客户端身份）→ 虚线结果卡（6 格指标：状态/评分/等级/真伪/渠道/耗时 + 说明）→「20 针探针」2 列清单（P1–P20 编号/点/名称/耗时） |
| SC-168-02 运行中 | 结果卡主色描边；进度条 `role=progressbar`；摘要显示当前针；`.probe-dot.running` 动画；有指纹采样时显示「停止指纹采样」按钮；清单逐针落状态与耗时 |
| SC-168-03 已检测 | 六格有值（94/100、A、真实、直连、3.2s）；摘要 + 归因行 `.probe-attr-line` 原样保留；不设死 108px 高度 |
| SC-168-04 证据不足 | 状态显示「证据不足」，评分为 —，不伪造等级 |
| SC-168-05 历史回看 | 右上「历史记录」保持 `aria-expanded` 下拉 (`role=listbox`, 选项 `aria-selected`)；选中后显示「退出历史回看」 |
| SC-168-06 异常 | 供应商读取失败 `role=alert` + 重试；blockReason 提示；选择被清理的提示原样保留 |
| SC-168-07 窄屏/深色 | ≤720px 指标 3 列、清单 1 列；390 无横向溢出；深色 token 全部可达 |

不改：20 针名称与顺序 `PROBE_LIST`、探针结果字段、归因行文本、历史下拉逻辑、任何 IPC/后端。

## 3. 覆盖与准入核对

- 受影响文件：`src/modules/settings/cr168-unified.css`（新）、`src/modules/settings/index.tsx`、`src/modules/settings/SettingsModelProbe.tsx`。
- 已更新可查看设计：本文件 + `docs/UI/settings-cr168/index.html` + `仿真原型UI.html?design=settings-cr168` + `设计资源索引.html` 的 `cr168` 条目。
- 状态覆盖：SC-168-01～07；未涉及新增数据、权限、后端口径。
- UI-SCROLL-001：采用 `UI-CR049-v1`（700ms），适用 `.set-scroll` 主滚动区与 `.probe-rows` 探针列表滚动区（静止隐藏→滚动显示→连续滚动→停止隐藏，嵌套隔离）；不用 `overflow:hidden` 换隐藏，不改变正文宽度。验证：`scripts/verify-cr168-software.mjs` 动态序列。
- 先设计后软件：本设计文件、原型与资源登记先行，随后 `index.tsx`/`SettingsModelProbe.tsx`/CSS 落地（见 REPORT-CR168 时间记录）。
- 确认／授权依据：2026-12-18 用户本条直接要求（原文见 CR-168），授权正式编码。

## 4. 与既有版本关系

本设计只在前端样式与模型检测页布局层叠加，不替代 CR-164 的能力管理结构、CR-161 的模型路由抽屉、CR-162 的 SDK 结构、CR-157 的插件布局；它统一它们共享的页头、间距与二级页签口径。旧截图与旧设计保留为历史证据。

## 5. 2026-12-21 回归修订（UI-CR140-013-v2／BUG-053）

- 可查看设计仍为通用 `general-cr140` 原型；本页的弹框尺寸、页头、二级页签、卡片与其他页内边距均不变。
- 通用页 `.set-scroll` 顶部内边距为 0px（因 `.g-bar` 粘附滚动区顶边）；左右 24、底部 28 与其它页 18/24/28 不变。
- 撤销 `src/modules/settings/cr168-unified.css` 对 `.g-general` 的 `padding-top:18px` 后置覆盖：字面统一不得牺牲 CR-140 有效可见边界；`general.css` 的可见页 0px 规则保留。
- 验收：STORY-023 的 `AC-STORY-023-BUG053-01～04`；证据见 [REPORT-BUG053-FEAT013-通用页滚动边界回归验证](../../Test/REPORT-BUG053-FEAT013-通用页滚动边界回归验证.md)。
