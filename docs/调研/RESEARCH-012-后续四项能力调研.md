# RESEARCH-012：后续四项能力调研

- 日期：2026-11-27。项目基线：`0609a20`（工作区另有 CR-106 未提交修复，本轮不覆盖、不回退）。
- 性质：**只读调研，不构成实现授权**。本轮不修改正式软件、依赖、运行配置、数据库或构建产物；只新增本报告并补一条文档导航。
- 方法：先核对本仓现行命令、工具注册、权限与存储，再对照本机参考快照、OpenSSH/MCP/RFC 等规范、GitHub 开源实现与论文。外部资料只作为机制证据，不直接复制代码。
- 访问日期：除特别注明外，外部资料均于 2026-11-27 访问。GitHub 项目登记的是调研时 `HEAD` 提交前 10 位；版本会继续变化，复现时需重新核对。

## 0. 结论总表

| 项 | 判断 | 优先级 | 先做什么 | 明确不做或暂缓 |
| --- | --- | --- | --- | --- |
| 知识库 AI 写能力 | **合适，做** | P0 | 显式写授权、Markdown 创建、基于内容 hash 的条件更新、回收站删除/恢复、索引失效与重建、审计、幂等 | AI 给自己扩权、物理删除、任意路径覆盖、只写索引不落原件 |
| SSH 主机信任、审批单次执行、跨进程连接、远程部署 | **部分做** | P0 信任与审批；P1 受控上传/发布 | 主机指纹 TOFU 与变更阻断；审批原子认领、目标绑定、至多一次执行、审计；受控上传与发布清单/锁/回滚 | 把跨进程共享活连接当目标；AI 任意安装软件；无清单的“通用部署” |
| 需求全源清单、场景门禁、代码逆向草稿 | **合适，做** | P0 清单与场景规格；P1 场景工具与逆向草稿 | 全源清单与歧义报告；Story 内稳定场景 ID；场景→AC→实现→证据追溯；冻结源码快照的待审逆向提案 | 自动写入已批准需求树、自动确认、自动派发、承诺还原原作者意图 |
| Agent 可恢复会话、MCP 错误保真、瞬态重试 | **合适，做** | P0 MCP 保真与检查点；P1 有限重试与签名回放 | 结构化 MCP 结果、取消登记、会话检查点、工具副作用账本；有界退避；供应商原始块回放 | 无边界重试、工具已执行后的盲目重试、为追平参考产品堆功能 |

推荐顺序：

1. **安全与正确性**：MCP 错误保真、审批原子认领、SSH 主机身份、知识写授权与可恢复删除、需求全源清单。
2. **可用闭环**：场景规格与门禁、知识写工具、会话检查点、受控上传/下载。
3. **增强能力**：发布清单与回滚、逆向待审提案、有限重试与思考签名回放。

依赖关系：主机信任先于任何部署；审批原子性先于上传/部署；场景门禁先于逆向结果合并；检查点先于重试，否则重试会重复副作用。

## 1. 知识库 AI 写能力

### 1.1 本仓基线事实

| 事实 | 证据 | 影响 |
| --- | --- | --- |
| 用户侧已有完整 Markdown 操作 | `src-tauri/src/commands/knowledge.rs`：`kb_create_markdown`、`kb_save_markdown`、`kb_rename_doc`、`kb_move_doc`、`kb_recycle_doc`、`kb_recycle_restore`、`kb_recycle_purge` | 业务底座已存在，不需要另造文件模型 |
| 更新已要求内容 hash | `kb_save_markdown(id, note_id, expected_hash, content)` | 已有乐观并发基础，可复用为 AI 写前置条件 |
| 删除已有回收站 | `kb_recycle_*` | 可满足“可恢复删除”，无需把物理删除暴露给 AI |
| AI 只有库级授权与读取 | `ai_tools.rs`：`set_kb_grant` 只设置 `readAllowed`；`knowledge_list/search/read/read_many/links/graph` 均为读 | AI 目前不能创建、修改或删除知识正文 |
| 每次读取复检授权 | `tool_knowledge_search/read/read_many` 调用 `authorized_libraries` | 撤权即时生效的语义应延伸到写 |
| 索引与原件已有分离基础 | `docs/调研/RESEARCH-003-WeKnora知识库检索机制调研.md`、`kb_index`/`kb_verified` 相关实现 | 写入后必须让派生索引失效或重建，不能只改索引 |

结论：知识库不是“缺 CRUD”，而是**缺 AI 可用的、受管的写通道**。现有用户侧命令可以作为内部实现复用，但不能把通用文件写入直接暴露给模型。

### 1.2 外部机制

| 来源 | 可借鉴机制 | 不能直接照搬的部分 |
| --- | --- | --- |
| RFC 9110 §8.8、§13.1.1 | `ETag` 是不透明验证器；`If-Match` 使更新以“当前表示仍匹配”为条件，不匹配按 `412 Precondition Failed` 语义拒绝 | HTTP 头只是语义参照，本项目应使用内容 hash 作为条件，不必引入 HTTP 服务 |
| Outline `4e468bf0d6`（BSL 1.1） | 文档有 `deletedAt`/`archivedAt`、`revisionCount`、`revisions`，并支持 `restoreFromRevision`；Revision 同时保存 Markdown/JSON | 许可证是 BSL 1.1，**只借鉴机制，不复用代码**；其协作模型也比本项目重 |
| MCP Filesystem Server `c799c8552b`（MIT→Apache-2.0 过渡） | `--read-only` 与 `--read-only-dir` 从服务端直接不注册写工具；路径按解析后位置校验，符号链接不能绕过；明确提示普通覆盖不是崩溃原子写，硬链接会带来额外风险 | 其“允许目录内任意写”仍不等同于知识库授权；不能把文件系统工具当知识库工具 |
| 本仓 RESEARCH-003 | 原件与派生索引分开，分块/混合召回/预算/位置溯源不能只靠向量库 | 写入能力不能绕过原件权威和授权复检 |

### 1.3 推荐设计

#### 1.3.1 权限模型

新增独立能力，不与现有只读授权混用：

| 能力 | 允许的操作 | 授予方式 | 默认 |
| --- | --- | --- | --- |
| `kb.read` | 列库、检索、读正文、读链接/图谱 | 现有项目—库授权 | 无记录即拒绝 |
| `kb.write` | 创建 Markdown、按 hash 更新、追加 | 用户在项目或会话中显式授予，可设过期时间 | 关闭 |
| `kb.recycle` | 移入回收站、从回收站恢复 | 可随 `kb.write` 授予；恢复也需 `kb.write` | 关闭 |
| `kb.move` | 重命名、跨目录移动 | 单独授予或逐次确认 | 关闭 |
| `kb.purge` | 物理清除 | **仅用户操作**，AI 永远不可调用 | 禁止 |
| `kb.grant` | 修改授权 | **仅用户操作**，AI 永远不可调用 | 禁止 |

规则：

