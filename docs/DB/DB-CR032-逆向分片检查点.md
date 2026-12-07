# DB-CR032：逆向分片检查点与证据回执

关联 [IPC 修复工作包](../LLD/WP-FEAT005-CR032-IPC修复.md)，2026-12-04 用户明确授权修复并直接验证。复用现有 `reverse_analysis_run`、`reverse_source_receipt` 与请求回执，不修改旧候选、源码或接纳记录。

`reverse_analysis_stage` 保存每个阶段经过结构及已发送证据校验的局部提案，主键 `(runId,stage)`，外键 `(runId,projectId)` 引用现行运行。字段为 `projectId,runId,stage,proposalJson,proposalHash,createdAt`。阶段仅供复核与失败定位，不自动发布或接纳；本轮最终提案仍由既有完整语义验证和候选 CAS 产生。用户取消和 fence 失效时拒绝继续写入。

使用幂等建表，历史读取兼容，回退旧程序保留该表，不回放网络。每阶段最多512KiB，最多32阶段；运行声明总发送量上限16MiB（包含实际重试和重放），预览/目标 hash/发送同意绑定该预算。读取回执上限4096，仍按实际完整行、hash和已发送请求计算证据；分阶段移除旧上下文时，不再把未发送的旧正文错误记作本次外发。

验证包括取消后拒绝写阶段、阶段哈希/JSON、真实请求字节归因、旧表回归与后续模型失败仍保留先前阶段。
