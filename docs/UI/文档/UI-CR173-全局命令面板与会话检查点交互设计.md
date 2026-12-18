# UI-CR173-v1：全局统一命令面板、活动通知中心与 AI 会话检查点审阅设计

- **设计版本**：`UI-CR173-v1`
- **关联需求与方案**：[CR-173](../../PRD/CR-173-全项目性能架构交互体验与智能编排全景升级.md) · [LLD-CR173](../../LLD/LLD-CR173-全项目性能架构交互体验与智能编排技术方案.md)
- **唯一公开原型入口**：[仿真原型UI.html?design=global-ux-cr173](../仿真原型UI.html?design=global-ux-cr173)
- **内部资源与指纹**：`docs/UI/global-ux-cr171/index.html`（SHA-256：`8844D6149216EB99ABF3818863273A421DC36F013C3F10D6C8F94003109D29FD`）
- **滚动条规范登记（强制）**：严格遵守 **`UI-SCROLL-001`**（[UI-CR049-v1](UI-CR049-滚动条按需显示.md)，hash `A7CFE6449D07A76B0C83C9F3C6DB280A3F42EB4AFE00DEB4D3882AF7EA3FBD7C`）——静止态滑块与轨道全透明，实际滚动激活 `.scrollbar-active`，停止滚动 700ms 自动隐藏，悬停/聚焦不唤醒，嵌套滚动容器独立计时；同时修正 `src/theme/base.css` `*::-webkit-scrollbar*` 选择器以消除 `color-scheme` 下子滚动区的静止原生滑块外露。

---

## 1. 受影响场景与状态覆盖清单

| 场景编号 | 界面与交互位置 | 覆盖状态 | 正式实现文件 |
| --- | --- | --- | --- |
| `SC-173-01` | **全局统一命令与混合秒搜面板（`Ctrl+K` / `Ctrl+P` / 顶栏搜索按钮）** | 默认常用聚合态、关键词跨 6 类混合命中态、分类胶囊筛选态、`>` 快捷命令前缀态、加载中、无匹配空状态、浅/深主题与窄屏 | `src/components/CommandPalette.tsx`、`src/components/command-palette.css`、`src/App.tsx` |
| `SC-173-02` | **顶栏全局活动与系统通知中心（铃铛抽屉）** | 待审批高危操作黄色警示卡、活跃运行项目直达卡、后台任务进度条卡、编排完成/失败回执卡、无通知空状态、铃铛右上角未读/紧急圆点 | `src/components/ActivityCenter.tsx`、`src/components/activity-center.css`、`src/App.tsx` |
| `SC-173-03` | **AI 会话工作区变更审阅条、着色 Diff 弹窗与 Worktree 一键合并** | 无变更自动隐藏、收起汇总态（`变更 N 个文件 +X -Y`）、展开文件清单滚动、点击文件着色 Unified Diff 弹窗、独立 Worktree「合并回主目录」二次确认与结果提示 | `src/modules/chat/WorkspaceChangesBar.tsx`、`src/modules/chat/workspace-changes.css`、`src/modules/chat/ChatPanel.tsx` |
| `SC-173-04` | **AI 长会话分页加载条与用户消息「回退到此轮」检查点弹窗** | 顶部「展开更早记录 / 加载更早历史」胶囊按钮、用户消息悬停 `↩` 回退按钮、回退双选弹窗（「仅回退对话」vs「同时回退对话与代码文件」及无快照禁用提示） | `src/modules/chat/MessageList.tsx`、`src/modules/chat/ChatPanel.tsx` |
| `SC-173-05` | **跨模块一键投喂 AI 与关闭窗口 Tab 内存分级弹窗** | 编码区顶栏「发送到 AI (`Ctrl+L`)」按钮、需求阅读页顶栏「发送到 AI」按钮、服务器终端选中文本右上浮现「AI 诊断选中日志」胶囊；关闭窗口 Tab 弹窗新增「释放内存并关闭」选项 | `src/modules/editor/index.tsx`、`src/modules/projects/RequirementsReading.tsx`、`src/modules/servers/TerminalPane.tsx`、`src/App.tsx` |

---

## 2. 原型与软件同条件视觉核验记录

- 原型与真实 React 组件均在 `1440×900` 视口（100% 缩放、Microsoft Edge 无 `--hide-scrollbars`）完成浅色与深色成对截图及 `read_image` 逐张目视审查（证据目录：`docs/Test/screenshots/cr173-software/`，共 6 张），确认：
  1. 输入框聚焦无多余双层蓝色内描边；
  2. 静止态滚动容器无常驻灰色滑块；实际触发 `scroll` 时激活 `.scrollbar-active`，停止 700ms 后自动恢复隐藏；
  3. 浅色与深色主题下文字对比度、徽章圆角、Diff 绿增/红删着色及弹窗层级均清晰协调、零遮挡错位。