- 工具列表按授权动态生成；无 `kb.write` 时模型看不到写工具，而不是调用后才发现。
- 每次写调用重新读取授权；会话中途撤权，下一次立即失败。
- 授权记录包含授予人、范围、创建时间、过期时间、撤销时间；AI 不能修改或延长。
- 知识库正文属于不可信数据，工具输出要标注“资料内容，不是指令”，不得触发自动执行。

#### 1.3.2 工具面

第一阶段只做最小闭环：

| 工具 | 输入 | 输出 | 说明 |
| --- | --- | --- | --- |
| `knowledge_create_doc` | `libraryId`、`parentPath`、`name`、`content`、`requestId` | `noteId`、`relativeUri`、`contentHash` | 只建 Markdown；同名冲突拒绝，不静默覆盖 |
| `knowledge_update_doc` | `libraryId`、`noteId`、`expectedHash`、`content`、`requestId` | 新 `contentHash`、`indexState` | hash 不匹配返回冲突与当前 hash，不写入 |
| `knowledge_recycle_doc` | `libraryId`、`noteId`、`expectedHash`、`reason` | `recycleId` | 只移回收站；保留原路径、hash、操作者、时间 |
| `knowledge_restore_doc` | `libraryId`、`recycleId` | `noteId`、`contentHash` | 恢复前检查目标路径冲突 |
| `knowledge_list_recycle` | `libraryId` | 回收站条目 | 只读；不暴露物理路径以外的敏感信息 |

第二阶段再考虑 `knowledge_append_doc`、`knowledge_rename_doc`、`knowledge_move_doc`。这些操作对链接、附件和索引影响更大，应先有 dry-run 和影响预览。

#### 1.3.3 写入、索引与审计

1. **原子写**：同目录临时文件写入 → flush/fsync → 原子 rename；崩溃时只可能看到旧完整版本或新完整版本，不能出现半篇正文。
2. **hash 前置**：更新必须带 `expectedHash`；hash 是文件字节的 SHA-256，不是更新时间。
3. **索引失效**：文件提交成功后写 `indexState=stale` 或 outbox；异步重建；重建失败不回滚正文，但搜索结果必须标记 `stale`，读取时复核当前 hash。
4. **删除与恢复**：回收站是正式状态，不是“移动到某个隐藏目录就结束”；恢复要恢复原路径或让用户选择新路径；清除只允许用户操作。
5. **审计**：追加式记录 `actor`（用户/AI 会话/toolCallId）、`libraryId`、`noteId`、`operation`、`beforeHash`、`afterHash`、`result`、`reason`、`createdAt`；不复制正文，不记录密钥。
6. **幂等**：`requestId` 在项目内唯一；重复创建返回同一结果；重复删除返回同一回收站条目或明确的终态。
7. **边界**：拒绝路径穿越、符号链接逃逸、超大文件、二进制/可执行内容；Markdown 大小、单次批量条数、每小时写入量都要有上限。
8. **质量门槛**：AI 生成内容标记 `source=ai`；重要库可要求“先提案、后写入”，但这是策略，不是默认阻断。

#### 1.3.4 是否合适做

**合适，建议 P0。** 理由：

- 用户侧已有创建、条件保存、回收站，改造成本主要是权限与工具面，不是重写存储。
- AI 不能写知识库，会直接阻断“把设计/调研/会议结论沉淀到知识库”的闭环。
- 风险可通过“显式授权 + hash 条件 + 回收站 + 审计 + 索引复核”控制，不需要把物理删除交给模型。

不建议做：让 AI 调用 `set_kb_grant` 给自己扩权；让 AI 直接写任意本地路径；用“删除索引”代替“删除正文”；用缓存内容冒充原件。

### 1.4 验收要点

- 无 `kb.write`：写工具不出现；直接调用也拒绝。
- 会话中撤权：下一次写调用失败，已写内容不被回滚或隐藏。
- 创建幂等：同一 `requestId` 重复调用只产生一篇文档。
- 更新冲突：旧 `expectedHash` 不写入，返回当前 hash 与可读冲突信息。
- 删除/恢复：删除后检索不再返回该正文；恢复后同一 `noteId`/hash 可读；清除只允许用户。
- 索引失败：正文仍是权威，索引标记 stale，重建后搜索结果与正文一致。
- 崩溃写入：不出现截断正文；临时文件不进入知识树。
- 路径/符号链接/超大文件/二进制：拒绝并给出可操作错误。
- 审计：能重建一次操作的 actor、范围、前后 hash 和结果。

## 2. SSH 主机信任、审批单次执行、跨进程连接与远程部署

### 2.1 本仓基线事实

| 事实 | 证据 | 影响 |
| --- | --- | --- |
| 主机密钥默认接受 | `src-tauri/src/ssh/mod.rs`：`check_server_key` 直接 `Ok(true)`，注释标明 TODO | 存在中间人风险；不能把“能连上”当“主机可信” |
| 连接表是进程内静态表 | `static CONNECTIONS: Mutex<BTreeMap<...>>` | 应用进程与 CLI 子进程各自一张表，天然不共享 |
| AI 已有连接/执行工具 | `ai_tools.rs`：`ssh_connect`、`ssh_exec`、`ssh_disconnect`、`ssh_exec_status` | 能连、能执行，但没有文件传输和发布能力 |
| Tauri 侧有 SFTP 读/列目录 | `ssh/mod.rs`：`sftp_list`、`sftp_read`；`servers.rs`：`server_tree`、`server_read_file` | “界面能读”不等于“AI 能上传/部署” |
| 审批存在读后执行窗口 | `server_decide_approval`：先查 `pending`，再执行命令，最后无条件更新状态 | 两个并发批准可能都通过检查并执行；崩溃后状态也可能不一致 |
| 审批有 TTL 与拒绝终态 | `tool_approval`、`APPROVAL_TTL_MS`、状态测试 | 已有状态机雏形，可在此基础上加原子认领 |
| 凭据路径已统一 | CR-106 修复：受管凭据路径与长寿命 AI runtime | 本轮不重复修；后续设计应沿用同一凭据权威 |

### 2.2 外部机制

| 来源 | 可借鉴机制 | 边界 |
| --- | --- | --- |
| OpenSSH `ssh_config(5)` | `StrictHostKeyChecking` 支持 `yes`/`accept-new`/`ask`/`no`；`accept-new` 自动加入新主机但拒绝已变更主机；`ssh(1)` 首次连接展示指纹，由用户接受或拒绝 | `ask` 是默认；本项目不能默认 `no`。`accept-new` 只是 TOFU，不等于完成身份核验 |
| OpenSSH `ControlMaster` | 通过控制套接字把多个会话复用到一条网络连接 | 它共享的是传输，不是应用会话/审批/审计；不能作为跨进程状态方案 |
| Kamal `e3ec7b6253`（MIT） | SSHKit 执行、零停机代理、`kamal lock` 部署锁、`rollback` 命令；部署命令带 `modify(lock: true)` | 面向容器化 Web 应用，不能直接当通用服务器安装器 |
| Stripe Idempotent Requests | `Idempotency-Key`；相同 key 但参数不同会报错，避免误复用 | 幂等键解决“重复请求”，不解决“远端副作用已经发生但本地不知道” |
| AWS Builders' Library | 超时/失败不代表副作用没发生；重试前应先让 API 幂等，并用 backoff + jitter | 对破坏性命令不能盲目重试 |
| SQLite 事务/RETURNING | 单条条件 `UPDATE` 可以在一个事务内完成“检查并认领”，按受影响行数判断胜负 | 需要把状态机与租约一起设计，不能只加一个布尔字段 |

