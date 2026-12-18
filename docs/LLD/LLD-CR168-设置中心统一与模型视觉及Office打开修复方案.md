# LLD-CR168：设置中心统一、模型检测重构、模型视觉回填与 Office 打开修复

- 关联需求：[CR-168](../PRD/CR-168-设置中心统一与模型视觉及Office打开修复.md) · STORY-232～236
- 状态：已按用户 2026-12-18 明确授权实现
- 结论摘要：跨页统一走「最后一层共享 CSS + index.tsx 统一页头说明」；模型检测页在组件内换版式不改业务；视觉回填补齐知识库生成器的 `input` 字段并在 `resolve_efforts` 逐字段合并；Office 误拦截改结构化关系判定；关闭提示只改 `title`。

## 1. 设置中心统一骨架（STORY-232）

### 1.1 当前实现与根因
- `src/modules/settings/settings.css` 的基础 `.set-modal` 是 1040×700；但 `cr118-routing.css` 有 `:has(...routing-page){height:min(760px,...)}`、`cr085-abilities.css` 有 `:has(.cr085-tools){max-width:calc(100vw - 24px)}`，以及多个 `:has(...){padding-top:…}`。这是「切换菜单弹窗高度变化」的直接原因。
- 页头由 `index.tsx` 的 `<div className="set-head cr164-set-head">` 统一挂 class，但 `cr085-abilities.css` 把 `.set-head` 写死 66px，`cr164-abilities.css` 再写 68px，`cr118-routing.css` 又对路由页写 16px 标题、16/54/14/22 内边距 → 三个高度与 4 种内边距。
- 二级页签四套实现：`.set-tabs`（38px/13px，模型管理、SDK 与 CLI）、`.cap-tab`（42px/12.5px，能力管理，已带图标计数）、`.plug-tab`（42px/13px）、`.route-tab`（26px，筛选语义）。

### 1.2 选定方案
新增 `src/modules/settings/cr168-unified.css`，在 `index.tsx` 最后导入覆盖（不受旧 CSS 顺序影响）：
1. `.set-modal` / `.set-modal:has(routing)` 一律 `height:min(700px,calc(100dvh - 40px))`；`.set-modal:has(.cr085-tools)` 的 max-width 改回与全局一致 `calc(100vw - 32px)`。
2. `.set-modal .set-head`（含 `.cr164-set-head` 与路由页选择器）统一 `min-height:68px; padding:12px 58px 10px 24px; align-items:center`；h2 18px/650；`.set-head-sub` 统一一行 11.5px 省略。`index.tsx` 把 `TABS[].sub` 渲染给所有一级页（删除 only-abilities 条件），能力管理沿用其完整文案。
3. `.set-scroll` 统一 padding 18 24 28；取消 `:has` 的 top padding 特例（general 0、models 32）；模型路由自身 `padding:0` 的 `display:flex` 子滚动保留。
4. `.set-tabs`、`.plug-tabs` 与 `.cap-tab` 统一为 42px/12.5px/4gap/0 11px/2px 选中下划线，数量徽章 10.5px 同圆角；`.route-tab` 是筛选胶囊不是页签，保留其原语义。
5. 不动左栏（224 可拖）、焦点、Escape、任何行为。

### 1.3 改动文件
- `src/modules/settings/cr168-unified.css`（新）
- `src/modules/settings/index.tsx`（import + 统一 sub 渲染 + ability sub 文案合并到 TABS）
- 不删任何旧 class（既有测试/引用按原名仍可找到）。

## 2. 模型检测页重构（STORY-233）

