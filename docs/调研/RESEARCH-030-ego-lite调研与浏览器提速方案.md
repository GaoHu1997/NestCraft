# RESEARCH-030：ego lite 调研与浏览器提速方案汇总

- 日期：2026-12-03；负责人：主代理。
- 类型／归属：只读调研＋方案建议，关联 [FEAT-030](../Plan/Feature/FEAT-030-会话浏览器与网页验证.md)／[STORY-131](../Plan/Story/STORY-131-会话浏览器搜索与验证闭环.md)，承接 [RESEARCH-023](RESEARCH-023-侧栏浏览器AI操作性能调研.md)。
- 来源：用户反馈「ego lite 也很快，也调研一下，看看有没有可以吸收的，然后汇总一个方案」。
- 工作层级：源码与公开资料核查、合成基准复用；**未改正式源码、运行配置、依赖、设计稿或构建产物，不构成编码授权**。
- 证据边界：ego lite 浏览器本体闭源（官方声明），本仓库只含 `ego-browser` 运行时与 Skill，本轮读该开源部分与官方文档；未安装 ego lite、未运行其 CLI、未做同机对照；引用其官方基准数字时明确标注为厂商发布值。

## 1. 结论

**ego lite 快的原因和 MiMo 不同：它把「一步一工具调用」整个取消了，改成「Agent 写一段脚本，一次执行多步」。** 这不是快一点，是把模型往返次数从 N 次压到 1 次，因而时间、成功率和成本同时改善（官方基准：398s vs playwright-cli 648s、93.5% vs 71%、$1.64 vs $3.42）。

配套还有四件事，每件都能独立吸收：

1. **快照是「内核级语义文本 + 短 ref」**，且分 `viewport / full_page / subtree` 三档，默认只给视口；输出前再做一次结构压缩（合并单子节点容器、删除空 text、丢弃不可用 locator 标记）。
2. **ref 跨轮次有效**：`@21` 由 SDK 分配、绑定 frame/document/backend node，局部快照按节点身份合并，不必每次全量重来。
3. **动作自带 actionability**：点击/填写自动把目标滚进视口，等待用 `waitForSelector/waitForURL/waitForFunction`，不靠固定 sleep。
4. **动作只回回执（receipt）**：回执只说明「动作已派发 + 是否出现弹窗/对话框」，**不自动附带整页快照**；要不要观察、观察哪一档，由 Agent 下一步决定。

对我们最有价值的一条是第 1 条（批量），但它**不能照抄**：ego lite 允许 Agent 写任意 JS 在宿主进程执行，而我们 LLD-FEAT-030 的硬边界是「工具层没有任意 evaluate／CDP」。所以本方案的做法是——**保留该边界，把「一次调用多步」改造成受约束的动作批次（`browser_batch`）**，用数据描述动作而不是用代码。

第 4 条同样要改：我们当前每个动作后强制全量快照，正好是 ego lite 明确反对的做法。

## 2. ego lite 是什么（证据）