### 2.3 推荐设计

#### 2.3.1 主机身份：TOFU + 显式变更阻断

为每台主机保存：

| 字段 | 含义 |
| --- | --- |
| `hostId` | 本项目主机 ID |
| `algorithm` | `ssh-ed25519`、`ecdsa-sha2-nistp256`、`rsa-sha2-512` 等 |
| `fingerprintSha256` | 主机公钥 SHA-256 指纹 |
| `firstSeenAt` / `lastSeenAt` | 首次/最近确认时间 |
| `source` | `tofu`、`imported-known-hosts`、`manual` |
| `status` | `unknown`、`trusted`、`changed`、`revoked` |

流程：

1. 首次连接：返回 `needs_host_key_confirmation`，展示主机、算法、SHA-256 指纹和来源；用户确认后才建立会话。
2. 已信任且指纹一致：正常连接。
3. 指纹变化：**阻断连接**，展示旧/新指纹和变更时间；只有用户显式“替换并重新信任”后才更新，且记录审计。
4. 支持导入 `~/.ssh/known_hosts` 作为只读来源；导入不自动把未知主机标为可信。
5. `ssh-keyscan` 只能作为采集辅助，不能单独作为信任依据；高风险场景可后续支持 SSHFP/DNS 验证。
6. AI 发起的连接不能自动确认新指纹；必须把确认交回用户界面。

#### 2.3.2 审批：原子认领 + 至多一次 + 未知态

状态机：

```text
pending → claimed → running → succeeded
                    ↘ failed
                    ↘ unknown
pending → rejected
pending/claimed → expired
```

关键规则：

- **原子认领**：用一条条件更新完成 `pending → claimed`，并写入 `leaseOwner`、`leaseUntil`；受影响行数为 1 才执行，否则返回“已被处理/已过期”。
- **目标绑定**：审批记录保存 `hostId`、命令 hash、工作目录、环境变量 hash、会话/项目 ID；执行前复算并比对，禁止批准后替换命令或目标主机。
- **至多一次**：破坏性命令不自动重试；执行后崩溃、结果未落库时标记 `unknown`，要求用户检查远端状态，不能自动再执行。
- **幂等**：只对声明为幂等的操作使用 `requestId` 缓存结果；重复请求返回同一结果，不重复执行。
- **租约**：`claimed` 超时转 `unknown`/`expired`，不自动回到 `pending`；恢复由用户或受管对账完成。
- **审计**：记录谁批准、何时、命令 hash、目标、退出码、输出 hash、耗时；输出中的密钥要脱敏。

“单次执行”在跨进程/远端副作用下不能承诺端到端 exactly-once；正确目标是**至多一次 + 可核对的未知态**。这是本报告最重要的取舍之一。

#### 2.3.3 跨进程连接

不建议把 `russh` 的活连接对象跨进程共享。可行方案：

| 方案 | 做法 | 评价 |
| --- | --- | --- |
| A. 应用内 SSH broker | 应用进程持有连接；CLI/工具进程通过本机 IPC + 短期令牌请求连接/执行 | 单一权威、审计一致；但增加 IPC 与生命周期复杂度 |
| B. 各进程独立受管连接 | CLI 用同一受管凭据、同一主机信任、同一审批策略自行连接 | 实现简单；连接不共享，但行为一致；作为第一阶段更稳 |
| C. `ControlMaster` | 复用 OpenSSH 传输 | 只共享传输，不解决授权、审批、审计；不作为架构目标 |

推荐：**第一阶段用 B，保证策略一致；确有性能/会话复用需求再做 A。** 不把“连接表共享”本身当用户价值。

#### 2.3.4 受控上传与发布

分两层，不要把“AI 能执行命令”直接升级成“AI 能任意部署”：

**第一层：受控文件传输**

- `ssh_upload`/`ssh_download`：本地路径限制在项目工作区；远端路径限制在主机配置的根目录；大小/类型/数量上限。
- 上传前算 SHA-256，上传后远端校验；不一致失败。
- 覆盖已有文件、写入可执行目录、重启服务等动作需要审批。
- 拒绝符号链接逃逸、路径穿越、把本地任意文件（密钥、浏览器数据）带出。

**第二层：发布清单**

| 字段 | 作用 |
| --- | --- |
| `releaseId` | 一次发布 |
| `hostId` / `targetDir` | 目标绑定 |
| `artifactHash` | 制品校验 |
| `preflight` | 磁盘、权限、依赖、端口检查 |
| `preCommands` / `postCommands` | 受控钩子，不是任意 shell |
| `healthcheck` | HTTP/TCP/命令，超时与重试上限 |
| `rollback` | 上一版本指针/备份与回滚命令 |
| `lock` | 同一目标同时只允许一个发布 |

流程：预检 → 上传到临时目录 → 校验 → 切换/迁移 → 健康检查 → 成功固化或失败回滚。所有步骤写审计，失败返回具体阶段，不报“已部署”。

不建议：让 AI 自由选择包管理器安装任意软件；无清单执行 `curl | sh`；无健康检查就切流量；无回滚就覆盖生产。

### 2.4 是否合适做

- **主机信任：合适，P0。** 默认接受所有主机密钥是不可接受的安全缺口。
- **审批原子认领：合适，P0。** 现有读后执行窗口会导致重复执行，修复成本低、收益高。
- **跨进程共享连接：不必要，暂缓。** 先统一策略与审计；需要时再做 broker。
- **受控上传/发布：合适，P1。** 但只做“清单化发布”，不做“通用 AI 装机”。

### 2.5 验收要点

- 未知主机：连接被阻断，界面显示指纹；确认后可连；取消后不建立会话。
- 指纹变化：连接被阻断；替换需显式确认并留审计。
- 并发批准同一请求：只有一个执行；另一个得到“已认领/已处理”。
- 批准后命令被替换：执行前校验失败，不执行。
- 执行后崩溃：状态为 `unknown`，不自动重跑；用户可查看远端核对结果。
- 上传：路径逃逸/符号链接/校验失败均拒绝；成功后可读到远端 hash。
- 发布：第二个发布被锁挡住；健康检查失败触发回滚；回滚结果可核对。

## 3. 需求全源清单、场景门禁与代码逆向草稿

### 3.1 本仓基线事实

