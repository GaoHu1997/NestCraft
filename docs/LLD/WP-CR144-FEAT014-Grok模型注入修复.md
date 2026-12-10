# CR-144 FEAT-014：Grok 模型声明修复

- 日期：2026-12-09；projectId：`0df143b3-04ac-4bcb-8e11-dbbaaf106253`；唯一 Feature：FEAT-014；执行上下文：`/root/grok_model_fix`。
- 用户明确授权：“你倒是修啊，登记有什么用”“授权修复”。本次直接正式编码并验证，接续[诊断](../Test/REPORT-CR144-Grok模型注入诊断.md)的模型注入缺口。
- 允许修改：`src-tauri/src/commands/dispatch.rs` 的 Grok 模型配置、`dispatch_grok_model_tests.rs`、独立验证脚本和本域记录。保护现有未提交改动，不修改 ACP、子任务槽选择、真实配置、UI、依赖或部署文件。
- 关联：[STORY-128 AC-STORY-128-CR122-03](../Plan/Story/STORY-128-模型路由组与上下文保持.md)、[STORY-024](../Plan/Story/STORY-024-模型设置供应商卡与会话模型切换.md)模型配置与 CR-144 Grok 补充反馈。复用既有供应商、模型、CLI profile，无数据库结构变更。

## 方案与验收

1. 普通供应商与路由组均生成受管 Grok 模型声明，普通模型严格使用资格校验后的精确 ID、当前端点、容量与显示名；空密钥协议保持通用，实际 secret 仍只注入环境。
2. 普通供应商依据保存的 Chat／Responses 请求格式生成 `chat_completions`／`responses`；路由组继续使用既有虚拟 ID 和网关 Chat 格式，不替换为内置模型或固定成员。
3. 现有 MCP 配置重写保留本轮声明，切换模型不残留旧声明；不额外查询供应商目录作为普通自定义模型注册的前提。
4. 验证普通自定义 ID、带斜杠／引号 ID、两种 API 格式、容量和秘密隔离、停用／无资格拒绝、模型切换及 MCP 重写；真实 Grok 和全库编译由集成层补测，未测不标通过。

本包没有 UI 变更与受影响滚动区域，UI-SCROLL-001 不适用新增实现；保留现有错误呈现和权限。`update_plan` 工具未提供，本表作为持久计划。

| 步骤 | 状态 |
| --- | --- |
| 核对实际源码、授权和方案 | 已完成 |
| 修改普通模型与路由组的共同声明链 | 已完成 |
| 运行生产函数回归并交接集成 | 已完成，本域停写；实装集成由协调层续验 |

## 本域结果

- [派发分支](../../src-tauri/src/commands/dispatch.rs#L518)先承接既有 Claude／Codex／Grok 资格检查；普通 Grok 模型才取对应候选元数据，使用已匹配的 OpenAI 端点和凭据。未更改既有协议族密钥资格、选择顺序或失败处理。
- [共同声明](../../src-tauri/src/commands/dispatch.rs#L991)保留带引号／斜杠的精确远端 ID、已保存 API 格式、容量及显示名。路由组仍通过现有虚拟 ID 和实际 Chat 网关；普通模型不依赖供应商 `/models` 收录自定义名称。本轮声明随既有 MCP 重写传递，不复用上一轮普通或虚拟模型声明。
- [定向验证](../Test/cr144-grok-model-functions/results.json) 7/7 通过（4 条新 Grok 测试、3 条既有协议资格测试）。`node scripts/verify-cr144-grok-model-functions.mjs` 直接编译生产 `models`／`model_route` 模块和声明／MCP 重写的生产函数。`node --check` 与该文件 `git diff --check` 通过。完整 crate、真实 Grok 1.0.100 选模和端到端调用在本域没有验证，未改真实槽位或部署。

## 集成补验

协调层已补 `cargo check --lib` 及 `--lib --tests`，均通过。生产函数脚本另生成可调用的配置输出程序，实装 Grok 1.0.100 在 `/models` 只有内置模型、缓存不含目标模型时，无声明负对照明确返回 `unknown model id`；普通 Chat／Responses 及虚拟路由的生产声明可以确认模型，实际请求格式、模型 ID、正文和结束帧一致。结果见 [正式修复与复验](../Test/REPORT-CR144-Grok模型注入诊断.md#正式修复与复验2026-12-09)。本轮未替换便携版、未运行真实供应商，也不将直接 CLI 等同于完整 Tauri 父子链。
