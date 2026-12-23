# LLD-CR185 / FEAT-001：项目标识创建支持

- 关联：[CR-185](../PRD/CR-185-新建项目可填写项目标识.md)、[STORY-246](../Plan/Story/STORY-246-新建项目可填写项目标识.md)；唯一业务归属 FEAT-001。
- 状态：实现完成、验证中；用户 2026-12-22 明确「授权编码」。仅此故事，复用现有项目管理页与创建命令；不做其它 Feature。前端 build 与 Rust lib check 通过，Rust 测试进程启动失败，正式软件视觉对照待执行，详见 [REPORT-CR185](../Test/REPORT-CR185-项目标识验证.md)。
- UI 先行基线：[UI-CR073-r3 / CR-185](../UI/文档/UI-CR073-项目管理与需求工作区修正.md#6-cr-185新建项目可填写项目标识设计基线软件验证中)。设计原型交互／1440×900 与 390×844 检视、失败反馈、目录往返及 UI-SCROLL-001 动态证据见 [Story](../Plan/Story/STORY-246-新建项目可填写项目标识.md)。

## 契约与流程

1. 新建表单只在新建模式显示可编辑可选 ID；编辑模式只读且继续用现有 `project.id`。草稿留在原表单状态，目录选择对话返回不重置。
2. 前端可传 `projectId?: string`；`create_project` 末尾追加 `id: Option<String>`，旧 Rust 内部调用传 `None`，外部旧调用不传字段仍兼容。API 将缺省映射 `null`。
3. 宿主统一 `trim`，空／纯空白按未提供处理。非空只接受 1～64 ASCII 字节、`[A-Za-z0-9][A-Za-z0-9_-]{0,63}`；保留大小写，按 SQLite 默认 binary 相等判重。
4. 有值先验证，再查同值冲突，重复即返回可读错误，不创建、不回退生成；插入阶段若遇到跨进程竞争造成的 ID 主键冲突，也将其映射为同一可纠正提示，不覆盖已有行。空值调用现有 `new_id("proj")`，先查重并避开已存在 ID；数据库连接由既有全局互斥锁串行访问，`project.id` 主键继续作最终唯一性约束。
5. 不增加 DB 列或迁移。现有 ID、会话／需求／任务外键关系不触碰。受限字符集排除路径分隔符，适配 ID 出现在项目级存储／URI 名称中的用法。

## 实现边界与文件

- UI：`src/modules/projects/ProjectHome.tsx`（控件、提示、可选参数调用）；设计资源 `docs/UI/workbench-v4/{screens-home.js,main.js}` 仅作原型。
- API：`src/api/index.ts`（追加可选参数，其他调用继续省略）。
- 宿主：`src-tauri/src/commands/projects.rs`（校验、判重、生成）及 `src-tauri/src/commands/ai_tools.rs`（显式传 None）。
- DB：复用既有 project 表主键，**无结构变更／迁移**。
- 验证计划：新增项目 ID slug 校验及选择单测；TypeScript／Vite 构建；正式 UI 与 Rust API 定向验证；同条件视觉截图及 UI-SCROLL-001 行为。当前结果以验证报告为准；不能用合成原型验证替代正式软件验收。

## 风险与回退

- 不合法／重复值报错必须保留用户草稿；不可由前端校验取代宿主校验。
- 格式限制会拒绝中文、空格、`.` 等字符；在 PRD 与表单同处说明。大小写在 SQLite 默认 collation 下区分。
- 回退：移除新建 UI 字段及可选 API 参数，宿主缺省继续调用原生成器；不需数据回滚，手填 ID 创建后的项目不可在无迁移评估时改号。
- 既有未提交改动范围广；集成前只审本工作包文件差异，不清理或覆盖其他 Feature 文件。