- 现状：`SettingsModelProbe.tsx` 的 `probe-pick` 工具栏、`cr085-result-grid` 108px 定高结果区、`probe-rows` 单列长列表全部是 CR-058/085 的旧式堆叠，无卡片、无层级、与 CR-164 后设置工作台语言脱节。
- 方案：仅重排 JSX 与新增 `cr168-unified.css` 的 `.probe-page` 样式：
  - `probe-config-card`：`.probe-config-head`（标题「检测目标」＋说明＋右侧历史记录按钮）→ `.probe-config-grid`（带 label 的两个 select + 开始检测 + 运行中停止采样）→ `.probe-config-meta`（客户端身份胶囊、提示）；原 `providerNotice`、`providerError`、`blockReason` 文案/角色不变。
  - `probe-result`：保留原 6 个字段名、`cr085-result-grid`、`cr085-result-summary`、`AttributionLine`、`probe-progress`；改 `height:auto`、六格等宽指标块、状态色。
  - `probe-list-card`：`.probe-list-head`（「20 针探针」＋`n / 20`）＋`.probe-rows` 2 列网格（≤720px 1 列）；保留 `role=list/listitem`、`.probe-dot`、`.p-code`、`.p-name`、`.p-ms`。
  - `ProbeRows` 原 props、20 针 `PROBE_LIST`、`run()`/`onEvent`/`pickHistory` 等逻辑零改。
- 不改后端；`modelProbeRun`、`modelProbeCancelFingerprint`、`modelProbeHistoryList` 接口与数据结构原样。
- `UI-SCROLL-001`：新清单/主滚动仍走 `.set-scroll`、`probe-rows` 的滚动由全局 `installScrollbarReveal`（700ms）驱动，不新造滚动条；验收按 UI-CR049-v1 动态序列。

## 3. 模型视觉自动回填（STORY-234）

- 根因链路：`docs/参考/repos/dsh-model-think-level/src/knowledge.ts` 的 `KnowledgeEntry.input?: readonly ('text'|'image')[]` 有 77/87 条（57 含 image、20 仅 text、10 无 input）。`scripts/gen-think-kb.mjs` 只生成了 efforts/defaultEffort/contextWindow/maxTokens/imageGen/note；`think_kb::Entry` 无 input；`providers.rs::resolve_efforts` 的 `vision` 只从 `/models` 的 `modality_signal` 取，库只用于 image_gen → `deepseek-v4.1-flash`（官方 id deepseek-flash）与 `gpt-6.1-sol` 的 `vision=None`。
- 改动：
  1. `scripts/gen-think-kb.mjs`：`const input = /input:\s*\[([^\]]*)\]/.exec(raw)?.[1];` → `vision = input === undefined ? null : input.includes("image")`；`Entry` 增字段 `pub vision: Option<bool>`；输出 `vision: Some(true)/Some(false)/None`；注释说明来源。
  2. 重跑 `node scripts/gen-think-kb.mjs`（生成 `src-tauri/src/commands/think_kb.rs` 87 条，条目数不变）。
  3. `providers.rs::resolve_efforts`：`knowledge = think_kb::match_entry(model_id, display)` 一次查询；`library_vision = knowledge.and_then(|e| e.vision)`；`vision = vendor_vision.or(library_vision)`；`modality_sources.vision = field_source(vendor_vision, library_vision)`；`has_library`/`modality_source` 由此自动含 `knowledge`。vendor 显式 `Some(false)` 依然优先（`or` 不覆盖）。
  4. `cr108_modalities_are_independent_and_fall_back_per_field` 测试构造 Entry 补 `vision`；新增 `cr108_vision_comes_from_knowledge_input_modalities`（两个用户示例 + 缺 input None + vendor false 优先）。
- 风险/回退：只增内容模态回填，不改版本；若提示误报，回退 generator+Entry+resolve 三处即可。

## 4. 知识库 Office 打开误拦截（STORY-235）