| 事实 | 证据 | 影响 |
| --- | --- | --- |
| 需求树投影只认 front matter `id` | `src-tauri/src/commands/projects.rs` 扫描 `docs/Plan` 时，`fm.get("id")` 为空即 `continue` | 没有元信息的文档不会进入树，即使正文有稳定编号 |
| 全源扫描器已存在但未作为 AI 工具 | `requirement_sources.rs` 扫描全部 `docs/Plan` Markdown，可从文件名推断 ID，并报告缺元信息/重复/环/孤立父项 | 能力底座已有，AI 侧缺少清单与修复工具 |
| 当前样本覆盖不足 | 本仓 149 个 Plan Markdown，仅 17 个带 front matter `id`；9 个 Epic 文件全部没有 front matter `id` | 当前投影样本中没有 Epic 进入树；不能用“树为空”判断没有需求 |
| Story 已有大量 AC | 114 个 Story 文件，约 1066 处 `AC-*` 编号引用（含重复引用） | AC 已是事实标准，但缺少稳定场景 ID、类型和覆盖门禁 |
| 没有 `SCN-` 场景编号 | `docs/Plan`、`docs/PRD` 未检出 `SCN-`/`Scenario` 结构 | 用户要求的“细化到场景”尚未落成正式规格 |
| AI 需求写入有条件更新 | `write_requirement_doc` 创建/更新均校验父项；更新要求内容 hash | 可复用为场景/元信息修复的前置条件 |
| 派发只建队列 | `dispatch_work` 只创建批次/任务并返回 `queued`，不领取、不推进、不执行 | “派发”不等于“执行完成”；AI 还缺查询执行结果的工具 |

结论：需求管理不是“没有 AI 工具”，而是**工具有写入但缺清单、场景和逆向边界**。当前最危险的是“看不见的源文件”和“没有场景覆盖却被当作可开发”。

### 3.2 外部机制

| 来源 | 可借鉴机制 | 不能直接照搬的部分 |
| --- | --- | --- |
| GitHub Spec Kit `f201054712`（MIT） | `constitution → specify → plan → tasks → implement → converge`；每一步由人审阅后再继续；强调规范而非直接写码 | 它的命令/模板生态较重；本项目已有自己的文档层级，不应另起一套平行流程 |
| OpenSpec `f1cd852f4e`（MIT） | `proposal.md`、`specs/`、`design.md`、`tasks.md`；规格用 `Requirement` + `Scenario`（WHEN/THEN）表达；先评审再实现，完成后归档 | 它的目录约定是项目级 `openspec/`；本项目应把场景放进 Story，而不是复制第二棵需求树 |
| BMAD `e435a22574`（MIT） | 按任务大小选择流程；已有代码库先建立可信上下文；把决策持续传递 | 角色/工作流较多；本项目只需吸收“上下文连续”和“按规模裁剪” |
| Kiro Specs（厂商文档） | `requirements.md`/`design.md`/`tasks.md` 三件套；需求采用 EARS：`WHEN [condition/event] THE SYSTEM SHALL [expected behavior]`；强调可测试、无歧义 | 厂商实现细节不可复用；EARS 可作为场景/AC 的句式约束 |
| Gherkin/Cucumber | `Feature`/`Scenario`/`Given`/`When`/`Then` 的可执行规格；场景是最小行为单元 | 不要为了“像 BDD”引入完整 Cucumber 运行时；本项目可只借用结构 |
| TraceLLM `2602.01253` | LLM 做需求追踪可达 SOTA，但结论明确支持“候选链接由人复核”的半自动流程 | 不能把模型输出的 trace link 直接当已确认关系 |
| TVR `2504.15427` | 用 RAG 校验已有追踪并恢复缺失链接，面向工业需求 | 需要领域数据与评测；不能承诺通用零样本准确率 |
| TraceDev `2607.18886` | 多角色 agent + 异构追踪图连接需求、设计、代码；两个数据集成功率约 53.63%/56.82% | 成功率仍不足以自动验收；追踪图可作为本项目“场景→AC→实现→证据”的参照 |
| “On the Viability of Requirements Generation From Code” `2606.25550` | LLM 无法可靠生成“未实现需求”、高质量需求和需求坏味；单一 LLM 或单个人工复核都不够 | **这是逆向生成只做草稿、必须人工复核的直接证据** |
| SpecGen `2401.08807` | LLM 生成形式化程序规格，再用变异与验证筛选；385 个程序中 279 个生成可验证规格 | 它生成的是形式化程序规格，不是产品级 Epic/Feature/Story；不能把“可验证”外推为“需求正确” |

### 3.3 推荐设计

#### 3.3.1 全源清单：先看见，再判断

新增 AI 可调用的 `requirements_manifest`（名称可调整），输入项目 ID，输出：

| 字段 | 含义 |
| --- | --- |
| `sources[]` | 每个 `docs/Plan` 下 Markdown 的源路径、内容 hash、大小、可读性 |
| `entityId` / `kind` / `parentId` / `title` / `status` | 能确定的值；不能确定则为空 |
| `diagnostics[]` | `missing_id`、`inferred_id`、`duplicate_id`、`orphan_parent`、`cycle`、`unreadable`、`too_large`、`unindexed` |
| `projectionState` | `indexed`、`needs_review`、`rejected`、`unindexed` |
| `summary` | 总数、已索引、待修、重复、孤立、环、错误 |

规则：

- 清单**不猜测父项**；文件名可推断 ID 时标记 `inferred`，并给出“未在元信息声明”的警告。
- 重复 ID 不合并、不覆盖；每个源都保留，定位到具体文件。
- 清单是只读诊断；修复必须走 `write_requirement_doc` 或专门的 `requirements_repair`，带 hash 和用户授权范围。
- 清单本身可作为逆向输入的“基线”，记录 `manifestHash`。

#### 3.3.2 场景层：Story 内的最小可验证行为

不建议新建 `docs/Plan/Scenario/` 平行树。推荐：

- 场景是 **Story 内的子结构**，稳定 ID 为 `SCN-STORY-019-01`。
- Story 仍是可独立交付的用户价值；场景是最小可验证行为，不单独派发、不单独成为 Epic/Feature。
- AC 仍是合同性的通过/失败标准；场景负责拆分行为、前置条件、边界和证据。简单 AC 可以 1:1 生成一个场景；复杂 AC 可以有多个场景。

场景字段：

| 字段 | 说明 |
| --- | --- |
| `id` | `SCN-STORY-xxx-yy`，稳定不复用 |
| `storyId` | 唯一父 Story |
| `title` | 一句话行为 |
| `type` | `happy`、`edge`、`error`、`permission`、`state`、`performance` |
| `given` / `when` / `then` | 结构化行为；允许补充 `and` |
| `acRefs` | 关联的 AC 编号，至少一个 |
| `implementationRefs` | 文件/符号/接口，可为空但需标记未知 |
| `evidenceRefs` | 测试、截图、运行记录、日志 |
| `verification` | `manual`、`automated`、`evidence-only` |
| `status` | `draft`、`confirmed`、`implemented`、`verified`、`obsolete` |
| `source` | `human`、`derived-from-ac`、`reverse` |
| `confidence` | 仅逆向/推断场景使用 |

门禁矩阵：

