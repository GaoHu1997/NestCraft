# UI-BUG021-v1：知识库独立权限

- 唯一公开入口：[仿真原型UI.html](../仿真原型UI.html?design=knowledge-inline-markdown) → 管理 → AI授权。
- 资源review-cr111.js/css仅授权区域增量；继承CR111壳和状态，三列读/写/删checkbox；首次写删都不勾选；选一项不影响其他项。提示“按项目分别选择读、写、删权限。默认全部关闭；写入需版本校验，删除进入回收站；AI不能修改授权”。
- 场景SC118-01正常三开关/草稿/保存；02取消/失败保稿/部分成功；03加载/空项目/读失败重试；04无管理权限禁用；05长清单700ms动态滚动；06浅深/1280×720、390×844。无新增弹窗或文档编辑状态，沿用既有操作反馈。
- UI-SCROLL-001源UI-CR049-v1；滚动条占位/overflow保持，不因checkbox变化重绘列表或清选择。
- 对应KnowledgeHome.tsx GrantPanel和Reader授权说明；采用前必须完成实际查看/hash/总览登记；当前设计检查已完成，软件按本版实施并定向验证，完整视觉验收待关闭。

- 2026-12-01：Chrome headless实际查看浅/深1280与390收侧栏状态，三开关可见，7项行为断言通过；动态滚动初始/滚动/停止截图已保存在docs/Test/screenshots/cr118。资源SHA256见[基线](../../Test/cr118-design-baseline.json)。窄屏侧栏动画等待250ms后查看。

- 真实Tauri与成对截图见[REPORT-BUG021](../../Test/REPORT-BUG021-知识库操作授权修复.md)，不将三开关功能通过等同全软件视觉一致。
