# CHECKPOINT-WP13911：普通会话后端

2026-12-04，`com.agentworkbench.app / FEAT-011 / STORY-176 / wp138_chat`。用户「授权开发」覆盖首期，来源 [WP-CR139](WP-CR139-单特性执行与验收清单.md)。本上下文仅 FEAT-011，源码边界为 external_chat 模块、chat.rs/chat_binding.rs 门禁、db.rs 本包迁移和 commands/mod.rs 两个声明。SDK/模型路由/供应商/前端归其他包，未回退已有修改。

HEAD `d18da4bb522b3d2055150b88818f5f785e15b482`，分支 codex/provider-integration-research，接手时正式源码清洁。本包全部准入和未提交源以 [验证报告](../Test/REPORT-WP13911-普通会话协议与持久保护后端验证.md) 的指纹复核。

| 工作 | 状态 | 证据 |
| --- | --- | --- |
| 授权/需求/设计/DB源读取和写入权 | 已登记 | STORY-176、LLD-CR139 §4～9、DB-CR139-v1、UI-CR139-v1、WP及UI-SCROLL-001/CR-049原文 |
| DSH 账本、迁移、删除/重建拦截 | 已实现、定向通过 | 同事务用户消息+pending；双身份未决；CAS解除；删除最小tombstone；8个SQLite合同 |
| ACP/ZCode framing、三目标候选与轮次 | 已实现、定向通过 | 最终31个正式库用例；原生进程驱动和版锁仍未核验 |
| 上游受检接线 | 已接线 | 目录descriptor/readiness与包14实际ensure_external_chat_release；当前始终不可发送 |
| 独立审查 | 三项已修正并复验 | 同ID审批、坏型工具结果、DSH失败后关闭；独立3/3 |
| 旧行为 | 定向通过 | chat37、binding23、Grok7、DB11，共78个不同用例 |
| 正式界面/真实CLI/部署 | 未执行 | UI准入及成对动态滚动证据缺；真实发行、账号、费用和协议证据未齐；未推送、合并、发布或运行真实库迁移 |

Story 保持开发中（独立后端），所有 AC 必须按验证报告逐条审阅，不把109个定向用例计为11条完整AC已通过。UI-CR139-v1 浏览器证据未齐，UI仍不进入正式编码。滚动采用 UI-CR049-v1 / UI-SCROLL-001，规范指纹 `B614AE94CDE47545FC7240145B942D64567331D7F74AA59FD4982051F0F7B67E`，CR-049 `FA02FFC64E7A51E024E8B4E2122AFF70D82D7615FF3FDBFAC640FA4E6A6FBEE2`；现阶段无受影响滚动区域。

没有本包拥有的真实 CLI 进程、外部未收敛输入或付费调用。测试库均临时独立。真实驱动开放前须根据安装数据命名空间取得可靠独占、首轮CAS原生ref、prepare_external_launch与confirm_before_prompt模型权限确认、按session与binding完整未决门禁、实际停止/恢复/审批与持久事件回写。消息metadata合并与用量目前是候选原语，未接正式历史/统计。DSH删除tombstone后解除需新增受检核验流程，目前不可从UI解除。