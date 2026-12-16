---
id: STORY-215
type: story
parent: FEAT-062
title: 用内置工具创建需求文档
status: 待澄清
---

## 目标
作为使用者，我希望在 AI 侧栏说一句话就能让平台创建项目或需求文档，而不是手动点击多处表单。

## 本次包含 / 不包含
- 包含：workbench 工具目录与总闸、schema 校验、项目/需求/知识库/服务器四域只读或受控写入、调用结果回显。
- 不包含：删除类工具、知识内容写入、密钥导出。

## 验收标准
- AC-STORY-215-01：给定内置工具总闸开启且项目已绑定，当请求创建需求文档，则文档写入项目 docs/Plan 并返回编号与哈希。
- AC-STORY-215-02：给定工具参数不符合 schema，当调用，则平台拒绝并返回具体字段错误，不写入任何文件。
- AC-STORY-215-03：给定内置工具总闸关闭，当 AI 尝试调用，则该工具不出现在可用清单中。

## 建模依据
- 平台规则与流程：AGENTS.md §7.2.1、§8.1。
- 文档：docs/LLD/LLD-CR060-AI内置工作台工具集实现.md、docs/Plan/Story/STORY-079-AI内置工作台工具集.md。
- 代码：src-tauri/src/commands/ai_tools.rs（TOOL_COUNT、workbench_tools、validate_tool_arguments）、tool_groups.rs、capabilities.rs。
