---
id: FEAT-015
type: feature
title: "CLI SDK 装卸与会话可用性"
parent: EPIC-007
---

# FEAT-015：CLI SDK 装卸与会话可用性

> 2026-12-17 · **CR-162 三新执行器统一全局 npm 安装、界面对齐与路径规范化（已授权编码，已实现，验证中）**：响应用户反馈 MiMo / Kimi / DSH 在设置 → SDK 与 CLI 中多出「可执行文件路径」「工具来源」等割裂字段、未装在全局 Node 且路径带 `//?/` / `\\?\` 前缀的问题。归属 [STORY-174 CR-162 增量](../Story/STORY-174-新增执行器目录与实例就绪.md#cr-162-三新执行器统一全局-npm-与界面对齐增量2026-12-17)，统一六款执行器全局 `npm -g` 装卸与检测、全链路剥离 Windows verbatim 路径前缀、收敛 `SettingsSdk` 为单一组件模板；权限按 ccgui 逐 CLI 定义（Claude/Codex 5 档、Grok/Kimi/DSH/MiMo 3 档），DSH 不区分稳定/预览。[需求与 AC](../../PRD/CR-162-SDK与CLI新执行器统一全局安装与界面对齐.md)／[技术方案](../../LLD/LLD-CR162-SDK与CLI新执行器统一全局安装与路径规范化.md)／[UI-CR162-v1](../../UI/文档/UI-CR162-SDK与CLI六执行器统一管理设计.md)／[验证报告](../../Test/REPORT-CR162-SDK与CLI新执行器统一全局安装与路径规范化验证.md)。

2026-12-11，[STORY-174安装增量](../Story/STORY-174-新增执行器目录与实例就绪.md#2026-12-11-安装修复增量)与[STORY-077角标增量](../Story/STORY-077-CLI与SDK管理评审调整.md#2026-12-11-操作记录安装角标增量)源码修复、技术验证通过，待用户验收；三款指定发行版隔离安装通过，51项UI与27项SDK合同通过。未替换便携EXE，普通会话开放范围不变。[报告](../../Test/REPORT-CR139-SDK安装修复-20261211.md)。

> 2026-12-09 CR-139-v3：继承用户「同意，授权编码」，本Feature责任Story按[现行分包计划](../../LLD/WP-CR139-v3-Kimi与Antigravity-CLI.md)推进。ZCode活跃执行退役、Antigravity取消，新增Kimi官方npm，MiMo／DSH统一npm；模型／工具全部取平台。设计52项通过，正式组件49项通过；真实安装／工具闭环仍验证中，未用户验收。[本轮报告](../../Test/REPORT-CR139-v3-npm与平台配置验证.md)。

> 2026-12-07 CR-140：用户「授权编码」，[STORY-077 顶部操作增量](../Story/STORY-077-CLI与SDK管理评审调整.md#cr-140sdk顶部操作2026-12-07) 验证中；registry 左半、记录入口同排居右。采用 [UI-CR140-015-v1](../../UI/文档/UI-CR140-FEAT015-SDK顶部操作.md) 与 [单 Feature 方案](../../LLD/LLD-CR140-FEAT015-SDK顶部操作.md)，正式布局已实现，隔离组件34项通过、完整视觉/滚动待验；[报告](../../Test/REPORT-CR140-FEAT015-SDK顶部操作.md)，不覆盖历史验收。

- 类型：Feature
- 所属 Epic：[EPIC-007 AI 设置与引擎管理](../Epic/EPIC-007-AI设置与引擎管理.md)
- 目标用户与价值：用户能了解引擎安装状态并从可用引擎中选择。
- 范围与边界：三个 CLI SDK 仿真安装、更新、卸载和候选同步。
- 负责人：主代理。优先级、依赖和迭代沿用所属 Story 记录。
- 当前状态：历史v3.0仿真待用户验收；原三种SDK范围不变。CR-053 命令工具（Shell）选择已于 2026-11-21 实现到正式软件（待验收）。CR-059 D/E（CLI 任务模型路由单行折叠、中文权限五档、移除难度/类型、缓存先行＋并发检测、SDK 卡片与 10 稳定版＋当前补入、Grok 画布收敛）**2026-11-23 已实现，验证中、待用户验收**；路由表在派发链路的实际消费属 FEAT-019，未实现。
- 整体验收：装卸后会话候选及时更新，失败时保留上次成功状态。

## 子项

- [STORY-025：SDK 装卸与已安装 CLI 过滤](../Story/STORY-025-SDK装卸与已安装CLI过滤.md)
- [STORY-030：CLI SDK 管理正式实现](../Story/STORY-030-CLI-SDK管理正式实现.md)
- [STORY-056：智能体管理与CLI配置实例设计](../Story/STORY-056-智能体管理与CLI配置实例设计.md)：[CR023](../../PRD/CR-023-智能体管理与子智能体实例调整.md)，仅设计，严格用户实例与两tab。
- [STORY-070：CLI 命令工具选择](../Story/STORY-070-CLI命令工具选择.md)：[CR-053](../../PRD/CR-053-CLI命令工具可选.md)，需求已确认、设计待评审；按 CLI 能力分层提供检测／选择，未实现。
- [STORY-077：CLI 与 SDK 管理评审调整](../Story/STORY-077-CLI与SDK管理评审调整.md)：[CR-059](../../PRD/CR-059-设置中心评审调整.md) D/E，Grok 标志居中（2026-11-23 修正 viewBox）、移除任务难度/CLI 级类型、任务模型路由（单行折叠、标签样式统一、模型标签悬浮 × 删除、兜底不可删且含思考等级；默认仅兜底、新增≤5）、权限中文挡位与侧栏一致、缓存先行快速加载、SDK 图2样式与版本下拉十版；**2026-11-23 已实现到正式软件，验证中、待验收**。替代 STORY-056 的 CLI 级任务门槛偏好。
- [STORY-083：修正 grok CLI 适配器](../Story/STORY-083-修正grok-CLI适配器.md)：[CR-064](../../PRD/CR-064-修正grok-CLI适配器.md)，修正启动参数（`--output-format streaming-json`）、思考档位 `--reasoning-effort`、MCP 注入（`GROK_HOME` 隔离）与 `XAI_API_KEY` 认证；已实现待验收。
- [BUG-044：Grok 会话模型选择未生效](../../PRD/BUG-044-Grok会话模型选择未生效.md)：2026-12-03 修复 ACP 会话只依赖 `--model`、首轮回退 `grok-4.6` 导致供应商 404 的问题；显式写入并确认模型后才发送 prompt。方案见 [LLD-BUG044](../../LLD/LLD-BUG044-Grok-ACP模型协商.md)，源码修复、7 项定向单测与真实 Grok CLI ACP 合成探针已通过，**待验收**；未替换便携版，真实 TierFlow 会话端到端未复验。

## 关联与证据

- [PRD-001](../../PRD/PRD-001-个人Agent界面需求.md#cr-012设置中心弹框模型供应商与会话切换sdk-装卸) · [LLD](../../LLD/LLD-FEAT-001-仿真原型.md#cr-012设置中心模型供应商会话切换与-sdk-装卸v30) · [UI](../../UI/文档/UI-FEAT-001-界面设计.md#v30设置中心与模型设置) · [REPORT-006](../../Test/REPORT-006-设置中心与模型SDK验证.md)；[DB](../../DB/DB-FEAT-001-知识授权与工作台数据设计.md#2-实体与约束逻辑字段尚无建表脚本)。


## CR-068增量

2026-11-23 本Feature的评审增量**设计中**；本批不授权正式编码、测试、构建或发布，原历史实现与验证不改写。子项：[STORY-077](../Story/STORY-077-CLI与SDK管理评审调整.md#cr-068增量)。

[需求范围](../../PRD/CR-068-界面评审差异与会话可用性补正.md)／[UI版本与覆盖](../../UI/文档/UI-CR068-界面评审差异与会话可用性.md)／[分特性工作包](../../LLD/LLD-CR068-分特性修复工作包.md)／[实际验证](../../Test/REPORT-CR068-界面评审诊断与设计验证.md)。准入须逐子项登记UI-SCROLL-001和设计/软件证据；不能跨Feature借共享组件或本轮CR编码。


## CR-085增量

2026-11-25 设置中心精简与配置交互补正，复用本Feature的 STORY-077，各Story增量为**设计中（待评审，无本轮正式编码授权）**；历史实现与验收保持。

[需求](../../PRD/CR-085-设置中心精简与配置交互补正.md)／[UI-CR085-v1](../../UI/文档/UI-CR085-设置中心精简与交互补正.md)／[方案](../../LLD/LLD-CR085-设置中心交互调整方案.md)／[设计验证](../../Test/REPORT-CR085-设置中心设计验证.md)。正式执行只允许本Feature的AC，须登记UI-SCROLL-001与源hash，不跨Feature实现。


## CR-099增量

2026-11-26 设置中心评审二轮（SDK 与 CLI 两块），复用本Feature的 [STORY-077](../Story/STORY-077-CLI与SDK管理评审调整.md#cr-095增量)；状态为**已实现，技术验证通过，待验收**（2026-11-26 用户「需要实现」授权），历史实现与验收保持。

范围：CLI 模型下拉为空时的可解释原因（AC-CR099-09）与权限挡位按 CLI 采用已验证定义、去掉未核验灰项（AC-CR099-10）。**已同批落地**：`chat.rs::validate_permission` 白名单扩为 Claude/Codex 五档、Grok 三档，`spawn_cli` 同步给出参数映射（Claude `plan/acceptEdits/auto/bypassPermissions`；Codex `read-only|workspace-write+danger-full-access` 与 `approval_policy`；Grok `--always-approve`）。单测逐 CLI 断言。**2026-12-02 BUG-036 补正**：设置页与 AI 对话框此前是两份权限表，现统一读 `cliCapabilities`，对话框不再出现不可选灰项，切换 CLI 失效档位回落并复核。[缺陷与验证](../../PRD/BUG-036-对话框权限档位与CLI管理不同源.md)。

[需求](../../PRD/CR-099-设置中心评审二轮与能力管理合并.md)／[UI-CR099-v1](../../UI/文档/UI-CR099-设置评审二轮与能力管理.md)／[设计验证](../../Test/REPORT-CR099-设置评审二轮设计验证.md)。


## CR-139 新增执行器方案增量（2026-12-04）

新增唯一子项 [STORY-174：新增执行器目录与实例就绪](../Story/STORY-174-新增执行器目录与实例就绪.md)，状态待确认，仅调研与方案。首期范围、现有 UI 继承、后续设计准入及验证门槛见 [CR-139](../../PRD/CR-139-新增CLI执行器与会话适配方案.md)／[LLD](../../LLD/LLD-CR139-执行器目录与会话适配方案.md)。未修改正式软件，历史状态及验收保持；新可操作稿与真实执行器实测尚未完成，不开放未核验能力。
