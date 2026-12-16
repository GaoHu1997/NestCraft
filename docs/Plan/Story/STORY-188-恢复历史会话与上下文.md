---
id: STORY-188
type: story
parent: FEAT-048
title: 恢复历史会话与上下文
status: 待确认
owner: IPC-A-20261210
---

## 用户价值
用户关闭并重新打开应用后，仍能看到原会话内容并继续追问。

## 验收标准
- AC-01 历史消息按原顺序加载。
- AC-02 输入区恢复原项目和工作目录绑定。
- AC-03 历史读取失败时保留现有内容并给出重试入口。

## 建模依据
- `docs/Plan/Feature/FEAT-011-会话历史与后台任务.md`
- `src-tauri/src/commands/chat.rs`
