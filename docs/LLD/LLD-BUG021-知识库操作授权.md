# LLD-BUG021：知识库操作授权

- 工作包 WP-BUG021-008；projectId=AI_Delelovelop，featureId=FEAT-008；负责人 grant_fixes。
- [需求](../PRD/BUG-021-知识库独立读写删授权.md)、[UI](../UI/文档/UI-BUG021-知识库独立权限.md)、[DB](../DB/DB-BUG021-知识库操作授权.md)。
- 计划：1查根因和设计；2完成准入后实现授权存储/界面/工具门禁；3定向测试与成对视觉；4同步文档和未验证范围。
- 根因：GrantPanel使用Set只存readAllowed，LibraryGrant和project_library_grant没有写删字段；set_kb_grant工具直接调用所有者IPC函数，缺少主体区分，AI可自授权读取。
- 修改：KnowledgeHome GrantPanel改为三布尔值项目映射；API/Rust LibraryGrant补字段；kb_grant_set接受可选写删，旧三参数调用保持已有写删，不自动扩权；UI一次传三项。新增字段迁移默认0、CHECK 0/1；共用revision每次保存递增。
- 操作网关：knowledge_write(libraryId,noteId,expectedHash,content)只更新既有Markdown；knowledge_delete(libraryId,noteId,expectedHash)只单文件入回收站。入口由ai_tools knowledge_project_id绑定宿主身份；MUTATION→DB锁序，库必须managed-directory+enabled。操作授权独立：不要求为了写而勾读；expectedHash可由用户显式提供，不借写返回旧正文。
- 写复用files::save_markdown的CAS/备份保护及saved_note派生索引；删核对同一hash、再recycle_checked，移除文档索引登记并标记派生索引待更新。变更后用户显式更新知识库发布索引；旧引用源核验拒绝。
- 关闭set_kb_grant目录条目，兼容旧调用时直接KNOWLEDGE_DENIED，不读取传入ID、不调用owner函数。新建库只授予创建者读取自身新库，不允许AI借此改既有库授权。
- 允许文件：KnowledgeHome.tsx、API授权类型段、models.rs LibraryGrant、db迁移、knowledge.rs授权/新模块挂载、独立kb_permissions.rs、ai_tools目录和分发精确段、tool_groups/capabilities工具登记。Reader只授权文案段，须与FEAT009协调。保护所有既有dirty/CR117源码，不格式化共享文件。
- 义务：AC-STORY-009-BUG021-01..05；UI-SCROLL-001采用UI-CR049-v1，SHA256 a7cfe6449d07a76b0c83c9f3c6db280a3f42eb4afe00deb4d3882af7ea3fbd7c；授权长清单/工具主区，初始隐藏、滚动显示、连续重置、停止700ms隐藏、嵌套隔离、焦点/勾选保持。设计/software同条件序列。
- 验证：迁移幂等/旧授权不提权；8种操作矩阵、撤权、伪造身份、source变更、CAS失败原件不变、删除可恢复、AI自授权拒绝；三开关保存/取消/部分失败/暗色窄屏；构建和真实Tauri独立环境，不碰用户数据。
- 状态：设计与总览已登记，2026-12-01进入正式实现与定向验证。

- 设计检查：2026-12-01，7项通过，浅深1280及窄屏390实查看；指纹docs/Test/cr118-design-baseline.json。主协调者已在设计总览以BUG-021登记，本版进入正式实施。

## 实施细化

- 身份与授权检查置于SQLite IMMEDIATE事务内，串行化跨进程授权变化和文件提交；同进程MUTATION→DB顺序保持。版本检查与删除移动持有同一Windows独占句柄，跨磁盘无法原子回收则拒绝并保留原件，不退化为先复制后删除。
- expectedHash兼容所有者fnv1a64及canonical读取返回sha256。Markdown限制继承现行1MiB编辑预算；Office/PDF阅读移除上限与本操作无关。
- list_kbs只返回宿主项目具任一独立权限的启用库id/name/权限，不暴露未授权库或本机sourceRef路径。写/删独立权限可发现获授权库，但不因此取得正文读取。
- 实现新增knowledge_files.rs安全回收/版本兼容段、capabilities/tool_groups与platform_agent副作用登记；仅这些精确段，不改其他Feature。

- 2026-12-01验证：permissions 6/6、ai_tools 15/15、tsc通过，真实Tauri+stdio与动态滚动结果见[REPORT-BUG021](../Test/REPORT-BUG021-知识库操作授权修复.md)。

- 收尾审查：legacy knowledge_links/graph同样强制knowledge_project_id，不保留模型伪造项目、不允许无宿主owner路径；同一ai_tools15/15复验。
