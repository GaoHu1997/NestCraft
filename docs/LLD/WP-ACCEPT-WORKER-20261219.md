# WP-ACCEPT-WORKER-20261219：FEAT-019 worker 验收诊断

- 身份：`NestCraft@D:/github/AI_Delelovelop + FEAT-019`；独立执行代理 `worker-f019`，协调者 `lead`。
- 层级／授权：主代理转达用户授权“执行验收，问题直接编码修复，只要结果”；本包只限 FEAT-019 非 UI 验收、测试修复和有实证的最小非 UI 产品修复。不提交、不发布、不跑 release、网络或真实配置。
- 基线：HEAD `52095c79edf85ff4cf04d250bf0934c2718f83f5`；接手时本域 worker 测试无差异。README、CR 脚本、Composer、临时文件和截图等已有他人差异全部保留。
- 范围：`execution_worker_host_tests.rs`、同 FEAT-019 相关测试及本包／验证记录。共享产品权限函数如需修改，先向协调者给出实证与方案；不缓存、缩减或跳过现有安全检查。
- 需求／方案：[FEAT-019](../Plan/Feature/FEAT-019-依赖调度与受管执行.md)、[STORY-141](../Plan/Story/STORY-141-跨批次与跨特性前置产物消费.md)、[现行消费 LLD](LLD-CR111-FEAT019-跨批次与跨特性前置消费.md)、[worker 门禁 LLD](LLD-CR107-FEAT019-真实执行与义务门禁.md)。不提升 Feature／Story 全量状态。

## 必需义务与验证

| 编号 | 原要求／范围 | 方法与结果登记 |
| --- | --- | --- |
| AW-01 | STORY-141 AC-04～06：生产树清理后仍只读精确冻结归档；绑定源／计划／原授权／attempt／fence／副本 | 原 `frozen_host_*` 成功、旧冻结用例；保留字节一致断言 |
| AW-02 | AC-07：在线停用、停止、原授权撤销后拒绝更多字节并停止 Job 整树 | 原用例；保留 12s deadline、真实 refusal 与 late-bytes 不存在断言，不放宽权限／超时 |
| AW-03 | AC-10／CR107-E19-02：不继承原生配置、不扩大工具／Feature／文件权限；预启动拒绝无 ticket／MCP | 原非忽略 worker_host_tests 串行组；真实 Codex／固定旧 App 未在本次授权内，保留忽略，不伪造通过 |
| AW-04 | 区分 debug 测试宿主性能、EXE hash、源／权限复检与产品失败 | 新增显式 ignored 本地诊断：测当前 EXE pin、工作区 FEAT-019 manifest、临时小源 compile/validate；修前与 opt1 日志完整保留 |
| AW-05 | 仅隔离临时 Git／SQLite／CAS／本机子进程；全量和 UI 不代签 | 不触真实配置／网络；UI-SCROLL-001 不适用（无渲染／滚动区域变更）；DB 复用原测试结构，无迁移 |

## 实施前方案与恢复

1. 不重复协调者正在运行的 revoke 单项；先读取完整外层和残留 fixture stderr。
2. 已确认首因是 `artifact_publication_list` 的 12s RPC 超时，后续缺 `consumed-output.txt` 为次生错误。不是撤权后清理安装副本，也不是 ACK/barrier 死锁；这些早期推测已撤回，不据此改代码。
3. 用独立 ignored 测试分别量 EXE pin、工作区 FEAT-019 manifest、隔离小 manifest 编译与校验。该诊断已在 opt1 test EXE 通过；结果见验证报告，不代表 worker AC 通过。
4. 命令级 `profile.test.package.agent-workbench.opt-level=1` 只优化主包测试构建；依赖／发布 profile、debug assertions、12s RPC deadline 与权限检查保持原样。Cargo.toml 未修改。构建期间 FEAT-031 runtime 有新写入，opt1二进制runtime源绑定时序不确定，详验证报告。
5. 用该 EXE 对原 revoke exact 单项运行一轮；不跑慢速 worker_host_tests 整组。无论单项结果如何，本包不放行Feature整体，完整日志保留，不删除原失败。

## 检查点

- 2026-12-19：原 revoke 由协调者单独运行，313.87s，exit101，0/1；外层证据 `docs/tmp/acceptance-worker-revoke-20261219.log`。子进程 initialize 2277ms、tools/list 10469ms、publication_list 12006ms timeout，未触发撤权。详[记录](../Test/REPORT-ACCEPT-WORKER-20261219.md)。
- opt1 no-run 构建 exit0（6m36s），性能诊断 exit0（8.01s），exact revoke exit101／0过1失败（263.07s）；首个内部失败为 `tools/list` 12,013ms timeout，外层次生错误为 `consumed-output.txt` 缺失。完整证据与版本边界见验证报告。Cargo 已交 FEAT-031，worker代理不再启动Cargo。
