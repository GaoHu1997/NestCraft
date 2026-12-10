# LLD-BUG052-FEAT011：事件与归档契约

- 日期：2026-12-08；归属：FEAT-011／[STORY-032](../Plan/Story/STORY-032-AI会话正式实现.md)，BUG-052-01／02／04，关联FINAL-052／ID-052／R01。
- 来源：[REPORT-024](../Test/REPORT-024-CLI会话总结与事件顺序严格审查.md)；授权和会话例外：[WP-BUG052](WP-BUG052-CLI会话保序与最终交付修复.md)。主代理批准合同及UI-BUG052-v1实施准入后已完成正式源码修改。
- 当前阶段：源码已冻结，验证中；FEAT011实际函数15/15、ChatPanel函数9/9及前端TypeScript／Vite通过，最终Rust整体受并行CR144缺接口阻塞，真实CLI／完整原生／视觉证据边界见[正式报告](../Test/REPORT-BUG052-CLI会话保序与最终正文修复验证.md)。本域按停写交接修改ChatPanel消息片段，保留CR144撤回对账UI与权限成果；无真实历史迁移。

## 1. 最小字段与身份

| 载体 | 字段 | 含义与兼容 |
| --- | --- | --- |
| 主消息ChatEvent：delta／thinking／toolUse／toolUpdate／toolResult／hostSummary／subagent | `turnId?`、`messageId?`、`messageSequence?` | 宿主轮、稳定消息ID、父轮不可变块序号；新CLI路径提供，旧平台事件继续兼容 |
| done | `finalMessageId?: string \| null`、`finalSource?: "model" \| "host"` | 明确本轮最终交付；null表示无已确认最终正文，不能提升中间进展 |
| UiMessage（FEAT-010负责） | 新增`messageSequence?`、`isFinal?`、`finalSource?` | 复用已有`id`、`turnId`、`parentToolCallId`、`agentGeneration`；不再建第二套messageId |
| message.metaJson | `turnId`、`messageSequence`、`isFinal`、`finalSource` | 与live同语义；generation沿用已有`generation`字段，由投影转agentGeneration |
| subagent事件 | 沿用`messageId`、`textMode`、`generation`、`sequence`、`eventId`；新增`turnId`、`messageSequence`、`originTurnId?`、`originToolCallId?` | 现有sequence只表示子事件序号；messageSequence表示父轮卡片位置。origin字段仅跨轮／代追溯原spawn |

普通段第一次append时分配`msg-{turn}-{appendIndex}`及messageSequence，后续delta、快照、终态只更新同一块。检查点写过的segments不splice、不排序、不事后回插；新增卡片用独立稳定ID，其展示位置通过父调用锚点表达。时间戳保持真实时间含义，不伪造时间解决排序。

同轮调用配对身份为`sessionId + turnId + parentToolCallId + agentId + generation`，不能仅匹配toolId。跨轮续接新代的turnId／parentToolCallId指向本次send_input，origin*保留最初spawn；局部子sequence不得拿来给所有父消息全局排序。

## 2. 最终交付与回执确认

- 主协议成功终态确认后，只有最后一次主工具调用之后的非空主正文可成为model final；协议明确的最终正文优先。仅有中间正文、错误、停止或无法确认时不标model final。终态前只能是候选，不由任意assistant或数组尾位推断。
- 最终标记在原消息meta上更新，不移动段、不追加正文副本。done指向同一ID；回读同ID／同标记。宿主补报继续用`kind=subagentSummary`、`source=host`，与模型原文区分；宿主兜底作为最终交付时finalSource=host。存在模型final时，警告／回执不替换它的身份。
- 派发桥在真实dispatch受理时冻结dispatchOrder、父轮和原调用锚点；流式投影随主轮检查点保存。宿主收尾`record_results`只确认同一调用／子卡实际终态、输出和回执，不在最终正文后push新的工具调用对。
- `parentObservedTerminal`继续以wait_cli实际返回给父CLI的同身份／同代终态快照确认；UI收到、流done、子status=done均不能替代。重复回执幂等；未收齐／停止／失败仍按事实产生宿主补报。未派发目标不造调用记录，只出现在明确宿主补报。
- 多目标顺序按实际受理序列，不按allowed目录排序。原调用本身的工具结果可在真实结果时追加；“结束归档确认”不能被当作新发生的派发。

## 3. Claude native持久投影

主Task／Agent的ToolUse是父锚点。首次带`parent_tool_use_id`的子事件建立独立持久system记录：`meta.kind=nativeSubagent`，包含`producerId=claude-native:{turn}:{parentCall}`、`parentToolCallId`、`turnId`、`generation=1`、`messageSequence`、原调用消息ID／序号及子events快照；卡ID与live生成的`subagent-{agentId}-{generation}`完全一致。