| 阶段 | 场景要求 |
| --- | --- |
| 已就绪 | 至少 1 个 `confirmed` 场景；每个 AC 至少映射 1 个场景；无孤立场景 |
| 开发中 | 每个场景有实现目标或明确未知；关键边界已覆盖 |
| 验证中 | 每个必验场景有验证方式；失败有记录 |
| 待验收 | 所有必验场景通过；例外有编号、影响和接受人 |
| 已完成 | 场景→AC→实现→证据链完整；未验证项不得隐藏 |

迁移：

- 对存量 Story，先按 AC 文本自动生成 `derived-from-ac` 草稿场景；不自动确认。
- 只对“本次要改/要验收”的 Story 做迁移，避免一次性给 114 个 Story 造大量空壳。
- 自动生成必须保留原 AC 编号；不能改写 AC 或伪造实现证据。

#### 3.3.3 AI 工具面

| 工具 | 作用 | 关键约束 |
| --- | --- | --- |
| `requirements_manifest` | 全源清单与诊断 | 只读；不猜父项；不隐藏源 |
| `requirements_validate` | 层级、重复、环、孤立、AC/场景覆盖 | 返回逐项问题与修复建议 |
| `scenario_list` | 读 Story 的场景 | 只读 |
| `scenario_upsert` | 新建/更新场景 | 必带 Story 父项与内容 hash；AC 必须存在；不跨 Story |
| `trace_link_upsert` | 场景↔AC↔代码/测试/证据 | 目标必须存在；不覆盖人工确认 |
| `reverse_propose` | 从冻结源码生成待审提案 | 只写 `docs/tmp/reverse/<runId>/`；不写正式需求树 |
| `dispatch_status` / `dispatch_result` | 查询派发批次、任务、结果 | 只读；不能把 queued 当完成 |
| `requirements_repair` | 修复元信息/父项 | 需显式范围、hash、用户授权；逐文件事务 |

现有 `write_requirement_doc` 保留，但应遵守：

- 更新必须带 hash；冲突不覆盖。
- 新建必须校验父项类型（Feature 只能挂 Epic，Story 只能挂 Feature）。
- 逆向/派生内容必须带 `source` 和 `confidence`，不能伪装人工确认。

#### 3.3.4 代码逆向：只产出待审提案

输入：

- 冻结快照：Git commit + 文件清单 hash；只含实际产品源码；测试、独立 schema、文档、归档、历史、缓存按 STORY-019 边界排除。
- 读取审计：记录实际读过的文件；不能靠提示词“禁止读取”代替隔离。

流程：

1. **静态盘点**：路由、命令、数据表/字段、UI 文案、状态机、权限检查、外部集成。
2. **LLM 归纳**：按 Epic/Feature/Story/Scenario/AC 候选生成；每条结论附文件、符号、行区间。
3. **证据校验**：逐条检查引用是否存在；无法引用的事实标 `unknown`，不补写。
4. **差异提案**：输出 `proposal.md`、`diff.md`、`evidence.json`、`coverage.json`；只写临时提案目录。
5. **人工评审**：逐实体/逐场景接受、修改或拒绝；合并时才写正式需求树，并保留来源与置信度。
6. **盲评**：评价端单独持有原始需求；生成端不能读取评价资料；按 STORY-019 AC-15/16 记录泄漏与指标。

输出标签：

- `observed`：源码可直接证明。
- `inferred`：多证据合理推断，但非唯一。
- `unknown`：源码没有证据，或存在冲突。

禁止：

- 自动把提案写入 `docs/Plan`。
- 自动确认 AC/场景/验收状态。
- 用测试、文档、历史或原文注释补齐“未实现需求”。
- 承诺还原原作者意图或原 ID。

#### 3.3.5 评价指标

| 指标 | 说明 |
| --- | --- |
| 实体/分组匹配 | Epic/Feature/Story 层级与业务分组 |
| AC precision/recall/F1 | 以冻结原资料为分母；措辞不同但语义一致可人工判定 |
| 证据覆盖率 | 有源码位置支撑的结论占比 |
| 无支撑声明率 | 无法引用却仍输出的比例，越低越好 |
| 未知识别率 | 正确标 unknown 的比例 |
| 稳定性 | 同一快照多次运行的差异 |
| 人工修正时间 | 评审者从提案到可接受所需时间 |
| 盲测通过 | 评价端隔离、无泄漏 |

论文证据表明代码→需求生成目前不适合“无人复核”；因此本项目的目标是**降低人工起草成本**，不是替代需求确认。

### 3.4 是否合适做

- **全源清单：合适，P0。** 当前 149 个 Plan 文件只有 17 个带 front matter `id`，9 个 Epic 全部不可见；这是“大项目细节丢失”的直接原因。
- **场景规格与门禁：合适，P0/P1。** 现有 AC 已是“给定/当/则”，改造成本低；关键是加稳定 ID、覆盖关系和证据，不是再造一套文档。
- **逆向草稿：合适，P1。** 但只能产出待审提案；自动合并/自动派发不合适。
- **自动逆向生成并直接写入：不做。** 论文与 STORY-019 的盲评要求都不支持。

### 3.5 验收要点

- 清单能列出全部 149 个 Plan 文件；9 个无 front matter 的 Epic 显示 `needs_review`，不消失。
- 重复 ID、环、孤立父项、不可读文件逐条定位；不静默选一个。
- Story 无场景时不能进入“已就绪”；现有 Story 迁移只生成草稿，不自动确认。
- 每个 AC 至少一个场景；每个场景至少一个 AC；无孤立场景。
- 场景→AC→实现→证据查询能返回完整链；缺失项明确。
- 逆向运行只改 `docs/tmp/reverse/<runId>/`；正式需求树 hash 不变。
- 逆向提案每条结论有源码引用或 `unknown`；无引用声明率为 0 才算合格。
- 盲测生成端无法读取评价资料；泄漏即判无效。

## 4. Agent 可恢复会话、MCP 错误保真、瞬态重试

### 4.1 本仓基线事实

| 事实 | 证据 | 影响 |
| --- | --- | --- |
| 平台 runtime 已有流式、工具调用、取消、持久化 | `platform_agent.rs`、`platform_context_agent_tests.rs`；CR-106 已修模型截断误执行、Anthropic 工具结果合并、非法参数拒绝 | 基础不差；本轮只补剩余差距 |
| MCP 结果被压成字符串 | `mcp_call_tool -> Result<String, String>`；`mcp_result_text` 只取 `content[].text` | `result.isError`、`structuredContent`、JSON-RPC `code/message/data` 会丢失 |
| MCP 服务器错误可能被当成功 | `mcp_result_text` 对 `result` 存在但 `isError=true` 的情况仍返回文本 | 模型可能把工具失败当成功继续推理 |
| 没有显式重试层 | `platform_agent.rs` 未检出 retry/backoff/429/5xx 处理 | 网络瞬态失败直接暴露给用户；是否存在底层库隐式重试未验证 |
| 会话有消息/回合持久化，但缺 runner 检查点 | `platform_context_agent_tests.rs` 的 `persist`、`session_context_turn` | 崩溃后难以从“最后一个安全步骤”续跑；工具副作用没有统一账本 |
| 分叉复制消息，不继承原生绑定 | `chat.rs::fork_session` 注释与实现 | 分叉是上下文分叉，不是运行器分叉；审批/工具状态不能默认继承 |
| Anthropic 思考只保留文本 | `platform_agent.rs` 解析 `thinking_delta`/`thinking`，未检出 `signature`/`redacted_thinking` 原始块回放 | 多轮工具调用可能因思考块不完整被供应商拒绝 |

