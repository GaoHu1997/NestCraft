# WP-139-15 执行器目录与安装后端检查点

- 日期：2026-12-04，项目 `com.agentworkbench.app`，唯一 Feature `FEAT-015`，Story `STORY-174`，执行上下文 `/root/wp138_sdk`；本检查点由包15维护。
- 正式授权：主协调上下文已记录用户原话「授权开发」，覆盖 CR-139 首期三个工作包；见本次协调授权记录。当前切片只实现目录、检测和安装后端及 API 合同，软件界面等待原型浏览器走查，不能凭静态检查放行。
- 源：CR-139 SHA-256 `7B183DDFE7EC1C8A7C501FC0D79284D7525CC2FD6CFFCE3E17AC60A34735BA74`；STORY-174 `4290992F9EBA8C5F8BD3E42D205BC76A761A6B7B7D8295A60CA41E471C889E75`；LLD v3 `FA65C91CA175178996FB42E29F45B52208BF2D58F3A3B02BF63F159790BD626A`；DB-FEAT-001 `B57D137148A32B4883BB67D052FE5A4AB8E1325CA2CCD77880C6D4C706DC6795`。它们是接手指纹；协调者更新授权／状态导致后继版本时保留此记录并另核对范围。
- UI：UI-CR139-v1 `4692F23DCFEBD6FF5533B11C933346DFDB4843523E0E6B78C911E850E57C6FD8`，SC-139-01～03/08；当前不修改正式界面。UI-SCROLL-001/UI-CR049-v1 `B614AE94CDE47545FC7240145B942D64567331D7F74AA59FD4982051F0F7B67E`；CR-049 `FA02FFC64E7A51E024E8B4E2122AFF70D82D7615FF3FDBFAC640FA4E6A6FBEE2`。后续 UI 容器为设置正文、卡片、版本／日志弹层，必须逐项取动态证据。本切片未验证 UI，不能标 AC-07/08 通过。
- 基线：分支 `codex/provider-integration-research`，HEAD `d18da4bb522b3d2055150b88818f5f785e15b482`。接手时所有未提交差异均在 docs，包括 CR-139 需求、方案和原型，保护既有改动。
- 源码写入权：`src-tauri/src/commands/sdk.rs`、`src-tauri/src/commands/sdk/`、必要的 SDK DTO、`src/api/index.ts` 的 SDK 段。子任务只持有 `sdk/managed.rs`。其他 Feature 的配置／会话和所有正式界面均不在本切片写入权内。

| 义务 | 当前切片与验证 |
| --- | --- |
| AC-STORY-174-01 | 六 ID 后端单一 descriptor；snapshot IPC 增量投影，原消费默认契约兼容；序列化和单源合同测试。 |
| AC-STORY-174-02 | 官方手动渠道只允许检测；DSH 固定核心包／Node／显式预发布许可，独立受管代次；隔离进程与包清单测试。真实发行尚未执行。 |
| AC-STORY-174-03 | 纯 `--version`、限定 argv、无会话命令、进程超时、入口 hash；安装与适配器/auth/provider 分离，未知固定关闭。 |
| AC-STORY-174-04 | 后端每 SDK 任务互斥、取消保留旧成功、限长脱敏日志；界面五条历史／重开待后续 UI 切片。 |
| AC-STORY-174-05 | 受管安装版本代次独立，外部所有权拒绝卸载，保留旧入口／登录／历史和原三目标 enabled；隔离目录测试。 |
| AC-STORY-174-06 | 新检测保存在版本化设置，新增 cli_sdk 行不投影为 installed，防止旧下游无适用面地读取。目录拒绝普通会话以外的调用面，普通会话也因适配器未验证保持关闭。后续运行入口由责任包复核。 |
| AC-STORY-174-07/08 | 未执行、待 UI 设计实际浏览器验证及后续软件对照／滚动动态证据。 |

## 数据与兼容决定

复用 `setting_default`，新执行器每个 ID 的 `executor.instance.v1.<id>`（scope=`executor-sdk`） 保存 schema、修订、最后一次检测、最后成功入口以及受管安装指针。前端不能写入任意 adapter 能力。旧 `cli_sdk` 只保留 ID、启停与目录种子，新 ID 行不写 installed；SDK IPC 的新状态来自该版本记录。这是防止现有编排直接扫描已安装行而意外开放新目标的兼容桥接，不把安装等同发送就绪。旧三目标保持已有持久化语义。无新表或历史迁移。

## 计划与结果

1. 固定目录／IPC 和失败关闭合同：后端完成，已交包14／11。
2. 实现纯版本检测、版本化实例及受管安装：后端完成，SettingsSdk 未改，真实安装未执行。
3. 定向测试、兼容复核、交接包14／11：Windows同源夹具21/21通过；完整lib宿主断言前0xc0000139，最终 cargo check --locked --offline --lib exit 0，源码已锁定，用户验收及UI待证。

当前工具列表无 `update_plan`，已搜索未发现；本检查点代为记录本包计划。最新源核对已确认正式授权条款，范围仍按独立后端／UI待准入：CR-139 `32F1E043E538375829A684D94164E4E7EA517EBAFC38826CD5800549726A6A20`，LLD-CR139 `5C7951507387FF2A4604139AFE7A75F2940DC96683163577E6B39F811C801368`，UI-CR139 `7D6EB9485DE48A48C05AED12329DEA0D26DBF05D9CDC9D130AA2F9B30159B199`。

实际验证：[REPORT-WP13915](../Test/REPORT-WP13915-SDK目录与安装后端验证.md)。源为 sdk.rs、sdk/catalog.rs、sdk/managed.rs 和 API SDK 段，其他 Feature 更改由各 owner 负责。所有子任务 writer 已中断，不再持有业务写入权。当前无本包活动的真实CLI／安装进程，未写外部用户home、真实账号或生产数据库，未发起发布或远端操作。

终轮源／验证以 REPORT-WP13915 §5 为准；正式软件 UI 不在本切片写入范围。源码写入已结束，可安全移交包14／11，未遗留运行进程或待发布任务。
