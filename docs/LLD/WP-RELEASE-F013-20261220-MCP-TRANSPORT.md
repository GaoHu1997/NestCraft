# WP-RELEASE-F013-20261220：真实 MCP 传输复用与取消终态

- 执行身份：`AI_Delelovelop / FEAT-013 / mcp013-transport`；类型：既有 MCP 客户端技术复用／缺陷修复。2026-12-20 主代理转达用户「优化到可发布的标准」「有问题就处理，授权你直接编码处理」，本包为已授权正式编码，不包含发布操作。
- 唯一 writer：`mcp013-transport`。范围仅 `src-tauri/src/commands/capabilities.rs` 的 MCP 调用核心及对应最小测试、新同域传输模块／测试、本工作包。不修改 UI、CRUD、导入策略、OAuth／静态凭据保存和读取规则、数据库结构、依赖、其他 Feature 源。
- 开工基线：main `52095c79edf85ff4cf04d250bf0934c2718f83f5`，工作区已有多 Feature 未提交修改；本包开工时 capabilities 无 diff，SHA-256 `248F7249B7BC089FBCED3DBA65B60B1E0C7FE276B29256A02A9DE262078009E6`。不提交、不推送、不替换便携版，不安装／下载、不读用户配置／真实密钥、不调用真实外网或付费接口。
- 源与跨域依赖：[MCP 配置与凭据兼容边界](LLD-FEAT-002-Tauri正式实现方案.md#37-nestcraft-owned-http-mcp-oauth后端增量已接入完整实现未完成)、[原平台传输方案 §2.4](LLD-CR086-平台能力统一供给.md#24-mcp-接入)、[原结果／取消义务](LLD-CR107-FEAT025-运行时修复.md#方案与完整义务)、[FEAT031 发布工作包](WP-RELEASE-F031-20261220.md#6-2026-12-20-接续源核与实现检查点)。[STORY031](../Plan/Story/STORY-031-Skill-MCP-Tool能力管理正式实现.md)只作为配置／凭据兼容源，不将其“不包含工具调用”的范围伪改为本包验收。

## 1. 编码前方案与内部合同

1. 生产调用仍从 DB 读取已启用服务器，沿用原 command/args/env/url/authMode/tls 与 JSON 解析规则；HTTP bearer 仍由 AppHandle 走原受管凭据／刷新。普通会话仍使用 `track_background`，HTTP guard 与真实 worker 同生命周期。
2. 提供不可序列化、无 Debug 的内部 `McpInvocation::{Stdio{command,args,env},Http{url,bearer,allow_insecure_local_tls}}`，仅宿主可构造；`mcp_invoke(...)` 是无 AppHandle 的纯 async 传输入口。生产和 broker 的真实 SQLite／loopback／stdio 测试共用此核心，不返回假业务 success，不伪造 session。
3. 提供 `mcp_invoke_until(...,deadline:tokio::time::Instant)`；默认入口整体 120s，初始化阶段最多 10s，原 deadline 禁止继续发送业务调用。`mcp_call_tool_checked(...,deadline,check)` 在第一 DB 锁内 check＋取配置；HTTP 凭据解析后再次短锁 check，不跨 await 持锁。check 与 Node authority／fingerprint 归 FEAT031，不由传输授予业务权限。
4. HTTP 取消不 drop JoinHandle：设置原子停止／发送前 fence，保留并 await 同 worker 终态；已运行请求单次 connect/read/write 受 `min(20s,剩余原 deadline)` 限制。原 deadline／停止后收到的有效结果只进入 unknown receipt，不转 success、不重放。
5. 实际缓存 `ureq-2.12.1/src/stream.rs:364` 明示默认 DNS 不受 request timeout；不能把旧 20s 配置冒称实际整体上界。IP／localhost 直接得到地址；其他主机先在宿主固定只读 DNS helper 子进程中解析，使用同域进程树监督、deadline、输出 IP 白名单与收尾；ureq custom resolver 只返回预解析地址，不能晚恢复后继续业务。Windows helper 使用系统 Windows PowerShell 绝对路径与固定 EncodedCommand，禁 profile/交互，hostname 仅为环境数据，不拼脚本；不读取用户 PowerShell 配置。非 Windows 使用系统解析 helper，缺失则显式失败，不退回无界 DNS。
6. stdio 在启动前建立受监督进程树（Windows suspended → Job → resume），调用 future 自持 stdin/stdout/stderr；stderr inline drain，不创建可 detach 的 pipe task。停止传播 notifications/cancelled 后关闭管道、终止进程树，实际清理预算 5s；child wait、树状态与 pipe drain 都在本 future 收尾，不丢 JoinHandle。未能证明资源清理时稳定返回 `MCP_UNKNOWN`＋`MCP_CLEANUP_INCOMPLETE`，不伪称成功／树已停。
7. 取消 channel closed 视为停止，不变成 pending 或假 success。工具第一次可能发送前可确认为未发；发送后断连、损坏、超时／取消保持 unknown。完整 result/error、非文本 content、structuredContent 和 isError 规则保留。

## 2. 必需义务账与验证方式

| ID | 义务／源 | 本包验证 |
| --- | --- | --- |
| R013-01 | 原配置、凭据、启用态与平台后台 guard 不削；配置安全源 §3.7 | 定向 diff 审查；checked 前后短锁；原 OAuth／URL／凭据测试交 root 回归 |
| R013-02 | 纯 transport 同生产入口；F031 RF031-02/11 | broker 真实 SQLite 调用 `mcp_invoke_until`；本域 HTTP／stdio JSON-RPC 真实协议测试 |
| R013-03 | HTTP cancel 真实 await worker；F031 §6 | initialize 取消不发送、call 后取消等到 loopback worker 结束、late receipt unknown、不重放 |
| R013-04 | 整体 deadline 和实际 cleanup budget；原短会话＋本次修复 | 前发送 deadline、call 后 deadline、body trickle 等测试；DNS 分离与 no-default-resolver 静态审查 |
| R013-05 | stdio child／Job／管道完整收尾；原 CR107-025-03 | 真实 node stdio 启动、initialize、call、取消、后代停止、stderr 洪流与断连 |
| R013-06 | 发送前／后区别、closed 不成功、unknown receipt 无重放；CR107-025-02/03/05 | 前取消／closed、协议错误／混合内容、发送后异常与有效 late receipt |
| R013-07 | Node authority／server fingerprint 归上层，不模型自授权 | FEAT031 checked callback 与取消事件集成，传输只接受 host-resolved Invocation |
| R013-08 | 真实版本、证据和全部 job 收集；项目 §7.2.1/8.2 | 最终 diff/hash、rustfmt、根统一 Cargo；未运行 Rust 测试明确记未执行 |
| UI-SCROLL-001 | 不适用：仅后端 MCP 传输，无 UI／滚动容器修改 | 不代签已有 UI 视觉／动态验收 |

## 3. 交付、回退与当前状态

复用现有 mcp_server 和后台计数，无新表／迁移／持久化凭据；本包不提升 Story 为完成。回退只撤本包 hunk／新模块，保留其他作者修改；已发外部副作用不能回滚、不自动重放。

2026-12-20：本方案在编码前登记，接口已与 `broker031-finish` 固定；Rust 编译和新测试交主代理本轮串行执行，不以已有 CI／旧 478 项回归代签。

### OAuth refresh 最小接缝扩围（编码前追加）

主代理已读首版核心并明确批准扩至原 `capabilities.rs:3179～3276` 的 OAuth token refresh transport 调用：只让刷新 HTTP 使用同域有界 DNS 与 `min(15s,原 deadline 剩余)`，不修改 token 存储、成功 CAS、60 秒临近过期触发条件或授权逻辑。原同步凭据 API 保留；普通／Node async 调用使用同一加载／触发／CAS／保存私有阶段和可取消 refresh 入口。同步兼容桥在线程内运行同一有界 async transport，并真实 join，不 detach。

刷新阶段不能把 access_token／refresh_token／client_secret、端点或 form 放入错误／模型；停止后的有效响应只记录“是否收到”，不保存 late token、不自动重放。工具调用尚未发送与 OAuth refresh 请求可能已发分别标注；原刷新失败的 expired 处理保留。新增 loopback HTTP form 测试真实记录提交次数后返回合成 token，覆盖取消／deadline／发送前停止、worker 终态和敏感 late 响应不泄露，不读取真实凭据或发外网。

## 4. 本轮实际实现、冻结与交接

已实现但 **Rust 尚未编译／执行，不是发布或逐 AC 验收通过**：

- `capabilities` 保留原同步／普通会话 API，导出 `McpInvocation`、`mcp_invoke`、`mcp_invoke_until`、`mcp_call_tool_until`、`mcp_call_tool_checked`；checked 的 8 参数签名已与 FEAT031 owner 固定。纯传输不依赖 AppHandle、不序列化 host config，不授予 Node authority。
- HTTP 取消／原 deadline 分支持有并 await 同一 blocking worker（queued 可 abort，但仍 join）；默认短会话整体 120s，初始化最多 10s，单次 HTTP I/O 最多 20s／原 deadline 剩余。解析 IP 固定后不使用 ureq 无界 DNS。取消／deadline 的 late receipt 是 unknown，不转成功、不自动重放。
- stdio 使用 suspended Job、同 future 所有的管道与 inline stderr drain；没有独立 pipe task／2 秒丢弃 future。清理预算 5s 内终止树、wait 和 drain；未证明清理稳定标记 `MCP_UNKNOWN + MCP_CLEANUP_INCOMPLETE`。Windows 是本轮进程树验收目标；其他平台进程组／系统 DNS helper 仍需独立实测。
- OAuth refresh 保留原读取、资源 URL 绑定、60 秒临近过期触发、失败 expired 处理、成功 `authStatus + authCredentialRef` CAS 和 token 保存；同步兼容线程真实 join，async checked 贯穿原 abort/deadline。刷新最多 15s／原 deadline 剩余。错误只报告刷新阶段／工具未发／请求可能已发／是否收到 late response，绝不含 late token 或 form。
- 新增本域 **18 项 Windows Rust tests**（非 Windows 15 项）：真实 HTTP JSON-RPC＋临时文件写／hash／SSE、initialize/call 取消、原 deadline/body、closed、URL userinfo 拒绝；真实 node stdio 写／关闭／超时／断连／后代＋stderr；固定 DNS helper 静态及 numeric-IP 原生只读测试；错误分类；5 项 OAuth loopback form／取消／deadline／无发送／同步桥测试。另将原 2 HTTP＋2 stdio 测试改成同一 `mcp_invoke`，原结果解析测试保留。测试没有 fake AppHandle、业务 session 或假业务成功。

### 实际检查与未执行项

| 项目 | 本轮结果 |
| --- | --- |
| R013-01/07：授权／凭据／配置兼容与接口 | 本域最终 diff 已核；只触及 MCP 核心及获批 refresh 接缝／对应 tests，无其他源或依赖变更；正式 Node fingerprint/authority SQLite 全链由 FEAT031＋root 验证 |
| R013-02～06：真实 runtime tests | 测试已写，**未执行**；不能以源码或静态检查代替 HTTP／Job／OAuth 运行证明 |
| R013-08：rustfmt | `rustfmt --edition 2021 --config skip_children=true --check` 对三份 Rust 源 exit 0 |
| R013-08：diff | `git diff --check -- src-tauri/src/commands/capabilities.rs` exit 0；该文件 233 add／316 del；新两份模块单独 rustfmt 检查通过 |
| R013-08：fixture/static | Node `vm.Script` 检查 stdio fixture 通过；7 项静态 invariant（无 spawned pipe task／pending、worker await、cleanup 标记、late response 字段、Invocation Clone 且无 Debug/Serialize）通过。**不是 Rust 编译／runtime tests** |
| R013-08：jobs／副作用 | `job_list` 返回无后台 job；本包未 Cargo、未启动真实 MCP／外网／付费接口、未读用户配置或密钥，未安装／下载／发布／替换便携版 |
| UI-SCROLL-001 | 不适用，未修改任何 UI；不提升现有界面或视觉验收结论 |

冻结 SHA-256：

| 源 | SHA-256 |
| --- | --- |
| `src-tauri/src/commands/capabilities.rs` | `B95FCC0AFCAFE0EDBF727964C3705354D72535B06DFE8D59C0ED7348C98112AC` |
| `src-tauri/src/commands/mcp_transport.rs` | `39AB8A3D1803E17669F393ABE595F9A04772C333D7DEC681FE6305DC40614A08` |
| `src-tauri/src/commands/mcp_transport_tests.rs` | `E8CF6A363D3AB812D13BA6F19E5ED6F4E4BFEFCE9192B9B4DB4755CF972961B6` |

交 root 的精确编译／测试接力（本包不执行）：

```text
cargo check --lib
cargo test --lib commands::capabilities::mcp_transport::tests -- --test-threads=1
cargo test --lib commands::capabilities::cr107_mcp_results -- --test-threads=1
cargo test --lib commands::capabilities::cr107_stdio_cancel_tests -- --test-threads=1
cargo test --lib commands::capabilities::oauth_tests -- --test-threads=1
```

最后一组保留真实外部 MCP ignored 项，不能计为通过或用 `--ignored` 读取真实凭据。FEAT031 owner 的真实 SQLite broker tests 必须用这三份冻结源新编译执行；旧 source／CI 结果失效。源码 writer 在交接后停止，root 发现编译或 runtime 失败回本 FEAT013 owner，不由其他 Feature 覆盖修复。
