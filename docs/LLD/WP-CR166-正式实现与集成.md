# WP-CR166：正式实现、独立工作包与集成验证

- 授权：2026-12-18 用户「授权编码开发，都按照推荐的执行」（两次同义明确确认）。允许需求内源码实现、本地构建与验证；未授权远端提交、发布、安装版替换或真实付费供应商调用。
- 主上下文：lead，只负责协调、文档、最终差异审查与集成验证；不在协调上下文混做两个 Feature 的业务编码。
- 工作区：`D:/github/AI_Delelovelop`，分支 `main`，开始时 HEAD `8b1cfd6e50cff55bb26ddfc7114c9745669af133`。已有 CR-165/CR-167 等大量未提交改动，保留原 hunk，不清理、不重置、不整体格式化。每个 writer 只修改指定文件内与本工作包关联的片段。
- 需求：[CR-166](../PRD/CR-166-子智能体能力传递与AI思考过程界面优化.md)；方案：[LLD-CR166](LLD-CR166-子智能体能力传递与AI思考界面方案.md)。无需新增表或迁移。

## 独立工作包与依赖

| 包 | 唯一执行身份 / 上下文 | 允许修改范围 | 输入与输出 |
| --- | --- | --- | --- |
| WP-CR166-F025 | 本仓库 + FEAT-025 / STORY-129；`cr166-backend` | `src-tauri/src/commands/` 中子代理、派发、ChildScope、`codex_child_dispatch.rs`、工具与搜索相关模块及其定向测试；必要 `chat.rs` 事件快照接线 | 自包含可选 `skills/mcpServers/toolGroups`；启用 Skill 资源、安全 MCP 分类、同一 list/call 授权、ChildScope 搜索 lease；输出有界 `activity` 与唯一 wire 字段 `capabilitiesSnapshot` |
| WP-CR166-F010 | 本仓库 + FEAT-010 / STORY-124；`cr166-frontend` | `src/modules/chat/` 中 MessageList、SubagentPanel、AgentStatsMenu、Composer/ChatPanel、reading-column、相关 CSS 与定向测试；可选事件类型所在 `src/api/` | 消费事件 `capabilitiesSnapshot` 并在展示模型中显式投影；当前能力浮层标明配置来源；UI-CR166-v1.1；历史无详情不展示全文。STORY-080 仅关联存量只读/返回合同，不改变其唯一父项 |
| 集成审查 | lead + 只读 `cr166-review` | 主上下文写 docs 与集成验证脚本；业务修复退回责任包 | 分别验证产物后合并检视，不用子代理自评代验 |

两个 writer 无共享源码写入。固定事件合同后可并行分域实现，集成验证依赖两方交付。主代理负责本文件与 PRD、LLD、Story、Feature、导航状态，子代理不同时改共享文档。

## UI 准入及不可遗漏义务

- 有效设计：[UI-CR166-v1.1](../UI/文档/UI-CR166-AI思考过程与子智能体侧栏优化.md)，唯一入口[仿真原型UI](../UI/仿真原型UI.html?design=chat-thinking-cr166)。SC-166-01～08 覆盖主会话、子详情、完成态、能力浮层、审批/失败/不可用、宽屏、深色、超窄；未知/加载采用诚实回退，保留既有工具/消息/权限语义。
- 当前设计指纹：HTML `592ACB96859A3F1867E970ABFFE3725B6C4BEBE862CDDA19AEEEEED184E03010`；CSS `F61ED6D3E20DE7F6CF505ACDCCD5C1C6D1ADC0A9DA14F64332162655660B650A`；JS `6AF162E0FFCA3FC609896EB12F3054D7C1636A517AE81239074705B7B34210E6`。软件不能反向覆盖可视稿。原型公开路由文件可能随其他 CR 增补，内容设计以三份内部资源为准。
- UI-SCROLL-001：必读[UI-CR049-v1](../UI/文档/UI-CR049-滚动条按需显示.md)与[CR-049](../PRD/CR-049-滚动条仅在滚动时显示.md)。采用共享设计驱动 SHA-256 `78C43B2FC7BADCFB1AD7FD7DC5436879F9F14A357A7F39CA0B32AA511F233FC3`、停止700ms隐藏。正式实现复用 `src/components/scrollbar.ts` 与主题样式。
- 适用区域：主消息流、思考正文、工具输出、能力浮层、子智能体消息流、超高 textarea。逐项核初始隐藏、真实位置变化显示、连续滚动、停止隐藏、hover/focus不唤醒、嵌套隔离与输入节点/草稿/选区保持。静态无滚动条图、class存在或构建成功均不是动态验收。
- 保留只读详情返回/Escape、原调用与结果配对/代次/事件序、真实 CLI 身份和未知状态；不因隐藏主卡正文删除协议或历史数据。

## 验收义务账

