# LLD-CR114：统一 runtime 入口与新建默认执行包

- 身份：`projectId=a387421a-3117-4522-bc4c-9c2c059fdb4c + featureId=FEAT-025`；唯一[STORY-098增量](../Plan/Story/STORY-098-会话框顶部运行栏.md#cr-114统一-runtime-入口与平台默认)；[CR-114](../PRD/CR-114-会话统一runtime入口与平台默认.md)／[UI-CR114-v1](../UI/文档/UI-CR114-会话统一runtime入口.md)。日期2026-11-30。
- 当前状态：**已实现，验证中**。用户明确「授权你开发」；初始设计登记之后，主执行者已实装原型，在内嵌浏览器实际操作新会话、帆船Logo菜单及切Codex，再实施软件与隔离预览。截图compositor超时，完整视觉与滚动等未验证，不等同验收。本子任务只同步八份文档，不修改原型／源码。
- 初始基线：main，HEAD `76e6a4e1e13d0b5078dcb91f4bf8bd2d776ce241`；存在他人未提交改动，非干净基线。当前实现版本／差异指纹及资源hash待执行者实算，未提供不猜造；不替换安装版、不提交／推送。

## 1. 必需源与边界

| 源 | 本次约束 |
| --- | --- |
| AGENTS.md §5／§6.3.1／§6.3.3／§7.2.1 | 单Feature、先设计后软件、逐AC与视觉证据；本子任务仅文档 |
| CR-114／STORY-098 AC-CR114-01～12 | 需求／AC单源；收尾明确仅项目新建platform，非项目仍CLI，菜单「运行时」／平台「栖造 NestCraft」 |
| UI-CR114-v1 SC-114-01～09 | 已实际操作部分原型后实施软件；完整状态、截图、hash和成对视觉仍待补，不反向把软件截图冒充设计 |
| UI-CR079-v1／UI-CR069-v2 | 未被本CR替代部分继续继承，历史确认和验收不改写 |
| [UI-CR049-v1](../UI/文档/UI-CR049-滚动条按需显示.md#1-视觉与交互基准开发必读)／[CR-049](../PRD/CR-049-滚动条仅在滚动时显示.md) | UI-SCROLL-001 v1、700ms；动态列表、嵌套和输入保持必验，源指纹沿规范链接，未重算 |
| [DB-CR069 §2](../DB/DB-CR069-会话运行通道与派发记录.md#2-sessionrunner-字段)／[CR-047](../PRD/CR-047-单特性执行与需求设计防遗漏.md) | 复用cli/platform及原缺省，无schema或迁移；恢复重读源、版本与writer状态，缺证不静默放行 |

## 2. 初始只读事实与实现登记

初始读取时，ComposerHat左侧仍有分段；ModelPicker分离runner／CLI菜单且平台隐藏CLI入口；ChatPanel runnerDraft默认cli，`createSession`与首发／配置／目标共用，CLI换CLI另建为独立路径。这些是修改前事实，不作为当前软件仍如此的结论。后端 `chat.rs:350-354` 缺省cli、`chat_session_update:413-438` 有消息拒绝与运行锁保留，本CR不修改后端。现有帆船资产为原型brand-assets-v2/logo-sail.png、软件/brand/logo-sail.png，不改资产。

| 阶段 | 实际文件／状态 | 职责 |
| --- | --- | --- |
| P原型 | `docs/UI/workbench-v4/ai.js`、`cr069.js`、`main.js`、`office-ai.js`，已由主执行者修改 | 去左分段、底部单菜单／帆船、项目默认、共用输入与动作；只演示，不执行真实业务 |
| 继承 | `docs/UI/workbench-v4/ai-anchors.js`，本CR未实际改动 | 继续继承原锚点／锁／回焦机制；从初始拟修改清单调整，不虚报改动 |
| S软件 | `src/modules/chat/ModelPicker.tsx`、`ComposerHat.tsx`、`Composer.tsx`、`ChatPanel.tsx`，已由主执行者修改 | 单入口、灰帽右侧、参数及项目新建／切换逻辑 |
| 验证夹具 | `src/smoke/design-preview.ts`，主执行者修改现有夹具 | 隔离软件预览，不等于真实Tauri／模型／CLI／数据库 |
| D文档 | CR-114 PRD、UI-CR114、本文、STORY-098、FEAT-025、docs/README.md、docs/需求汇总.md、docs/UI/文档/设计资源索引.html | 本子任务仅这八份，保留他人内容与历史 |

office-ai.js是实际共用输入原型接入，不据此扩到其他Feature业务；不修改src-tauri、API／数据库默认、权限、工具、真实worktree、共享CSS／overlay、依赖或安装包。后续若再需范围外变更，先核定，不能借收尾越界。

### 2.1 创建与切换契约

1. 仅项目的显式新建固定 `runner:'platform'`，项目首次空白同样默认platform；非项目新建仍CLI。无当前会话的首次隐式创建使用用户当时所选runner／cliId，不能用异步setState旧闭包覆盖；首发前配置／目标引发的创建亦遵循当时选择。
2. 单菜单目标平台为runner=platform，具体CLI为runner=cli＋目标cliId；已建空会话配置成功后才更新选中，发送前保持一致。保留创建去重、scope／session归属保护，失败不伪成功、不丢草稿。
3. CLI→CLI不附无意义runner变更，沿用applyCfg及非空另建确认，确认的专用创建显式cli＋目标cliId；不被通用项目新建platform覆盖。跨runtime非空仅提示新建，不自动搬历史。
4. 执行锁、运行复检、有消息／binding保护和后端权威拒绝保持；无模型只影响发送与引导，不禁平台runtime选择、不自动回退。保留权限／模型／思考分流，现有设置若无深链则给路径，不增加App级plumbing。

## 3. 完整AC／文件／验证映射

AC全文单源在STORY-098。下表P文件基址为docs/UI/workbench-v4，S文件基址为src/modules/chat；所有夹具观测来自2026-11-30主执行者回报，文档编辑者未重跑。**部分覆盖不等于AC整体通过**，缺证项保留。

| AC／场景 | P文件 | S文件 | 验证义务／当前结果 |
| --- | --- | --- | --- |
| AC-CR114-01／SC-01、07 | ai.js、office-ai.js | ComposerHat.tsx、Composer.tsx | 原型实看去分段、保留分支／worktree；有无长分支、浅深窄成对图待验，部分覆盖 |
| AC-CR114-02／SC-01、02 | ai.js、cr069.js、main.js、office-ai.js | ModelPicker.tsx、Composer.tsx | 固定入口及菜单切Codex已操作，软件Logo naturalWidth868；全候选／空CLI和成对截图待验，部分覆盖 |
| AC-CR114-03／SC-01 | cr069.js、main.js、office-ai.js | ChatPanel.tsx | 项目新建平台、CLI另建后再新建平台已预览；首次空白选CLI首发／配置先建／目标先建及非项目默认未回报完整验证，部分覆盖 |
| AC-CR114-04／SC-03 | main.js、cr069.js | ChatPanel.tsx | 隔离预览旧Claude重开已覆盖；真实数据库／历史前后比对未验，不称真实数据已验证 |
| AC-CR114-05／SC-02 | cr069.js、main.js | ModelPicker.tsx、ChatPanel.tsx | 隔离预览空会话双向切换；延迟／失败／快速选择／真实首发未验，部分覆盖 |
| AC-CR114-06／SC-03 | cr069.js、main.js | ModelPicker.tsx、ChatPanel.tsx | 合成预览非空跨runtime拒绝且历史保留；原型提示与AC句式一致，软件 `ChatPanel.tsx:1338` 为「已有消息或绑定的会话不能切换运行时；请新建会话」，文案偏差待处理；真实后端／有绑定边界未验，部分覆盖 |
| AC-CR114-07／SC-04 | main.js、cr069.js | ModelPicker.tsx、ChatPanel.tsx | 预览Claude→Codex确认另建；取消／创建失败／空CLI原地更新请求证据待验，部分覆盖 |
| AC-CR114-08／SC-05、07 | main.js、cr069.js（继承ai-anchors.js） | ModelPicker.tsx、ComposerHat.tsx、ChatPanel.tsx | 运行／待审／子任务／cfg锁、菜单打开后加锁及后端拒绝未回报验证，未验证 |
| AC-CR114-09／SC-01、06 | cr069.js、ai.js、main.js | ModelPicker.tsx、ChatPanel.tsx | 无模型／CLI为空／加载失败、设置引导及无回退未回报验证，未验证 |
| AC-CR114-10／SC-05、06 | ai.js、cr069.js、office-ai.js | ModelPicker.tsx、Composer.tsx、ChatPanel.tsx | 权限／模型候选回归与边界审查待完整证据；不因构建通过判通过 |
| AC-CR114-11／SC-07、08 | ai.js、office-ai.js（继承ai-anchors.js） | ModelPicker.tsx、ComposerHat.tsx、Composer.tsx | 预览Escape收起回焦、所测菜单横界349～649／可用边界996；完整主题／视口／成对视觉未验，部分覆盖 |
| AC-CR114-12／SC-08、09、UI-SCROLL-001 | ai.js、cr069.js、office-ai.js（继承共享scrollbar／ai-anchors） | ModelPicker.tsx、Composer.tsx、ComposerHat.tsx、ChatPanel.tsx | 长列表／嵌套／700ms动态显隐、输入草稿／光标／选区／撤销专项均未验证，不豁免 |

### 3.1 UI-SCROLL-001 v1动态专项

runtime弹层／CLI长列表、模型／分支长列表、超高textarea分别记录：初始隐藏→实际目标滚动显示→连续保持→末次scroll后700ms隐藏；静止hover／focus不唤醒，嵌套父层不误触发，动态挂载／无溢出／浅深窄屏覆盖。保留原overflow、轨道／正文宽、内容／位置、原永久隐藏横条。

在长草稿设定光标／选区，滚动并开关菜单、不切会话，验证文本、光标、选区、撤销、原生输入和既有保存；不重建输入区、不用禁滚／切宽／测试隐藏样式。必须有可判读同条件P/S动态序列／录像及时间、浏览器／WebView、版本记录；class、几何或构建不能代验。当前全专项未验证，截图超时不记通过。

## 4. 实际验证与尚未完成的门槛

- 主执行者原型实看：固定入口→预约服务→新会话默认栖造→运行时菜单→Codex；左分段移除、分支／worktree保留。2026-11-30隔离探针沿唯一公开入口复现项目→AI侧栏→新会话→帆船runtime菜单，并生成 `docs/Test/cr114-browser/prototype-ai-chat.json`、`prototype-ai-chat-1440x900.png`、`prototype-ai-runtime-menu-1440x900.png`；仅为1440×900浅色合成原型证据。
- 软件隔离预览：旧Claude重开、项目新建平台、空会话双向切换、非空跨runtime拒绝保留历史、Claude→Codex确认另建后再次新建平台、Escape回焦；Logo naturalWidth868，菜单横界349～649／可用边界996。不能将这些读数充作完整视觉。
- 直达 `workbench-v4/index.html?demo=ai` 路径仍复现 `ReferenceError: CR069 is not defined`（`ai.js:656`，`cr069.js` 晚于 `main.js` 加载）；未改正式脚本加载顺序，改用固定公开入口完成有效采集。预览同时记录 CSP 阻止 Vite WebSocket 的日志。
- `npm run build` 已有一次 exit 0（构建作业 `pwsh-b1aee339951c43a0`）；本轮只改临时探针，未改正式源码，未重复构建。
- 截图compositor超时；本次原型探针截图已生成，但软件正式截图／录像、资源hash仍未齐。完整成对视觉、动态滚动／输入保持、真实Tauri、真实模型／CLI／数据库均未验证，不自动调用真实外部服务补测。
- 后续定向补AC缺项，再按实际版本复查构建；所有证据绑定资源hash／实现版本和同条件数据／主题／视口，逐项填通过／失败／未执行。不得以首轮构建或局部功能代替视觉，也不以CR-069／079历史验收覆盖。

## 5. 检查点与待填证据

| 项目 | 当前事实／下一步 |
| --- | --- |
| 授权／身份 | 固定FEAT-025；用户「授权你开发」；本子任务只文档，后续无打包替换／提交权限 |
| 版本 | UI-CR114-v1；实现及预览夹具已变，hash／差异指纹待实算；初始HEAD不代表当前完整工作区 |
| 执行文件 | 初始计划ai-anchors.js，实际改office-ai.js；软件四文件＋现有预览夹具已登记，ai-anchors仅继承 |
| 证据 | 待最终复查结果／日志、逐AC剩余分支、P/S成对截图、700ms及输入专项动态证据、真实桌面／运行链路；未提供不猜造 |
| 文档检查 | 编号无占用已核验；收尾同步后定向diff／空白检查，由实际结果确认；不运行或新增软件测试资源 |
| 恢复 | 重读源、当前状态和差异，确认旧writer后再写；不覆盖他人改动，不迁移／替换安装版／破坏性回退 |

下一步保持验证中：补齐上述缺项与版本证据，截图限制未解除则如实阻塞视觉验收；不得写已完成、视觉一致或用户已验收。
