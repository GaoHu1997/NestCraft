---
id: EPIC-022
type: epic
title: 平台配置、智能编排与交付治理
status: 待确认
owner: IPC-A-20261210
---

## 目标用户与价值
让用户集中配置模型供应商、权限、主题、日志和更新，并用正向/逆向编排把需求、设计与代码证据组织成可审查的交付流程。

## 范围
- 供应商、密钥、模型目录与默认路由。
- 主题、日志、数据目录与版本更新。
- 正向/逆向流程模板、运行记录与候选审核。

## 不包含
- 自动替用户接纳逆向候选或伪造需求页结果。
- 无模型配置时假装逆向已完成。

## 成功标准
- 供应商配置可测试并绑定到会话模型。
- 编排运行可查看节点状态、产物与失败原因。
- 逆向候选未经审核不会写入正式需求。

## 建模依据
- `docs/Plan/Feature/FEAT-013-统一设置入口与菜单.md`
- `docs/Plan/Feature/FEAT-031-流程编排与定时触发.md`
- `docs/Test/REPORT-CR143-六步逆向模板调整.md`
- `src/modules/orchestration/OrchestrationPanel.tsx`
- `src-tauri/src/commands/orchestration/`