| 义务 | 源 AC / 页面 | 实现责任 | 验证 |
| --- | --- | --- | --- |
| C166-01 | AC-CR166-01 | F025：DB 启用态为 Skill 唯一来源；只启用完整资源视图或逐次受控资源读取 | 停用/无DB记录/符号链接逃逸/越界/附件访问反例 |
| C166-02 | AC-CR166-02 | F025：MCP逐项资格与错误分类；区分selected/injected/pending/confirmedConnected | stdio/HTTP、预期未授权、不支持、DB/解密/刷新故障、端点变化；注入不冒称连接 |
| C166-03 | AC-CR166-03 | F025：规范工具组绑定ChildScope，权限与组集对tools/list和tools/call共用 | 隐藏工具猜名称直接call反例；撤权、总开关与现有运行时策略回归 |
| C166-04 | AC-CR166-04 | F025：ChildScope绑定父会话/turn/agent-generation/权限、Worktree映射与extraDirs；每次调用重验 | 伪造/替换/重放/代次变化/撤权/取消/只读边界与AccessPolicy实际grep/glob读取 |
| C166-05 | AC-CR166-05 / SC-166-01,02,03,05 | F010：主卡只显示活动，只有真实详情可跳转，失败/旧记录降级、草稿保持 | 正式组件操作；各种历史形状均无output/fullTask/raw JSON；真实详情可读正文 |
| C166-06 | AC-CR166-06 / SC-166-06,07,08 | F010：过程几何/头部/主题、阅读列与轮次条 | 同视口/主题/夹具的设计和软件截图，宽窄逐场景目视；尺寸仅辅助 |
| C166-07 | AC-CR166-07 / SC-166-02,04 | F010：当前会话只读能力浮层标注来源，子详情消费持久 `capabilitiesSnapshot`，兄弟切换 | 配置/注入/确认连接差别、secret不渲染、旧数据缺省、刷新 hydrate、跳转 |
| C166-08 | AC-CR166-08 / UI-SCROLL-001 | F010 | 各适用滚动区域动态截图序列、嵌套和输入保持 |

## 首轮只读审查提出的实现门槛

- 搜索范围 JSON 只是传输格式；真实授权存于 ChildScope lease。每次搜索调用要验证 lease 身份/代次、父会话与 turn、子权限、Worktree 当前映射、extraDirs 授权和 `AccessPolicy`。普通路径快照不得在撤权后继续有效。
- 工具组采用 `tool_groups.rs` 规范 ID：`core/knowledge/files/project/memory/search/browser/server/artifacts/media/panel`。同一宿主过滤规则必须同时保护 `tools/list` 和 `tools/call`。
- Skill 的启用状态从 `capability(kind='skill')` 读取。显式正文内联仍需提供相对附件的受控读取；视图逐文件 canonicalize 并拒绝符号链接逃逸。
- Claude 的完整资源视图经 `--add-dir`；Codex/Grok 统一通过 `core` 的 `read_skill(name,path)` 读取附件。显式skills+显式toolGroups不含core启动前拒绝，不扩组；资源最大256KiB并逐次重验，组合反例纳入C166-01/03。
- MCP 错误按预期资格不符与宿主凭据基础设施错误区分；`capabilitiesSnapshot` 只在 CLI 本轮存在结构化连接确认时报告 confirmedConnected。联网搜索记录设置态，不写网络探测结论。
- MCP逐项pending=injected−confirmedConnected，包含workbench；任一待确认则整体pending，全体本轮确认后才confirmed。无可用遥测为unavailable（不等于连接失败）；历史缺省unknown。
- 唯一事件/持久字段名为 `capabilitiesSnapshot`。`project_subagent` 顶层 meta、事件序列、父会话 hydrate 与 CLI 私有派发 receipt 必须接线；旧数据缺字段不从当前配置推断。

## 检查点与结果边界

- 开始状态：实现进行中，源码/组件/集成/真实桌面验证均未执行，不继承设计26项为软件通过。
- 两个执行上下文返回前须提供修改文件、实际命令、结果与未验证项。集成时重新检查共享工作区 HEAD 和最终差异。
- TypeScript/Vite/Rust检查与定向回归按变更规模执行；合成IPC/模型夹具注明来源，不触及真实用户会话和凭据。
- 正式桌面/真实 CLI/供应商质量与用户验收分别记录；未获得证据不写“全部通过”。

### 当前恢复检查点

- HEAD 仍为 `8b1cfd6e50cff55bb26ddfc7114c9745669af133`，工作区其他 CR 未提交改动完整保留；两个执行包各自遵守单 Feature 文件边界。详细命令、版本与逐 AC 结果见[集成验证记录](../Test/REPORT-CR166-能力传递与思考界面集成验证.md)。
- **WP-CR166-F025（后端）**：S166-01～07（父轮正常结束撤租、HostBroker 冻结父权限防篡改、Worktree 私密/未授权知识镜像拒绝、`read_skill` 统一安全路径、MCP `unavailable`/非空确认、代次隔离、严格 MCP DB/JSON 错误分类）与 Windows Worktree 扩展路径规范化已修复；独立定向测试 `NESTCRAFT_TEST_MANIFEST=1 cargo test --manifest-path src-tauri/Cargo.toml --lib cr166 -- --nocapture` **22/22 通过**；当前混合工作区 `cargo check --manifest-path src-tauri/Cargo.toml --lib` exit 0，全库 `cargo test --lib` 暂被并行其他 CR 未跟踪文件 `orchestration/reverse_v6_e2e_tests.rs:25` 的 `E0603` 阻断（未触碰该文件）。
- **WP-CR166-F010（前端与动态滚动）**：`npx tsc --noEmit` exit 0、`npm run build` exit 0、聊天回归 **48/48**、`cr101-stats-view.mjs` **27/27**；第八轮 `node scripts/verify-cr166-software.mjs --dynamic-pairs` **316 passed / 0 failed / 0 errors / 156 张截图 / changed=[]**（含 12 组静态配对与 6 区域浅深动态滚动成对序列），首轮至第七轮历史失败证据全部独立保留。
- **视觉与整体结论**：lead 逐张复核第八轮成对截图后，V166-01～04 及核心过程轴/流式思考摘要/子详情思考耗时/回底浮标不遮挡已闭环，但因 `StatsBar` 底栏（FEAT-012 / CR-101 权威分组省略规则 vs UI 原型静态 `.stats-bar` 文案，V166-R1）与存量壳控件差异（V166-R2）尚存，且真实 Tauri/CLI/供应商/用户会话未执行，**CR-166 整体仍保持开发中，不标记视觉验收通过或待验收**。