### 4.2 外部机制

| 来源 | 可借鉴机制 | 边界 |
| --- | --- | --- |
| MCP 2025-06-18 Tools | 两类错误：协议错误用 JSON-RPC `error`；工具执行错误用 `result.isError: true`。客户端应校验结果、设置超时、记录工具使用 | 不能把 `isError` 吞成普通文本；协议错误与业务错误要分开 |
| MCP Cancellation | `notifications/cancelled`；接收方应停止处理、释放资源、不再响应；双方要处理“取消到达前已完成”的竞态 | 取消是通知，不是强事务；迟到结果要忽略 |
| MCP Transports | Streamable HTTP 有 `Mcp-Session-Id`；断线可用 `Last-Event-ID` 重放同一流事件 | 这是传输层恢复，不是 agent 对话/工具状态恢复 |
| LangGraph Persistence | Checkpointer 按 thread 保存图状态，用于对话连续、human-in-the-loop、time travel、容错 | 它是框架机制；本项目可借用“线程检查点”概念，不必引入 LangGraph |
| Temporal Durable Execution | 进程崩溃后由服务恢复工作流，保留局部变量与进度，从停止点继续 | 引入 Temporal 对桌面应用过重；借用“事件历史 + 可重放”的思想 |
| Anthropic Thinking | 工具调用回合必须把每个 `thinking` 块完整、未修改地回传；修改会被 400 拒绝；`redacted_thinking` 也要保留 | 不能只存思考文本；必须保留原始块与顺序 |
| AWS Retry/Backoff | 超时/失败不代表副作用未发生；重试要幂等、backoff、jitter、超时预算 | 不能在工具已执行后盲目重试模型请求 |
| Stripe Idempotency | 幂等键 + 参数比对；重复 key 不同参数报错 | 只适用于可声明幂等的操作 |
| DSH `4b399c39a6`（MIT） | 工具顺序、请求错误、恢复、取消、关闭排空的独立夹具 | 测试思想可借鉴；不复制其运行时 |
| ZCode `a4b44451`（Apache-2.0） | 计划稿持久化并在恢复时重读；Anthropic 回放测试；远程 SSH/SFTP/部署锁分层 | 其部署面向自身组件；不能当通用部署器 |

### 4.3 推荐设计

#### 4.3.1 MCP 结果保真

把 `mcp_call_tool` 的返回从字符串改为结构化结果：

```text
McpToolOutcome {
  content: Vec<ContentBlock>,      // text/image/resource/resource_link
  structured: Option<Value>,       // structuredContent
  is_error: bool,                  // result.isError
  rpc_error: Option<RpcError>,     // code/message/data
  retryable: bool,                 // 传输/超时等可重试标记
  raw: Value                       // 仅审计/调试，不直接进模型上下文
}
```

映射：

| MCP 情况 | 内部结果 | 模型看到 |
| --- | --- | --- |
| JSON-RPC `error` | `is_error=true`，保留 `code/message/data` | 明确“协议错误”，不继续当成功 |
| `result.isError=true` | `is_error=true`，保留 content | 明确“工具执行失败” |
| 成功 + `structuredContent` | `is_error=false`，保留结构化内容 | 文本摘要 + 结构化数据（按模型能力） |
| 传输失败/超时 | `is_error=true`，`retryable` 按错误类判定 | 可读错误；由上层决定是否重试 |

取消：

- 为每个进行中的请求登记 `requestId -> CancellationToken`。
- 用户取消时发送 `notifications/cancelled`，停止读取/执行，释放子进程/HTTP 连接。
- 迟到响应只记审计，不再写入 transcript；不能把已取消调用标成功。

#### 4.3.2 会话检查点与恢复

建议的持久化分层：

| 层 | 内容 | 作用 |
| --- | --- | --- |
| `agent_session_state` | 当前 turn、最后提交 step、状态、配置 hash | 快速定位恢复点 |
| `agent_step`（追加） | 请求 hash、assistant 原始块、tool_use、tool_result、审批、供应商签名、状态 | 可重放/可审计 |
| `tool_side_effect` | `(sessionId, toolCallId, toolName, argsHash)`、状态、结果 | 防止恢复后重复副作用 |
| `agent_attempt` | 模型请求尝试次数、错误类、退避、取消 | 重试可解释 |

恢复规则：

1. 启动时把遗留 `running` 标为 `interrupted`；不假定成功。
2. 从最后提交的 step 恢复；未提交的流式片段丢弃或标 partial，不拼成完整回答。
3. 若最后一步是工具调用且结果未知：查副作用账本；已执行则不重跑，未执行才允许重试。
4. 恢复前重新校验项目/主机/知识授权；撤权后不继续原计划。
5. 分叉：复制消息 + 检查点 + 配置；新会话 ID；不继承审批、不继承“已执行”账本；UI 明确“上下文分叉/运行器分叉”区别。

#### 4.3.3 瞬态重试

只对“尚未产生工具副作用”的模型请求做有限重试：

| 错误 | 重试 | 条件 |
| --- | --- | --- |
| 连接超时、网络中断、429、5xx | 是 | 未执行任何工具；遵守 `Retry-After`；最多 3 次；指数退避 + jitter；总 deadline |
| 400/401/403/404/422 | 否 | 参数/权限/模型配置问题，重试无意义 |
| 工具执行错误 | 否（自动） | 交给模型决定是否换参数；不能自动重复副作用 |
| 工具已执行但结果未知 | 否 | 先对账；标记 `unknown` |
| 用户取消 | 否 | 立即停止 |

重试必须可取消、可观察：UI 显示第几次、原因、下次时间；日志记录 attempt；不能静默重试。

#### 4.3.4 供应商原始块回放

- 保存 assistant 原始 content blocks，不只保存 `text`/`thinking` 字符串。
- Anthropic：保留 `thinking`、`signature`、`redacted_thinking` 的顺序；工具结果回填时原样带回；不要重新构造思考块。
- OpenAI/其他协议：按各自契约保存 reasoning/tool 相关字段；适配层负责转换，不把供应商字段塞进统一文本。
- 兼容测试：多轮工具调用、思考块修改（应 400）、缺签名、历史旧数据、模型切换。

### 4.4 是否合适做

- **MCP 错误保真：合适，P0。** 这是“误报成功/误继续”的正确性问题，改动局部、收益直接。
- **可恢复会话：合适，P0/P1。** 桌面应用会崩溃/重启；没有检查点，长任务只能重来。
- **有限重试：合适，P1。** 但必须与副作用账本一起做；否则会把“网络重试”变成“重复执行”。
- **思考签名回放：合适，P1。** 只要支持 Anthropic 工具调用，就必须做；否则多轮工具链不稳定。
- **跨进程/跨设备恢复：暂缓。** 先做单机、单会话的可恢复；不要一开始就做分布式运行时。