| 项 | 本轮实际证据 | 说明 |
| --- | --- | --- |
| 产品定位 | 官网 [lite.ego.app](https://lite.ego.app/)：「为 AI Agent 跑网页自动化的最快浏览器」；人类与 Agent 各用各的 Space，互不抢控制权 | 是「浏览器本体」，不是桥接器 |
| 开源范围 | [citrolabs/ego-lite](https://github.com/citrolabs/ego-lite)，MIT，26k+ stars，固定提交 `56589ea8b98fd3b17a5d2316bfd8ff7b803d3293` | 仓库含 `ego-browser` 运行时与 Skill；浏览器本体闭源，通过 `globalThis.ego` 暴露能力 |
| 接入方式 | `ego-browser` Skill：把浏览器能力暴露为一组页内 JavaScript 函数，Agent 写脚本，`ego-browser nodejs` 一次执行 | 官方 README 称「以代码为本，而非 CLI」 |
| 官方基准 | Real-World Bench 31 个真实站点任务，同一 Agent（pi）、同一模型（gpt-5.6-sol, max）、同一评审 | **厂商发布值**：平均 398s、全成 93.5%、$1.64/任务；对比 playwright-cli 648s／71%／$3.42、agent-browser 605s／62.9%／$2.66、chrome-devtools-cli 587s／61.3%／$4.95、browser-harness 615s／77.4%／$2.43 |
| 快照质量 | 官方称「得益于内核级定制」；文档给出跨源 iframe 与 open shadow root 的实测样例（0.6.3.6, 2026-11-09） | 内核改造闭源，我们只能核到「开源运行时如何消费快照」 |
| 与本项目同源生态 | 社区已有 DSH 插件 `omdsh-dev/dsh-ego-browser`（GPL-3.0，605 stars），把 ego lite 接成 35 个 `ego_*` 工具 + 实时观察窗 | 说明「DSH + ego lite」是被验证过的组合，但它是外部插件，不是我们内置能力 |

**重要边界**：ego lite 的「内核级快照」是闭源改动，我们无法复制其质量；可复制的是它**如何使用**快照，以及**如何组织调用**。本方案只吸收后者。

## 3. 技术拆解：它到底哪里快

### 3.1 一次调用跑多步（决定性差异）

Skill 指南原文要求：

> 「If you plan several actions on the same Page, complete them in one script invocation, then observe the result once.」
> 「The final snapshot is the next round's starting view… without it, that round usually has to spend a separate browser call observing before it can choose the next target, which wastes compute.」

也就是说，一个「打开→搜索→点第一条→填表→提交」的完整流程，在 ego lite 里是**一段脚本、一次模型往返**，脚本末尾打印一次快照喂给下一轮。我们当前是 5–7 次工具调用、每步一次模型往返。

源码印证：`skills/ego-browser/SKILL.md` 把「一轮 = 一个 .mjs 文件」写成固定工作方式（`round-01.mjs`、`round-02.mjs`），每轮结束打印快照。

### 3.2 快照：三档作用域 + 结构压缩

- `page.snapshot()` 默认**只截视口**；`{ scope: "full_page" }` 才整页；`{ scope: "subtree", root: "@12" }` 只截某个 iframe/子树。文档明确「视口外内容是被省略，不是不存在」，并要求滚动或 full_page 后再下结论。
- 输出形态是缩进文本 + 短 ref：`textbox [ref=21]`，不是整棵 AX JSON。
- 取回后还会再压一遍（`snapshot-result.ts`）：
  - `compactSnapshotContent`：把只有单个子节点的 `container` 直接折叠成子节点；
  - `isEmptySnapshotText`：删掉空的 `text` 节点；
  - `omitUnusableLocatorStatus`：剥掉 `loc=unstable|ambiguous` 这类无用元数据。
  - 设计原则写在注释里：**「不改语义节点」**，形状不认识就原样返回，不做有损重写。

对比我们：`Accessibility.getFullAXTree` 整树 2.77 MB / 405 ms（RESEARCH-023 实测），取前 500 条、保留 `properties`、`name` 截 500 字，回给模型 61 KB。**我们不是「压缩得不够」，而是根本没做结构压缩。**

### 3.3 ref 跨轮次有效 + 局部合并

`page-ref-registry.ts` / `page-ledger.ts`：v2 ref（`@21`）由 SDK 分配，绑定「一个 frame / document / backend node」，映射在轮次间持久；**局部快照按节点身份合并，全量快照才替换整个活动集合**；ref 失效时要求重新快照。

对比我们：每次 `invalidate()` 清空 `nodes` 与 `snapshot_id`，动作后必须重新全量快照，模型才能再操作。**我们没有「局部更新」这一档。**

### 3.4 动作自带 actionability，等待是事件驱动

- `click/fill/hover/dragAndDrop` 「automatically bring their target into view with browser wheel input, falling back to a programmatic scroll」——**不需要 Agent 预滚动**。
- 等待用 `waitForURL / waitForSelector / waitForFunction / waitForLoadState`，文档明确「Avoid fixed delays when an observable condition exists」。
- 导航未提交时 `goto()` 会中止该次导航但页面保持可用，返回明确错误而不是让页面卡死。

对比我们：`Page.navigate` 后用 60 ms 轮询 `readyState` 最多 4 秒；`wait` 每 100 ms 序列化整页 `innerText`；`scroll` 固定 `sleep(80ms)`。**我们的等待是「猜时间」，它是「等条件」。**

### 3.5 动作只回回执，不自动全量观察

`receipt` 的语义在文档里被反复强调：

> 「A receipt describes only the dispatched action and immediate popup or dialog observations; it does not verify the resulting application state.」

回执带 `label`（3–6 词动作描述，用于同步界面上的 Agent 光标）、`popups`、`dialog`，但**不含快照**。要不要观察由 Agent 决定。

对比我们：`act()` 末尾直接 `snapshot(tab)`，无条件全量重观察。

### 3.6 归属与控制权是显式模型

`TaskSpace`（空间）+ `Page.openedBy`（`agent` / `unknown`）+ `ownership` + `handOff()` / `takeOverTaskSpace()` / `waitForControl()`。Agent 在独立 Space 里工作，用户标签页原样保留；`release()` 把页面交还用户但不关标签。

对比我们：有 session 隔离、origin 授权、`taken_over`（人工接管），但没有「Agent 创建的页 vs 用户打开的页」的归属标记，也没有「交还而不关闭」的语义。

## 4. 四方横向对比

| 维度 | ego lite | MiMoCode（Playwright CLI） | Playwright CLI 本体 | 本项目现状 |
| --- | --- | --- | --- | --- |
| 调用粒度 | **一段脚本多步** | 一条命令一步，可 shell 串联 | 一条命令一步 | **一个工具调用一步** |
| 观察结果 | 缩进文本 + 短 ref，三档作用域 | YAML aria snapshot + ref，`--depth`/`--filename`/`find` | 同左 | 整棵 AX JSON → 500 条 61 KB |
| 动作后 | 只回 receipt | 命令自带一次快照 | 命令自带一次快照 | **强制全量快照** |
| 等待 | 事件条件 | Playwright 自动等待 | Playwright 自动等待 | 轮询 + 固定 sleep |
| ref 生命周期 | 跨轮持久 + 局部合并 | 快照失效即换 | 快照失效即换 | 每次动作后清空 |
| 浏览器进程 | 独立浏览器，Space 隔离 | CLI daemon 持有 | 常驻 daemon | **主窗口子 WebView2，CDP 回 UI 主线程** |
| 任意 JS | 允许（脚本即能力） | 允许（shell + eval） | 允许（`eval`） | **禁止**（工具层无 evaluate/CDP） |
| 输出治理 | 快照可按档裁剪 | 超限落盘 + 回路径 | 快照可存文件 | 原样进历史 |

## 5. 能吸收什么、不能吸收什么

| ego lite 机制 | 能否吸收 | 我们怎么做 |
| --- | --- | --- |
| 一次调用多步 | **能，但要改造** | 用**动作批次**（JSON 数组）代替任意代码；宿主顺序执行、逐步校验 generation、返回最终快照。保留「工具层无任意 evaluate」边界 |
| 快照三档作用域 | 能 | `browser_snapshot` 加 `scope: viewport/full/subtree` 与 `root` |
| 结构压缩（折叠空容器、删空 text、去无用元数据） | 能 | 在 Rust 侧对 AX 结果做同样的语义保持压缩 |
| 短 ref + 跨轮持久 + 局部合并 | 能 | ref 绑定 document version；新增「增量快照」返回 diff |
| 动作自带 actionability | 能 | 点击前在页面内做「可见/稳定/可接收事件」检查并自动滚动（已有 `scrollIntoViewIfNeeded`，可前移到统一入口） |
| 事件驱动等待 | 能 | `Page.loadEventFired`/`frameNavigated` + 页面内 `MutationObserver`/`waitForFunction` 绑定 |
| 只回 receipt | 能 | 动作返回结构化回执，快照由模型显式请求 |
| Space 归属与接管 | 部分 | 我们已有 `taken_over`；补 `openedBy` 与「release 不关闭」 |
| 内核级快照（闭源） | **不能** | 不声称可复制；以「注入脚本生成 aria 快照」作为折中替代（阶段 C） |
| 脚本任意执行 | **不能** | 与 LLD-FEAT-030「工具层没有任意 evaluate／CDP」冲突，放弃 |

## 6. 汇总实施方案

三份调研（RESEARCH-023、MiMo、ego lite）收敛成同一组动作，按「收益/风险」排序。**全部为建议，未授权实施。**

### 阶段 0：先把尺子做好（0.5–1 天）

没有基线就无法证明「变快了」，也就无法避免「改了很多、用户还是觉得慢」。

| 编号 | 内容 | 产出 |
| --- | --- | --- |
| S0-1 | 工具层打点：每次调用的动作类型、CDP 次数、快照字节、是否审批/journal、起止时间 | `browser_trace` 本地日志（受管目录，不写业务库） |
| S0-2 | 固定基准：3 个站点（本地合成页／静态文档站／一个真实登录站点）× 1 个 10 步任务 × 5 次，记 P50/P95 | 基线表 |
| S0-3 | 基准脚本入库 `docs/tmp/`，与 RESEARCH-023 的 `ax-bench.mjs` 共用页面 | 可复跑 |

验收：能在同一台机器上复现「一次 10 步任务」的总时长、CDP 次数、快照字节、模型往返次数四个数。

### 阶段 1：协议层（收益最大，不动架构，1–2 周）

| 编号 | 改动 | 依据 | 预期 | 风险 |
| --- | --- | --- | --- | --- |
| S1-1 | **`browser_batch`**：接受 `{steps:[{action,target,value}...], stopOnError}`，宿主顺序执行、每步校验 generation/接管/取消，返回每步回执 + 最后一步快照 | ego lite 一次多步；MiMoCode 命令串联 | 模型往返 5–7 次 → 1–2 次 | 取消与接管语义要逐步生效；失败要能定位到第几步 |
| S1-2 | **快照瘦身**：去 `properties`、`name≤120`、按可交互性排序、上限 200–300，保留 `truncated` 与继续方式 | RESEARCH-023 实测 61 KB → 10–20 KB | 上下文与选点时间大幅下降 | 需确认测试/技能不依赖 `properties` |
| S1-3 | **快照作用域**：`scope: viewport | full | subtree(root)` | ego lite / Playwright `--depth` | 大页面只取局部 | 视口外内容要明确「被省略」而非「不存在」 |
| S1-4 | **快照缓存与增量**：按 document version 判定，未变直接复用；变化时返回 diff（新增/移除/属性变更） | ego lite ref 合并 | 去掉重复 405 ms | 版本判定要可靠，避免旧树 |
| S1-5 | **动作只回回执**：`act` 返回值改为 `{ok, action, target, popups, dialog, changed}`；全量快照改为显式请求 | ego lite receipt | 每步上下文不再线性膨胀 | 模型可能「不看就点」，需在工具描述里约束 |
| S1-6 | **事件驱动等待**：`loadEventFired`/`frameNavigated`/页面内 `waitForFunction`，删 60/80/100 ms 轮询与 sleep | ego lite / Playwright | 慢页面不再白等 4 秒 | 事件丢失要有超时兜底 |
| S1-7 | **ref 持久 + 局部合并**：ref 绑定 document version，动作后只失效受影响子树 | ego lite page-ref-registry | 少一次全量重读 | 需与 `generation` 失效逻辑合并设计 |

验收（阶段 1 目标）：单次快照 ≤ 100 ms、载荷 ≤ 15 KB；10 步任务模型往返 ≤ 3；相比基线总时长下降 ≥ 50%。

### 阶段 2：权限与上下文治理（1 周）

| 编号 | 改动 | 依据 | 预期 |
| --- | --- | --- | --- |
| S2-1 | **浏览器工具分级**：`tabs/snapshot/wait/diagnostics/screenshot` 归只读（不审批、不 journal、不去重）；`navigate/act/batch` 保持写 | RESEARCH-023 P0-4 | 默认权限下每步不再点审批；同轮重复快照不再被误拒 |
| S2-2 | **大结果落盘**：工具结果超阈值写受管文件，回「路径 + 分段读取提示」 | MiMoCode `truncate.ts` | 快照/长文本不再撑爆历史 |
| S2-3 | **轮次上限分层**：批量生效后把「8 轮固定」改为按任务类型/预算动态，并给「继续」明确语义 | 当前 8 轮/8 次/24 次 | 不再出现「走到第 9 步就断」 |
| S2-4 | **归属模型**：补 `openedBy`，`release` 交还页面而不关闭，`handOff` 后停止自动输入 | ego lite TaskSpace | 用户接管体验对齐 |

验收：默认 `platform:limited` 下做一次 10 步任务，审批次数 = 0（写操作按策略单独计）。

### 阶段 3：架构（需单独立项评审）

| 选项 | 收益 | 代价 | 建议 |
| --- | --- | --- | --- |
| S3-1 注入脚本生成 aria 快照，替代 `getFullAXTree` | 快照降到 10 KB / 10 ms 量级，可完全绕开整树读取 | 注入脚本属宿主代码，需安全评审与版本固定；跨源 iframe 仍受限 | **优先验证**：不改进程模型，收益接近阶段 1 总和 |
| S3-2 独立 Chromium 进程 + 侧栏显示同一页面 | CDP 离开 UI 主线程；可直接用 Playwright 生态 | 包体增大；「可见=受控」的显示/输入同步要重做；FEAT-030 安全边界需重论证 | 阶段 1/2 达标后再评估 |
| S3-3 保留 WebView2，仅把 CDP 调用合并/异步化 | 改动小 | 仍受 UI 主线程约束，只能缓解 | 作为 S3-2 的过渡 |

### 阶段依赖与「不建议现在做」

- 阶段 1 是唯一「投入小、收益大、不动安全边界」的组合，建议先做。
- **不建议**照搬 ego lite 的「Agent 写任意 JS」：这与 LLD-FEAT-030 §2「CDP 仅宿主内部，工具层没有任意 evaluate／CDP」直接冲突，且会把网页内容升级为可执行指令。
- **不建议**在没有基线的情况下直接上独立浏览器进程：包体与显示同步的成本高，收益被阶段 1 部分覆盖。

## 7. 与 RESEARCH-023 慢因清单的对应

| RESEARCH-023 | 阶段 1/2 对应 | 是否闭环 |
| --- | --- | --- |
| P0-1 每步读整棵 AX 树 | S1-2、S1-3、S3-1 | 阶段 1 缓解，S3-1 根治 |
| P0-2 动作后强制全量快照 | S1-5、S1-7 | 闭环 |
| P0-3 CDP 回 UI 主线程 | S3-2 | 阶段 1 不解决，需架构 |
| P0-4 浏览器工具当写工具 | S2-1 | 闭环 |
| P0-5 每动作一次模型往返 | **S1-1** | 闭环 |
| P0-6 固定轮询/sleep | S1-6 | 闭环 |
| P1-1 快照字段冗余 | S1-2 | 闭环 |
| P1-2 截图必须可见 | 未纳入本方案 | 待单列 |
| P1-3 layout 观察器风暴 | 未纳入本方案 | 待单列（前端独立） |
| P1-5 工具结果无截断 | S2-2 | 闭环 |

## 8. 怎么证明达标

- 四指标：单次快照耗时/字节、10 步任务模型往返次数、10 步任务总时长、审批次数。
- 对照方法（RESEARCH-023 §9.4）：同模型、同站点、同任务、同网络；把「模型生成时间」与「工具执行时间」分开记。
- 与 ego lite 的对比只能做**行为对照**（同任务跑它的官方 Skill），不能声称复现其内核。
- 厂商基准（398s／93.5%／$1.64）只作参考量级，不作为我们的验收阈值。

## 9. 需要用户决策

1. 是否授权把阶段 1（S1-1～S1-7）转成 LLD 与设计、进入实现？
2. `browser_batch` 的动作集合边界：只允许 click/fill/press/scroll/navigate/wait/snapshot，还是允许「同页内条件分支」？（后者接近脚本，需重新评估安全）
3. 是否同意 S2-1 修改浏览器工具的只读/写入分类（会动现有安全策略与测试）。
4. 阶段 3 的 S3-1（注入脚本生成快照）是否允许先做一次原生可行性实验。
5. 是否允许安装 ego lite 做同机行为对照（闭源，仅行为观测，不逆向）。

## 10. 本轮执行记录

| 步骤 | 状态 | 证据/限制 |
| --- | --- | --- |
| 读取现有调研与浏览器实现 | 已执行 | RESEARCH-023、LLD-FEAT-030、`src-tauri/src/browser/*` |
| 核验 ego lite 开源部分 | 已执行 | 固定 `56589ea8`；读 `README.zh-CN.md`、`skill-body/SKILL.md`、`snapshot-result.ts`、`driver/observe.ts`、`page-ledger.ts`、`page-ref-registry.ts`、`public-api-schema.ts` |
| 核验官方文档 | 已执行 | [快照文档](https://lite.ego.app/document/en/docs/snapshot)、[快速开始](https://lite.ego.app/document/en/docs/quick-start)、[官网](https://lite.ego.app/) |
| 核验 DSH 生态接入 | 已执行 | `omdsh-dev/dsh-ego-browser` 固定 `7802c586`，读 README（35 工具、观察窗、自愈） |
| 安装／运行 ego lite | 未执行 | 本轮为只读调研；其浏览器本体闭源 |
| 同机基准对照 | 未执行 | 需用户授权安装；且需固定模型与任务 |
| 源码/设计/配置修改 | 未执行 | 仅新增本报告、更新导航与参考索引 |

## 11. 参考来源

- [ego lite 官网](https://lite.ego.app/)（定位、官方基准数字）
- [ego lite 文档：Snapshot](https://lite.ego.app/document/en/docs/snapshot)（三档作用域、iframe/shadow、ref 用法）
- [ego lite 文档：Quick start](https://lite.ego.app/document/en/docs/quick-start)（Skill 安装、Space 机制）
- [citrolabs/ego-lite](https://github.com/citrolabs/ego-lite)（MIT；固定 `56589ea8`；`ego-browser` 运行时与 Skill）
- [omdsh-dev/dsh-ego-browser](https://github.com/omdsh-dev/dsh-ego-browser)（GPL-3.0；DSH 接入实践）
- [citrolabs/ego-browser-benchmark-framework](https://github.com/citrolabs/ego-browser-benchmark-framework)（可复跑的对照框架，未运行）
- 本项目：[RESEARCH-023](RESEARCH-023-侧栏浏览器AI操作性能调研.md)（慢因清单与合成基准）、[LLD-FEAT-030](../LLD/LLD-FEAT-030-会话浏览器实施方案.md)（安全边界）

## 12. 变更记录

| 日期 | 变更 | 依据 |
| --- | --- | --- |
| 2026-12-03 | 新建本报告；拆解 ego lite 六个机制，给出四方对比、可吸收/不可吸收清单与三阶段汇总方案 | 用户本次调研与方案诉求；只读核查 |