FEAT-010将该system记录投影为UiMessage.role=subagent，FEAT-012据其可信父锚点保序，live→snapshot→冷重开同ID合并。meta采用已确认字段`producerId`／`producerTask`／`output`／`status`／`actualCli`／`requestedCli`／`parentToolCallId`／`generation`，id精确为`subagent-${agentId}-${generation}`。SubagentRow保留turnId与父锚点：存在turnId时严格相等；旧行仅限最后user边界内唯一匹配，历史消息不套当前runtime。子事件按原message uuid／block与事件边界建立稳定messageId、eventId及局部sequence，终态snapshot只确认本块。子正文、工具与用量不混入主assistant_text／主用量。父Task结果确认实际完成或失败；主CLI done不虚构子成功。原调用缺失时标未知锚点，不凭时间挪到最终正文之后，不造Task调用。

## 4. Codex代次与跨轮恢复

- 后端已有原生续接准入通过且本轮实际请求resume时，才可从当前session已存nativeSubagent metadata恢复子状态：generation、原spawn锚点、当前代父调用、task、status、output、绑定指纹。fresh、重建、项目／会话／CLI／provider兼容身份或授权不一致不恢复。
- metadata会随ChatMessage返回UI，因此**不在meta中新增原始receiverRef／父native threadRef**。复用sha2将session、父绑定指纹、receiver生成稳定摘要作为opaque `codex-native:`身份；收到后续receiver时同法映射即可查恢复状态，无需持久原始receiver。完整绑定核验仍在后端，不能只凭UI指纹授权恢复。
- 成功接纳一个尚未处理的send_input调用时generation加1，清旧output；本代父调用锚本次send_input。重复started／completed不重复推进；失败的send_input不冒充已执行。spawn首代明确generation=1。
- wait只更新其所观察代次，不推进代；下一主轮仅有wait／send_input时也可匹配已恢复子身份。close保持已有完成事实。旧代／重复事件不能覆盖新代状态；现有前端同代终态防迟到保护继续有效。
- 必需验证：同轮spawn→wait完成→send_input运行→新终态；跨轮／重启resume→wait；重复send_input；旧代迟到；fresh／错绑定拒绝；私有引用不新增外泄。以上未执行项不记通过。

## 5. 责任边界、设计与验证

本域正式文件仅`src-tauri/src/commands/chat.rs`、`chat_codex_dispatch.rs`、`codex_child_dispatch.rs`、`src/modules/chat/ChatPanel.tsx`消息身份／flush／事件／finalize／快照片段、`src/api/index.ts`的ChatEvent及本域tests。FEAT-010负责MessageList的类型、持久投影、显式final与本轮配对；FEAT-012负责sessionRuntime保序／代次和子详情。不要改subagent.rs、platform_agent或跨域实现，不为本缺陷统一重构全平台协议。

无DDL／持久表迁移；扩充message.metaJson，仅处理新事件和已有可核验同绑定记录，不回填真实历史。旧历史缺字段只做有限兼容，不推断未知final。现有平台runtime、审批、停止、权限与CR144成果为回归边界。

UI准入：已按WP-BUG052 §5核对UI-BUG052-v1五例及UI-CR034／122／141继承，实际原型入口和初始展示检查后登记版本并放行实施；视觉和动态验证未签通过。采用UI-SCROLL-001／UI-CR049-v1，SHA-256 `a7cfe6449d07a76b0c83c9f3c6db280a3f42eb4afe00deb4d3882af7ea3fbd7c`：主消息、长工具输出、子详情需要初始隐藏／实际滚动显示／连续重置／700ms后隐藏／嵌套隔离／hover不唤醒／保宽和草稿选区动态验证，设计软件同条件证据未齐不签视觉通过。

### 2026-12-08实际红例

运行`python -I scripts/verify-bug052-f011-core.py`，直接抽取当前StreamOutcome、record_results、codex_collab_events、insert_assistant_messages编译；统计／时长分支拒绝桩，SQLite仅内存，不运行CLI／网络／真实数据。

编译exit0，7项测试2通过／5失败，test exit101：回执末尾追加、重复回执增段、spawn缺generation、send_input缺新generation、持久meta缺messageSequence均失败；既有检查点消息ID幂等与重复send_input去重通过。这是修复前基线，不是软件通过。

源hash：chat.rs `14ee2e0e4756e8de70337d6a52a3599a6e7161eb8a3d86e49e3e2491fde674d8`，chat_codex_dispatch.rs `04111bd61d9cd16eda10f8555c45f8a40eb5626099b7201d66319b21f2480d40`。实际证据目录：`C:/Users/gaohu/AppData/Local/Temp/bug052-f011-core-eq93psqq/`（compile.log、tests.log、result.json，临时保留，可由驱动重建）。Claude持久回放、Codex跨轮恢复、前端／原生／视觉／动态滚动均尚未执行。