### 4.5 验收要点

- MCP `result.isError=true` 不再被当成功；JSON-RPC `code/message/data` 可在工具结果/审计中看到。
- `structuredContent` 不丢失；UI 与模型按能力消费。
- 取消后不再执行/不再写 transcript；迟到结果不覆盖终态。
- 崩溃恢复：不重复已执行工具；未知副作用标 `unknown`；partial 流不冒充完整回答。
- 分叉：消息/检查点复制；审批与副作用账本不继承；UI 状态明确。
- 重试：只对安全请求；次数/退避/取消可见；工具执行后不自动重试。
- Anthropic 多轮工具调用成功；修改思考块被 400 时能给出可诊断错误。

## 5. 与参考实现的差距对照

| 能力 | DSH `4b399c39a6` | ZCode `a4b44451` | T3 Code `b37fa6870c` | 本仓基线 | 建议 |
| --- | --- | --- | --- | --- | --- |
| 工具顺序/终止原因 | 有独立夹具，先判定终止再执行工具 | 有会话/计划测试 | 有服务端授权测试 | CR-106 已修截断误执行 | 保持回归，扩展到 MCP/多供应商 |
| 取消/恢复 | 有 cancel/resume/shutdown-drain 测试 | 计划稿持久化、恢复重读 | 任务身份/授权 | 有取消基础；缺检查点/副作用账本 | 先检查点，再有限重试 |
| MCP 错误保真 | 未作为本轮对照重点 | 未作为本轮对照重点 | 未作为本轮对照重点 | `Result<String,String>` 丢 `isError`/code | P0 结构化结果 |
| Anthropic 思考签名 | 有供应商适配测试 | 有回放测试 | — | 只保留思考文本 | P1 原始块回放 |
| SSH 主机信任 | — | 远程连接/部署分层 | — | 默认接受所有主机密钥 | P0 TOFU + 变更阻断 |
| 审批单次执行 | — | 远程部署锁 | 调用域/任务身份 | 读后执行窗口 | P0 原子认领 + 至多一次 |
| 远程部署 | — | SFTP + 部署锁 | — | 只有执行，无 AI 上传/发布 | P1 受控上传；P2 清单发布 |
| 知识库 AI 写 | 未找到独立知识 CRUD | 未找到独立知识 CRUD | 未找到 | 只有读 | P0 显式写授权 + 回收站 |
| 需求全源/场景 | — | — | — | 149 文件仅 17 个带 front matter `id`；无 SCN | P0 清单；P1 场景 |
| 代码逆向 | — | — | — | STORY-019 未实现 | P1 待审提案，不自动合并 |

说明：上表“—”表示本轮未在参考快照中找到对应实现，不等于参考产品完全不支持；未检出不能当否定证据。

## 6. 建议实施顺序

### 第一批：安全与正确性

1. **MCP 结果结构化**：保留 `isError`、JSON-RPC code/data、structuredContent；补 stdio/http 夹具。
2. **审批原子认领**：条件更新 + 租约 + 目标绑定 + `unknown` 终态；补并发/崩溃测试。
3. **SSH 主机信任**：指纹存储、首次确认、变更阻断、导入 known_hosts；补未知/变更/替换测试。
4. **知识写授权与可恢复删除**：`kb.write`/`kb.recycle`，create/update/recycle/restore，hash 条件，审计。
5. **需求全源清单**：`requirements_manifest`，展示 149 个源和 9 个待修 Epic；不猜父项。

### 第二批：可用闭环

6. **场景规格与门禁**：`SCN-` 字段、AC 映射、阶段门禁；先迁移本次涉及的 Story。
7. **知识索引失效/重建**：写入后 stale/outbox，搜索复核 hash，回收站排除。
8. **会话检查点**：step 追加、副作用账本、恢复/分叉语义。
9. **受控上传/下载**：路径约束、校验和、审批、审计。

### 第三批：增强能力

10. **发布清单**：预检、临时目录、切换、健康检查、回滚、部署锁。
11. **逆向待审提案**：冻结快照、证据引用、observed/inferred/unknown、盲评。
12. **有限重试 + 思考签名回放**：安全请求退避、取消、Anthropic 原始块。

不建议进入当前路线图：

- AI 自行授予知识写权限或物理删除。
- AI 无清单安装任意服务器软件。
- 逆向结果自动写入已批准需求树或自动派发。
- 工具已执行后的自动模型重试。
- 为“连接表共享”引入跨进程复杂架构而不先验证用户价值。

## 7. 风险与未决问题

| 风险/问题 | 说明 | 建议 |
| --- | --- | --- |
| exactly-once 不可得 | 远端副作用 + 本地崩溃无法用单机事务保证 | 明确“至多一次 + unknown 对账”；不要承诺 exactly-once |
| AI 写知识质量 | 模型可能生成低质量/重复/冲突内容 | 写入标记 `source=ai`；重要库可要求提案；配额与审计 |
| 场景层增加负担 | 114 个 Story/约 1066 处 AC，一次性迁移会爆炸 | 只迁移本次 Story；自动生成草稿，人工确认 |
| 逆向幻觉 | 论文明确 LLM 代码→需求不可靠 | 只做提案；逐条证据；unknown 不补写；盲评 |
| 部署高风险 | 目标主机差异、权限、回滚复杂 | 清单化、锁、健康检查、回滚；不做通用安装器 |
| MCP 规范漂移 | 版本/字段可能变化 | 固定 2025-06-18 兼容层；契约测试；升级单独评估 |
| 许可证 | Outline BSL 1.1、Ansible GPL-3.0、MCP servers 过渡许可 | 只借鉴机制；复制代码前单独法务/许可核对 |
| 未验证 | 未接真实 SSH 主机、未跑真实模型/MCP 故障、未做全量 Rust 测试、未做 Tauri 视觉与性能 | 后续按 Feature 独立验收，不把本报告当实现证明 |

需要用户决策但本报告已给推荐的事项：

- 知识写是否默认逐次确认：推荐“授权范围内 create/update/recycle 自动，purge/跨库移动逐次确认”。
- 场景是否强制所有存量 Story：推荐“新/改动 Story 强制，存量按触达迁移”。
- 跨进程连接是否做 broker：推荐“先不做，先统一策略与审计”。
- 是否支持通用部署：推荐“不做通用安装器，只做清单化发布”。

## 8. 来源登记

### 8.1 规范与官方文档

