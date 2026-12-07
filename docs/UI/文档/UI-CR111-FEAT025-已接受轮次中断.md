# UI-CR111-FEAT025-TURN-v1：已接受轮次中断

- 归属：FEAT-025／[STORY-090](../../Plan/Story/STORY-090-平台工具调用循环与自干边界.md)，CR111-025-TURN-01～07。
- 授权：用户「可以，就这么干，授权你开发」「把需要补全的能力补全」。本执行包先需求/设计；正式源由根登记版本、总览和准入后交独立本Feature执行。
- 可视资源：固定唯一入口 `../仿真原型UI.html?design=cr111-platform-turn&scenario=platform-interrupted&theme=light&state=interrupted`，仅该入口路由到 `chat-resume-design/index.html`；route 对 `scenario`、`theme`、`state` 做白名单转发。新增CSS/JS仅用于合成故障演示，不接入正式业务。旧CR037三态保留，只有明确 `scenario=platform-interrupted` 才展示本稿。
- 现行版本：UI-CR111-FEAT025-TURN-v1.1（修正textarea键盘焦点环）；资源/规范SHA见[实际设计结果](../../Test/results/cr111-feat025-turn-design-dec02-r3/result.json)。原需求/数据方案见[LLD](../../LLD/LLD-CR111-FEAT025-终态回执与中断恢复.md#2026-12-02-accepted-轮中断增量方案与实现状态)、[DB](../../DB/DB-CR111-FEAT025-工具回执恢复检查点.md#2026-12-02-已接受轮次生命周期增量设计)。v1.0原始检查截图保存在dec02-r2并保留历史，不再作为当前hash。

## 页面与状态

| 场景 | 可观察行为与视觉 |
| --- | --- |
| F025-TURN-UI01 interrupted | 原user保留，之后显示系统卡“上一轮已中断”与“未完成”标签，安全原因明确未自动重新发送；输入区可编辑、可发送新消息 |
| F025-TURN-UI02 tool-unknown | 卡片说明原工具结果尚未核实、未自动重新执行、按原记录对账；不把unknown写成未执行/成功，不提供新执行按钮 |
| F025-TURN-UI03 long | 长历史和长草稿独立滚动，卡片可通过消息滚动查看；不重绘/丢失原草稿或选择 |
| F025-TURN-UI04 new-message | 新输入正常追加，旧提示仍属于原轮；demo发送只更新合成视图，0模型/工具调用 |
| F025-TURN-UI05 completed | 已完成保存的轮次无中断卡，原回复保留 |

加载/读取错误/无权限尚无可核验生命周期时不伪造新中断卡，沿现有聊天加载及错误处理；空会话没有轮记录、无此卡。没有弹窗/展开操作/新的权限或执行按钮，禁用和成功状态由既有输入行为继承。正常native的fresh/blocked仍采用CR037，不能混用标题或状态标签。

视觉复用现行断点卡：8px间距，1px虚线notice边框、8px圆角、8px 10px内边距、18px图标、12px600标题/11px原因、最大92%消息宽度。`kind=platform-turn-interrupted`不使用fresh/blocked标签，仅“未完成”。宽720消息画布与390窄视口均可读，浅/深现行notice令牌。整聊天壳、模型选择、导航和工具卡不由本稿改版。

## UI-SCROLL-001义务

已读[UI-CR049-v1](UI-CR049-滚动条按需显示.md)和[CR-049](../../PRD/CR-049-滚动条仅在滚动时显示.md)，采用版本及SHA在result.json。适用消息区与长草稿textarea：初始/静止透明、实际位置变化只唤醒目标、末次700ms隐藏、连续滚动重计时；hover/focus不唤醒，保原宽、值/选区，嵌套各自计时。短状态没有溢出，不制造滚动；既有永久隐藏横条保持。

设计index原滚动实现曾把timer放所有容器之外；本次改为每容器闭包计时，保留原三态样式/结构并修正容器相互干扰。该调整仅设计资源，正式共享scrollbar.ts不受本包修改。

## 软件准入及对照

软件采用同样例/主题/视口/状态对照本卡及长消息/草稿动态。设计检查不等于正式MessageList/Tauri/IPC/真实故障通过。实施文件和持久/消息投影接口见LLD，不能前端猜测中断。唯一入口及总览已登记，设计源、UI-CR049／CR-049资源指纹见结果JSON；正式源准入范围、文件hash与验证责任以本轮实现包为准。尚未用户验收或发布。
