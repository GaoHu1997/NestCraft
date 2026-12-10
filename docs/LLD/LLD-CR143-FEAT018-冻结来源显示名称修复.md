# LLD-CR143-FEAT018：冻结来源显示名称修复

- 身份：projectId `AI_Delelovelop`，featureId `FEAT-018`；STORY-038 AC09～11，NV143-05；日期2026-12-08。
- 授权：承接CR143「授权编码」「继续。完成所有」，只修后端来源显示元数据。责任为 `requirement_orchestration.rs`、其现有测试和本文；主代理受检集成，其他代理并行工作，禁止回退其改动。
- 有效设计：UI-CR143-v1.1来源／执行阻断继承v1，其“当前选择名称／ID”已具可查看设计。UI-SCROLL-001采用UI-CR049-v1／700ms，规范hash `a7cfe6449d07a76b0c83c9f3c6db280a3f42eb4afe00deb4d3882af7ea3fbd7c`。本包没有滚动容器代码变化，长名称和阻断清单仍需根原生动态及成对图验收。

## 根因与选择

真实来源回执只复制 `context.scope` 的kind／ID／版本，遗漏同一快照已经拥有的 `preview.title`。UI现有读取器支持顶层title及阻断项title，却没有收到这些字段，导致只显示ID。

不能在scope加title：该输入使用 `deny_unknown_fields`，会改变既有请求契约。不能运行时查最新名称：会使旧运行显示漂移。选定兼容增量为：回执顶层title来自当前已冻结preview；快照单独保存选中叶子Story的ID→名称映射，构建回执时给既有excluded／executionBlockers的显示投影附title，并附独立planningStoryTitles清单。既有ID列表、typed阻断结构、scopeHash及请求摘要算法不变；名称本身仍由既有源文档hash保护。

## 边界与兼容

新显示字段只由服务器权威需求源解析器产生，不接受客户端名称。旧schema1／schema2回执无这些字段仍可读取；新字段不是执行资格或范围依据，`verify_definition_scope`继续使用数据库权威回执并复核当前源hash、成员、权限与阻断。用户改图上显示title或删除投影不能解除执行阻断。名称变化后旧回执保留旧名称，当前源变化仍要求重新生成，不更新旧记录。

无需数据库迁移：显示元数据保存在已有版本化回执JSON，新增快照内部映射只活在服务端生成时。无模型、CLI、用户数据、发布或其它Feature变更。

## 验证与计划

1. 已完成：核对工作包、有效UI与两份责任源根／worktree hash一致。
2. 已完成实现：顶层title、独立planningStoryTitles、阻断／排除title显示投影；ScopeSnapshot内部持有从权威story_sources解析的名称映射，不变typed范围。
3. 已完成本包验证：rustfmt和责任增量差异检查通过；确切生产回执类型／方法和parse_receipt摘取到独立临时crate，编译通过，4条显示／旧schema／伪造字段／范围校验契约测试通过。该摘取测试不包含真实需求源、Git、SQLite与Tauri，不代完整组合测试。
4. 待根验证：正式测试文件已从22增至26条，新增三层级名称、阻断／排除显示及旧hash域、冻结旧显示及真实源变化拒绝、旧schema／伪造字段不能绕数据库权威复核。完整26条及原生来源抽屉成对／动态验证由根执行，未执行不记通过。

宿主检索无 `update_plan` 工具，本文维护计划，不伪造工具调用。