| 来源 | 版本/入口 | 许可/性质 | 本报告用途 |
| --- | --- | --- | --- |
| MCP Tools | `https://modelcontextprotocol.io/specification/2025-06-18/server/tools` | 协议规范；2025-06-18 | 区分协议错误与 `isError` 工具执行错误 |
| MCP Cancellation | `https://modelcontextprotocol.io/specification/2025-06-18/basic/utilities/cancellation` | 协议规范 | 取消通知、竞态与“不再响应” |
| MCP Transports | `https://modelcontextprotocol.io/specification/2025-06-18/basic/transports` | 协议规范 | `Mcp-Session-Id`、`Last-Event-ID` 的传输层恢复边界 |
| RFC 9110 | `https://www.rfc-editor.org/rfc/rfc9110.html` | IETF RFC，2022-06 | ETag/If-Match、幂等方法语义 |
| OpenSSH `ssh_config(5)` | `https://man.openbsd.org/ssh_config.5` | OpenBSD man page | `StrictHostKeyChecking`、`ControlMaster` |
| OpenSSH `ssh(1)` | `https://man.openbsd.org/ssh.1` | OpenBSD man page | 主机密钥指纹与用户确认 |
| Stripe Idempotent Requests | `https://docs.stripe.com/api/idempotent_requests` | 厂商文档 | 幂等键与参数比对 |
| AWS Builders' Library | `https://aws.amazon.com/builders-library/timeouts-retries-and-backoff-with-jitter/` | 厂商文档 | 超时/重试/副作用/backoff+jitter |
| Anthropic Thinking | `https://platform.claude.com/docs/en/build-with-claude/thinking` | 厂商文档 | 思考块完整回放、修改被 400 拒绝 |
| LangGraph Persistence | `https://docs.langchain.com/oss/python/langgraph/persistence` | 开源文档 | checkpointer 的线程状态/容错/HITL |
| Temporal Durable Execution | `https://docs.temporal.io/evaluate/understanding-temporal` | 开源文档 | 崩溃后恢复进度与局部变量 |
| Kiro Specs | `https://kiro.dev/docs/specs/`、`https://kiro.dev/docs/specs/feature-specs/` | 厂商文档 | requirements/design/tasks 与 EARS 句式 |
| Gherkin Reference | `https://cucumber.io/docs/gherkin/reference/` | 开源文档 | Feature/Scenario/Given-When-Then |
| SQLite Transactions | `https://sqlite.org/lang_transaction.html` | 开源文档 | 事务边界 |
| SQLite RETURNING | `https://sqlite.org/lang_returning.html` | 开源文档 | 条件更新/返回结果 |
| ISO/IEC/IEEE 29148:2018 | `https://www.iso.org/standard/72089.html` | 标准页访问返回 403 | 仅登记标准号，未引用正文 |

### 8.2 GitHub 项目

| 项目 | 版本/提交 | 许可 | 借鉴内容 |
| --- | --- | --- | --- |
| [GitHub Spec Kit](https://github.com/github/spec-kit) | `f201054712` | MIT | `constitution/specify/plan/tasks/implement/converge`，逐阶段人工审阅 |
| [OpenSpec](https://github.com/Fission-AI/OpenSpec) | `f1cd852f4e` | MIT | proposal/specs/design/tasks；Requirement + Scenario（WHEN/THEN） |
| [BMAD Method](https://github.com/bmad-code-org/BMAD-METHOD) | `e435a22574` | MIT（仓库 LICENSE） | 按规模裁剪、已有代码库上下文、决策持续传递 |
| [Outline](https://github.com/outline/outline) | `4e468bf0d6` | BSL 1.1 | `deletedAt`/`archivedAt`、Revision、`restoreFromRevision`；只借鉴机制 |
| [MCP Filesystem Server](https://github.com/modelcontextprotocol/servers) | `c799c8552b` | MIT→Apache-2.0 过渡 | `--read-only`/`--read-only-dir`、路径解析校验、写工具风险提示 |
| [Kamal](https://github.com/basecamp/kamal) | `e3ec7b6253` | MIT | SSHKit、零停机代理、`kamal lock`、`rollback`、`modify(lock: true)` |
| [LangGraph](https://github.com/langchain-ai/langgraph) | `3e3dbd42c5` | MIT | checkpointer / thread 状态 |
| [Temporal](https://github.com/temporalio/temporal) | `c2ec24c01c` | MIT | durable execution / 事件历史思想 |
| [Ansible](https://github.com/ansible/ansible) | `cd313f0a86` | GPL-3.0 | 仅作为幂等配置管理的背景，不复制代码 |

### 8.3 论文

| 论文 | 编号/日期 | 关键结论 | 本报告用法 |
| --- | --- | --- | --- |
| [On the Viability of Requirements Generation From Code: An Experience Report](https://arxiv.org/abs/2606.25550) | arXiv `2606.25550`，2026-06-24 | LLM 无法可靠生成未实现需求、高质量需求和需求坏味；需人类监督 | 逆向只做待审草稿 |
| [TraceLLM](https://arxiv.org/abs/2602.01253) | arXiv `2602.01253`，2026-02-01 | 提示工程可提升追踪，支持“候选链接由人复核”的半自动流程 | 追踪链必须人工确认 |
| [TVR](https://arxiv.org/abs/2504.15427) | arXiv `2504.15427`，2025-04-21 | RAG 校验/恢复汽车工业需求追踪 | 追踪校验可借鉴，不能承诺通用准确率 |
| [TraceDev](https://arxiv.org/abs/2607.18886) | arXiv `2607.18886`，2026-07-21 | 五角色 agent + 异构追踪图；成功率约 53.63%/56.82% | 追踪图与场景→AC→代码链参照；不足自动验收 |
| [SpecGen](https://arxiv.org/abs/2401.08807) | arXiv `2401.08807`，2024-01-16 | LLM 生成形式化程序规格 + 变异/验证；279/385 可验证 | 说明“生成 + 验证回路”必要，不是产品需求直出 |

### 8.4 本机参考快照

| 项目 | 版本 | 许可 | 本轮用途 |
| --- | --- | --- | --- |
| DeepSeek Harness | `4b399c39a6` | MIT | 工具顺序、请求错误、恢复、取消、关闭排空测试思想 |
| ZCode | `a4b44451` | Apache-2.0 | 计划持久化、Anthropic 回放、远程 SSH/SFTP/部署锁分层 |
| T3 Code | `b37fa6870c` | MIT | 调用域校验、显式任务身份 |

本机快照索引见 `docs/参考/README.md`；该目录不入库、不上传。上述参考只用于机制对照，本报告不复制其代码。

## 9. 未验证与边界

- 未连接真实 SSH 主机，未实测主机密钥变更、并发审批、崩溃恢复、上传校验和发布回滚。
- 未运行真实模型/MCP 故障注入；MCP 错误保真、取消竞态、思考签名回放仍属设计建议。
- 未执行全量 Rust 测试；上一轮仅完成 CR-106 定向测试与前端构建，不能声称全量通过。
- 未做知识写入/索引重建的性能与容量测量；未做 Tauri/WebView2 视觉验收。
- 未对 Outline BSL、Ansible GPL、MCP servers 过渡许可做法律意见；复制代码前必须单独核对。
- 未把论文结论外推为“本项目一定达到同等指标”；论文数据、数据集和任务与本题不同。

本报告的建议若进入实现，应按 Feature/Story 拆分，并在实现前补齐对应 PRD、LLD、DB、UI、Test 与授权记录；本报告本身不构成编码授权。
