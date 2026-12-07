# DB-CR107-FEAT025：来源转换与管理回执

- 日期：2026-11-27；唯一 Feature [FEAT-025](../Plan/Feature/FEAT-025-平台主代理运行时.md)，关联 [CR-107](../PRD/CR-107-Agent能力闭环开发授权与范围.md)、[STORY-093 AC-07/08/09](../Plan/Story/STORY-093-分层摘要与安全原文找回.md)、[结果与管理来源补充方案](../LLD/LLD-CR107-FEAT025-工具结果与管理来源补修.md)。
- 状态：增量源码已落盘，隔离验证中；当前结果以本域验证报告为准，不代表用户库已迁移或已验收。
- 实现位置：[platform_context.rs](../../src-tauri/src/commands/platform_context.rs)、[platform_context_runtime.rs](../../src-tauri/src/commands/platform_context_runtime.rs)。复用 [DB-CR071](DB-CR071-平台会话摘要与回放.md) 的 message、session_context_turn/state/block，不改原历史正文／ID／hash。

## 1. 来源转换记录

`session_context_scope_transition` 记录宿主已核验的来源连续性。它允许旧指纹沿有效链恢复审计，不给旧知识或文件正文新授权。

| 列 | 定义 |
| --- | --- |
| sessionId | TEXT NOT NULL，引用 session(id)，ON DELETE CASCADE；只取宿主会话身份 |
| fromHash / toHash | TEXT NOT NULL，转换前后来源指纹；历史指纹不 UPDATE |
| userMessageId | TEXT NOT NULL，引用 message(id)，ON DELETE CASCADE；应用层再核对该行属于本 session 且 role=user |
| operationHash | TEXT NOT NULL，绑定宿主操作／原轮次／规范参数／回执；与 journal hash 分工不同 |
| receiptHash | TEXT NOT NULL，绑定精确持久或宿主成功回执 |
| createdAt | INTEGER NOT NULL，追加时间 |
| managementJson | 本次新增 nullable TEXT；NULL 继续表示原知识写入回执边，非 NULL 表示受检管理或版本边 |

主键 `(sessionId,fromHash)`；唯一索引 `idx_scope_transition_operation(sessionId,operationHash)`。恢复要求到当前 scope 的单一、无环链，最多 256 条；分支、缺原轮次、损坏、超预算或错会话均失败关闭。单条管理 JSON 最多 2 MiB，不能借超长记录放宽核验。

旧 NULL 边按 `kb_ai_operation` 的项目＋库＋request 三元键、动作、规范参数 hash、succeeded 回执及实际源版本契约核验；有对账、unknown/partial、旧请求或额外版本推进的操作不能建立新边。管理边复用 `platform_operation`，要求同会话、原 user turn、工具和 operationHash 的 `state=succeeded`。unknown 仍受独立未对账保护，版本激活不消除它。

## 2. managementJson 的版本与事实

| 字段 | 定义 |
| --- | --- |
| version | 现行 1；不接受未知版本 |
| scopeRule | 1=原完整源算法，2=当前绑定范围算法；旧 version 1 JSON 缺此字段仅按 rule 1 解释 |
| tool / callId | create_project、create_kb、update_project、set_kb_grant 的原调用；版本边为固定宿主 scope_projection／__host_scope_projection__，不是 AI 工具 |
| args / result | 本次宿主实际调用的规范参数与原成功结果，不从模型自然语言补造 |
| before / after | 完整来源 seed；包含身份、Feature 源、当前根、各项目根、库及授权修订、技能配置。管理后只允许指定动作的精确变化，其余完整字段保持一致 |
| journalHash | 绑定工具名与规范参数，匹配 platform_operation 的原 turn；版本边只作固定输入指纹，不虚构业务 journal |
| requestedRoot | 项目操作的宿主已解析根；没有根操作时为 NULL |

`receiptHash` 为精确 result JSON 的稳定 sha256；管理 `operationHash` 再绑定原 user ID、工具、journalHash 和 receiptHash。恢复重算这些字段，复查完整 seed 的预期差异和成功 journal；JSON 本身、单独 hash 或单独 succeeded 都不构成放行。

## 3. scope 算法的兼容激活

rule 1 保留原完整来源 seed 的 hash，现有 transcript／summary hash 不改写。rule 2 对同一 seed 按当前会话的真实绑定取范围，再以 `sourceRule=context-bound-sources-v2` 标明算法：保留会话／项目／Feature／角色／当前根、当前项目已有授权记录及对应库、与当前根重叠的库、当前项目根和技能来源。无关项目根、其他项目授权和未授权且不覆盖当前根的库不再单独使该会话失效；覆盖目录、当前授权或当前 Feature 的变化仍受栅栏保护。

第一次接纳新 user 时，同一事务重新核对旧完整来源、历史原文 hash、摘要 CAS 和取消状态，插入 user 后追加同一完整 seed 的 `scope_projection` 边：fromHash 按 rule 1，toHash 按 rule 2，before=after。该边不执行业务、不改权限、不改绑定、不需要业务 journal；只能绑定本会话已接纳的 user。任一失败使 user、摘要提交和版本边一并回滚。已经激活 rule 2 的会话不重复追加版本边；来源已失效的旧会话不猜补迁移。

后续管理 fence 固定调用时 rule；普通管理边的前后 hash 使用同一 rule。新建无授权库／其他项目使当前 hash 保持不变时，仍核验精确完整 seed 差异、结果与成功 journal，且无需额外写转换边。合法撤权／改当前根则登记精确边，并隔离受影响历史内容。

## 4. 审计与模型投影分开

原 message／transcript／scopeHash／sourceHash 始终保留。迁移前缺少统一可信路径来源的文件工具往返、解析注入、助手转述和包含它们的摘要，在准备模型或摘要请求前即过滤；纯用户正文保留。激活轮次新引用须已走现行可信读取，迁移边不删除该轮合法新引用。

撤权或知识修订转换的旧知识内容、文件检索往返及其转述／恢复交换从模型投影、search_context/read_context 和大结果暂存找回中隔离。当前根移动隔离旧文件来源，继续保留仍有授权且无变化的独立知识源。转换链证明历史审计连续性，不能使旧原件或旧摘要重新变成当前授权资料。

## 5. 迁移、恢复与回退

`platform_context::migrate` 先 CREATE TABLE/INDEX IF NOT EXISTS，再以 pragma_table_info 检查并仅在缺列时追加 `managementJson TEXT`。旧行保持 NULL；不重建原表，不修改旧 hash 或真实业务记录。本轮不改全局 DB 初始化序列、供应商／工具／项目 schema。

迁移前可用项目既有 SQLite 整库备份。回退保留增量列、转换记录和原历史；旧软件忽略新字段并继续严格按自身规则读取，不能保证旧软件能恢复新 rule 2 会话，也不自动重新执行未知操作。需要继续旧版时保留新库备份，另起新会话；不 DROP 字段或倒写旧 hash。

管理 JSON 包含用户目录、参数与结果，隐私等级与会话历史相同，不写凭证、不上传、不在普通日志输出完整 seed。实际验证限隔离 SQLite 和本机协议夹具；生产／真实用户数据迁移未执行。

## 6. 验证义务

定向检查包括 additive/幂等/NULL 行与级联、rule 1 旧 JSON 恢复、新 user 与版本边事务回滚、重复激活、原 hash 不变、当前范围与无关范围分离、精确管理后置事实、撤权／改根及摘要隔离、MCP unknown 持久保护。正式源码变化后旧测试不代当前结果；构建与执行日志由本域验证报告登记，最终桌面／stdio 整链由协调者在同一候选复验。
