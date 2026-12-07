# LLD-BUG046：供应商保存与知识库后台的并发写锁

- 关联需求、Story 与本次设计范围：缺陷 [BUG-046](../PRD/BUG-046-设置获取模型报数据库锁定.md)；Story 增量 [STORY-076 BUG-046 增量](../Plan/Story/STORY-076-模型配置评审调整.md#bug-046-增量)；所属 Feature [FEAT-014](../Plan/Feature/FEAT-014-供应商模型与能力适配.md)。
- 本轮层级：**缺陷定位与修复方案设计**。用户 2026-12-04 反馈的是问题现象，未给出编码授权；本轮只更新需求与方案，不修改正式源码、运行配置、依赖或构建产物。
- 结论先行：让所有前台写事务在**开始时就取写锁**，并为主连接设置 `busy_timeout`。只补 `busy_timeout` 无效，因为 `provider_save` 的失败路径根本不经过 busy handler。

## 1. 当前实现与受影响模块

### 1.1 连接模型

| 连接 | 创建处 | 并发属性 |
| --- | --- | --- |
| 共享主连接 `CONN` | `db.rs:10`、`db.rs:42` | 单例 + `Mutex`，进程内业务命令串行 |
| 知识库连接 `knowledge_connection()` | `db.rs:68` | **每次新建，不取 `CONN` 锁**，与主连接真正并发 |
| MCP 客户端连接 | `ai_tools.rs:109-117` | 子进程/只读消费方，另有 5000 ms 等待 |

`knowledge_connection()` 的设计意图是让知识库长任务不长时间占用全局业务锁；代价是它与主连接进入同一 SQLite 文件的并发写竞争。这是既有取舍，本方案不推翻。

### 1.2 冲突路径

`provider_save`（`providers.rs:272-279`）→ `save_provider_inner`（`providers.rs:298`）：

1. `providers.rs:329` `conn.unchecked_transaction()` → DEFERRED。
2. 事务内先读：`COUNT(*)`（`:330`）、`check_owned_ids`（`:333-335`，每条一次 `SELECT`）、`old_probed`（`:336-342`）、`old_keys`（`:343-349`）。
3. 之后才写（`:351` 起的 `UPDATE` / `INSERT` / `DELETE`）。
4. `providers.rs:415` 在**事务仍未提交**时写受管密钥文件。
5. `providers.rs:416` `tx.commit()`。

WAL 下第 2 步取得读快照；若期间知识库连接提交了写事务，第 3 步的写升级返回 `SQLITE_BUSY_SNAPSHOT`，**该结果不调用 busy handler**。主连接 `busy_timeout` 又是 0，于是立即失败。

### 1.3 受影响面

- 直接可见：供应商保存、获取模型（前置保存）、拖动排序提交、供应商删除、启停。
- 同类潜在：全仓 147 处 `unchecked_transaction()`（排除测试文件），凡「事务内先读后写」且走共享主连接的，都在同一条件下可失败。

## 2. 选定方案

### 2.1 主连接设置 busy_timeout（解决 R1）

在 `db.rs::init_connection` 打开连接后、执行迁移前设置：

```rust
conn.busy_timeout(std::time::Duration::from_millis(5000))
```

理由：与 `ai_tools.rs:111` 的 MCP 连接和 `LLD-CR060` 已确立的跨进程约定一致；5 s 足以覆盖正常快照提交的短暂持锁，又不至于让界面在真死锁时长时间无响应。

### 2.2 前台写事务改为 IMMEDIATE（解决 R2，本缺陷的必需项）

把「事务内先读后写」的入口从 `unchecked_transaction()` 改成：

```rust
conn.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
```

或沿用仓内既有写法 `rusqlite::Transaction::new_unchecked(conn, TransactionBehavior::Immediate)`（`chat.rs:462`、`server_approvals.rs:53`、`kb_snapshot.rs:996` 已在用）。

效果：事务开始即取写锁，冲突进入 busy handler 等待，写升级不再发生，`SQLITE_BUSY_SNAPSHOT` 消失。

首轮至少覆盖：`provider_save`、`reorder_inner`（`providers.rs:464`）、`provider_delete`（`providers.rs:425`）。这三处都在供应商配置的写路径上。

### 2.3 密钥文件写入移出持锁区间（解决 R5）

当前 `write_secrets(&next_secrets)?` 在事务提交前执行。调整为：

1. 事务内只完成数据库写入并取得最终密钥引用集合；
2. `tx.commit()`；
3. 提交后再写密钥文件。

风险：若提交成功而密钥文件写失败，DB 会引用不存在的 secretRef。因此保留现有的「先写新引用、失败不破坏旧引用」思路，改为**先提交 DB 再落盘，落盘失败时回滚不可行需向前修复**，或改为**落盘先行、DB 后提交**（现有顺序）但缩短事务——这需要取舍，见 §5 未决项。

### 2.4 其余 DEFERRED 事务分批治理（解决 R4）

不在一批内改完 147 处。按「是否在前台用户写路径」分批：

- 第一批：供应商配置三处（本缺陷直接路径）。
- 第二批：`chat_binding.rs`、`projects.rs`、`general.rs` 等高频用户写。
- 第三批：后台与执行链（`execution*.rs`），单独评估，避免扩大回归面。

每批独立验证，不用「构建通过」代替并发用例。

### 2.5 失败提示区分（解决用户体验部分）

在 `provider_save` 的错误出口把 SQLite 并发错误归一为可识别文案（例如「数据正忙，请重试」），并保留「已保存模型与已选项目均保留」的既有语义，避免用户误判为配置损坏。前端 `SettingsModels.tsx:776` 已有兜底文案，只需后端给出可判别的错误码或前缀。

## 3. 复用机制与取舍

- 复用仓内已确立的「IMMEDIATE 事务 + busy_timeout」组合（`chat.rs`、`server_approvals.rs`、`kb_snapshot.rs`、`LLD-CR060`），不引入新依赖。
- 不引入连接池。`RESEARCH-021` RS-01 的连接池化是更大改造，与本缺陷无必然关系；本方案在单连接模型下即可消除该失败。
- 不改变 `knowledge_connection()` 的独立连接设计，避免影响知识库后台时序。

## 4. UI / DB / 权限 / 兼容性

- UI：不改变布局与交互。仅可能调整错误提示文案；若调整可见文案，须先按 §6.3.1 更新 UI 设计再改软件。
- DB：**无表结构变更、无迁移**。仅改连接 PRAGMA 与事务行为。
- 权限：无变化。
- 兼容性：IMMEDIATE 事务在 WAL 下只影响并发时序，不改变提交语义；需确认没有「事务内长时间不写」的入口被误改而放大锁占用。

## 5. 未决项、假设与风险

1. **`busy_timeout` 取值**：默认建议 5000 ms。若快照发布峰值超过 5 s，前端会看到等待后失败；需要现场测量 `kb_snapshot::publish` 的持锁时长再定。
2. **密钥文件与事务顺序**（§2.3）：改为「先提交后落盘」会产生不可回滚的引用缺口；保留现状则继续延长持锁。建议采用「落盘先行 + 提交后清理旧引用」的两阶段，需确认。
3. **改造范围**：只改供应商三处风险最低但缺陷可能在其它入口重现；覆盖全部 147 处需独立工作包与全量并发回归。此项需用户决定。
4. **失败重试语义**：是否需要前端在并发冲突时自动重试一次（可能掩盖真实问题），倾向不自动重试，仅提示可重试。
5. **未验证**：本轮未运行任何 Rust 构建或测试，未修改源码；上述机制结论来自源码阅读与隔离 SQLite 行为复现，不是应用内实测。

### 5.1 决策结论（2026-12-04 用户确认）

- 未决项 1：保持 5000 ms，实测低于预期再调，不阻塞本次实现。
- 未决项 2（R5）：**保持现状，不改**。理由见 [BUG-046 §9.1](../PRD/BUG-046-设置获取模型报数据库锁定.md)。
- 未决项 3：**只改供应商三处**，其余约 144 处单独立项。
- 交付：**先不构建、不替换便携版**，由用户先在实机确认。

## 6. 实现步骤与验证计划

1. `db.rs` 主连接加 `busy_timeout`（5 s）。
2. `providers.rs` 三处写事务改 IMMEDIATE。
3. 密钥文件写入顺序调整（按 §2.3 结论）。
4. 加定向测试：并发连接持 `IMMEDIATE` 写事务 → 主连接写操作等待后成功（AC-01、AC-02、AC-07）。
5. 端到端重放用户路径（AC-03），记录知识库构建期间的成功/失败次数。
6. 超时路径验证文案与重试（AC-04）。
7. `cargo check` / 定向测试 / 全库既有测试回归（AC-06），记录实际结果与未验证项。

## 7. 变更记录

- 2026-12-04：建立本方案。依据为 BUG-046 的源码定位与隔离复现；未修改正式源码，未获编码授权。
- 2026-12-04（用户「授权修复」后）：按 §6 实施 R1、R2、首批 R4 与错误文案归一。
  - `db.rs`：新增 `BUSY_TIMEOUT_MS = 5000`、`pub fn is_busy_error()`，`init_connection` 主连接设 `busy_timeout`。
  - `providers.rs`：`save_provider_inner`、`provider_delete`、`reorder_inner` 三处事务由 `unchecked_transaction()`（DEFERRED）改为 `Transaction::new_unchecked(conn, TransactionBehavior::Immediate)`。选用 `new_unchecked` 而非 `transaction_with_behavior`，因为后者需要 `&mut Connection`，会迫使改三个函数签名并波及调用点，风险更大。
  - `provider_save` 出口用 `is_busy_error` 把并发冲突归一为「数据正被另一项任务占用，请稍后重试（并发写冲突）」，对应 §2.5 与 AC-04。
  - 新增 `bug046_lock_tests` 4 个定向用例（等待成功、DEFERRED 负向对照、超时零部分写入、错误可识别）。
  - **R5 未实施**：见 §5 未决项 2，两种顺序各有不可忽视的失败模式，需先定取舍，不在本批夹带。
  - 验证：`cargo check --lib --offline` 与 `cargo test --lib --offline --no-run` 均 exit 0；`cargo test` 因本机 `0xc0000139` 无法启动测试二进制，4 个用例未执行，改用独立 SQLite 脚本作等价验证。实际结果见 [BUG-046 §11](../PRD/BUG-046-设置获取模型报数据库锁定.md)。
