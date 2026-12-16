---
id: FEAT-057
type: feature
parent: EPIC-022
title: 正逆向编排、候选审核与交付治理
status: 待确认
owner: IPC-A-20261210
---

## 目标
用流程模板组织正向设计与逆向取证，保存运行记录，并在审核后决定是否登记需求。

## 范围
- 正向、逆向、空白流程模板。
- 节点输入输出、并行分支、失败与重跑。
- 逆向候选证据、未知项和人工接纳。

## 成功标准
- 运行前核对项目、模板和模型配置。
- 节点产物可查看且失败原因可定位。
- 未经审核的候选不会进入正式需求树。

## 建模依据
- `docs/Test/REPORT-CR143-六步逆向模板调整.md`
- `src/modules/orchestration/OrchestrationPanel.tsx`
- `src-tauri/src/commands/orchestration/`