- 复现链：`check_openxml_package` 对每个 XML 标签调用 `check_xml(&name,&bytes,&names)`（`bytes` 为单个 `<tag ...>` 的字节）。`check_xml` 的 `decoded = xml_unescape(text)?.to_ascii_lowercase()` 后按特征表 `decoded.contains(feature)`，表含 `"attachedtemplate"` → `word/_rels/settings.xml.rels` 的 `Relationship Type=".../attachedTemplate"` 必中 → `UNSUPPORTED_RESTRICTED: 部件包含宏、活动对象或外部更新字段（部件：word/_rels/settings.xml.rels）`。
- 二次拦截：`check_xml` 的 `.rels` 循环对 TargetMode != Internal 只放行 `cached_external_relation`/`workbook_link_relation`，普通 `hyperlink`、`attachedTemplate` 被 `文档包含外部或未知关系模式，未联网打开` 拒；即使绕过，`EmbeddedLinks::record` 还拿 `relationship_target` 把 URL 当包内路径拒。`record` 的 `external` 判定同样只认上述两类。
- 方案：`kb_openxml_parts.rs` 新增 `inert_external_relation(name, attrs) -> bool`：
  - `targetmode` 忽略大小写 == External，且 `type` 是 `relationship_is(kind,"hyperlink")` 或（`relationship_source(name)=="word/settings.xml"` 且 `relationship_is(kind,"attachedTemplate")`），且 target 非空、无控制字符。
  - 语义：仅视为普通不可执行外链（超链接/Word 模板引用），**不解析目标、不访问网络、不进关系解析缓存、不改变 external 集合**。
  - `check_xml`：从 blanket 特征表移除 `attachedtemplate`；.rels 的 external 分支先 `|| inert_external_relation(...)` 放行 `continue`。
  - `EmbeddedLinks::record`：`inert=true` 时不调 `relationship_target`、target 记 None，并跳过 package/oleObject 的误判；其余逻辑不变（不会进 self.external，故 `validate` 的 external==used_external 不受影响）。
- 保留安全边界：`vnd.ms-office.vbaproject`, `macroenabled`, `activex`, `ddeauto`, `dde `, `includepicture `, `includetext `, ` altchunk`, `:altchunk` 的原判定不变；未知外部关系仍 `UNSUPPORTED_RESTRICTED`；`worksheet externalLink` 原逻辑不变。
- 测试：new `cr168_office_settings_rels_and_hyperlink_are_not_restricted`（docx settings.xml.rels+attachedTemplate+settings 元素通过；docx/xlsx/pptx 用 hyperlink external relationship 通过；未知 Relation type external 仍拒；宏/ DDE 仍拒）。

## 5. 关闭按钮提示精简（STORY-236）

- 只改可见悬浮 `title`（不改 `aria-label`）：`src/App.tsx` 窗口标签关闭从「关闭此Tab，保留内存状态」→「关闭」；窗口关闭「关闭窗口」→「关闭」；`src/components/top-window-tabs.tsx` 折叠列表关闭「关闭 ${item.label}」→「关闭」；`src/modules/settings/index.tsx`「关闭设置」→「关闭」；`src/modules/workbench/Workbench.tsx` 的「关闭侧边栏」「关闭辅助栏」→「关闭」。`SessionHistory` 的「关闭」已合规保留。所有 `aria-label` 不改。
- 不删任何确认弹窗的业务警告文字。

## 6. 验证与回退

- 前端：`npm run build`（tsc --noEmit + vite build）。
- Rust：`cargo check --manifest-path src-tauri/Cargo.toml --all-targets`；`cargo test --lib` 定向 `providers::cr108`、`kb_preview` 相关、`think_kb` 相关。
- 视觉：`scripts/verify-cr168-software.mjs`（新）用真实 `SettingsCenter` 组件 + esbuild/Playwright 量测 7 个一级页对话框尺寸、页头/sub、子页签与模型检测新结构与 `UI-SCROLL-001`，结果写 `docs/Test/cr168-software-results.json`；设计验证见 `docs/Test/cr168-design-results.json`。
- 未验证：真实 Tauri WebView2 窗口、真实供应商 `/models` 响应、真实知识库文件往返、用户验收；按报告逐项标记。
- 回退：回退上述文件 diff 即恢复；无数据迁移。
