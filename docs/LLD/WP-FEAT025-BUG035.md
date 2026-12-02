# FEAT-025 执行包：BUG-035 平台派发 CLI 生命周期

- 执行身份 `projectId=AI_Delelovelop`、`featureId=FEAT-025`。基线 `7d338fb`，在现有未提交变更上验证。关联 [BUG-035](../PRD/BUG-035-会话CLI固定时长中断.md)、[STORY-129](../Plan/Story/STORY-129-平台主代理派发CLI子智能体.md) 与 [CR-115 方案](LLD-CR115-平台主代理派发CLI子智能体.md)。用户在 2026-12-02 明确「授权编码修复」。
- 范围为平台注册、派发、续接与等待函数的 CLI 生命周期，以及 `cr115_lifecycle.rs` 进程测试。复用既有内存注册表、通知和快照，无数据库变更。独立 HTTP 请求、工具等待上限和编排节点的独立策略沿用各自契约。
- 本执行包没有界面变更或受影响滚动区域，UI-SCROLL-001 不适用。会话的进展提示和原型由 FEAT-011 的工作包负责，对照版本见 [UI-BUG034-v1](../UI/文档/UI-BUG034-原生子代理与CLI运行观察.md)。

| 义务 | 实现与验证 |
| --- | --- |
| AC-BUG035-025-01：首发及续接的进程不因宿主固定时长被终止。实际退出、失败或明确停止仍产生对应终态。 | `subagent.rs` 移除派发的截止时间。`cr115_lifecycle.rs` 以真实隔离进程跨过旧 30 秒最短执行上限后自然结束，并保留异常、手动停止、父轮取消、进程树回收和续接回归。 |
| AC-BUG035-025-02：`wait_subagent` 到达查询上限时返回当前快照，运行状态和后续结果正常更新。 | `subagent.rs` 保留查询期限。真实进程夹具验证短等待返回 `running`，之后同一运行代次自然完成。 |
| AC-BUG035-025-03：新工具定义省略 `timeoutSec`，历史调用仍可提供非负整数，参数没有进程终止效果。 | 保留工具参数兼容解析，所生成的工具定义只提供 `timeoutMs` 给查询操作。静态核对新定义，进程回归传入旧参数。 |

执行步骤已完成：核对接受的需求和现存源码差异 → 更新过期的进程断言并补跨期限回归 → 运行隔离测试并登记结果。旧测试的 `AgentRun.timeout` 字段已删除；旧超时断言改为真实进程持续运行回归。

## 实际验证（2026-12-02）

- `cargo test --target-dir target-cr115 --manifest-path src-tauri/Cargo.toml --test cr115_lifecycle --no-run`：exit 0，现有警告 81 项。编译耗时 48m52s；同机多构建并行。源测试程序 `target-cr115/debug/deps/cr115_lifecycle-fb0ea9e5219e5e49.exe` 的 SHA-256 为 `c41e3628548374fc55db35b3ed2bd4ee9403356dd7a879ef4f709c338952d3ed`。
- `python scripts/run-cr115-windows-tests.py target-cr115/debug/deps/cr115_lifecycle-fb0ea9e5219e5e49.exe --output docs/Test/BUG035-FEAT025-evidence`：exit 0，**11 passed / 0 failed**，61.35s。沿用测试副本加入桌面一致 Common Controls v6 清单的方式，保留源程序。副本执行完删除，仅留 [执行日志](../Test/BUG035-FEAT025-evidence/cr115_lifecycle-fb0ea9e5219e5e49.log) 与 [命令及哈希](../Test/BUG035-FEAT025-evidence/cr115_lifecycle-fb0ea9e5219e5e49.json)。`docs/Test/` 按仓库现行规则忽略，本文件同时保留必要结论以便追踪。
- 新增回归 `bug035_legacy_timeout_and_wait_expiry_do_not_stop_cli`：传入 `timeoutSec=1`，CLI 真实运行 31 秒，越过旧代码夹取后的 30 秒上限。100ms 查询取得 `running`，后续同代次得到 `completed` 与结果正文。通过 AC-BUG035-025-01～03 的执行兼容及查询行为；新 schema 另经源码核对确认省略 `timeoutSec`。
- 同批通过：三 CLI 并发、原生续接、队列代次、模型配置注入、任务槽、失败输出边界、容量限制、手动停止、父轮取消与 Windows 孙进程回收。`rustfmt --check --edition 2021 src-tauri/tests/cr115_lifecycle.rs`、限定变更 `git diff --check` 和新增文档链接检查均通过。
- 验证源码指纹：`subagent.rs` 为 `364B97451C8143E6CB9414965F2A76A8FEF4D395E47F4424B973CAA4CAE7C21B`，`cr115_lifecycle.rs` 为 `09CF0E7FA2B1E96406A13FBD682C319215FB12E27A4B289994800156EC4B26C1`。共享工作区，后续变更需核对证据适用性。
- 限度：未执行付费上游的超长真实 CLI 任务、真实安装版或小时级浸泡；未替换便携程序、未回填数据、未提交。会话进展提示 UI 与普通会话生命周期由其他 Feature 验证，本包不宣称这些通过。状态为待验收。
