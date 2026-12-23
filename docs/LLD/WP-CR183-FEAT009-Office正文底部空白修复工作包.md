# WP-CR183：FEAT-009 Office 正文底部空白修复工作包

- 关联：EPIC-005 → FEAT-009 → STORY-014 CR-183；[需求与 AC](../PRD/CR-183-知识库Office正文底部空白收敛.md)。
- 设计基线：UI-CR048-KB-v15.2；[唯一原型](../UI/仿真原型UI.html?design=knowledge-inline-markdown)。设计验证 [REPORT-CR183](../Test/REPORT-CR183-知识库Office正文底部空白验证.md)。
- 用户授权：2026-12-22 用户明确「授权编码」，仅覆盖 CR-183／FEAT-009 的底部布局修复与对应验证；不授权发布／替换便携版。
- 当前结果：UI设计7/7检查组通过；软件CSS完成，最终集成隔离组件11/11通过。前一轮构建被并行数据库模块错误阻断，12:33最终复跑已通过；真实Office内核／桌面视觉仍待验证。

## 1. 工作包边界

- **允许修改**：`src/modules/knowledge/knowledge-workbench.css` 中 Office host、iframe和专属 `.kw-scroll` 高度传递；CR-183测试／文档资源。最终不在PDF惰性加载的 `document-preview.css` 保留改动，防止首次Office打开不生效。
- **当前实现判断**：现 `.kw-onlyoffice` 以 `height:calc(100vh - 200px)` 定高、较大的 `min-height` 和 iframe `min-height` 独立于 Reader 正文槽位分配高度；真实 DOM 中 `.kw-onlyoffice` 位于 `.kw-scroll` 之下，而该滚动槽当前只对 PDF / paged viewer 设为 flex 高度传递。计划让 Office 专属 `.kw-scroll`、内核外壳和 iframe 共同通过 flex 占满父正文区，允许它们在父槽位内缩放，不保留固定底部留白；不关闭 iframe 内文档滚动。
- **明确不改**：Office session／IPC／转换／保存逻辑、iframe URL 与 sandbox、Word/PPT/Excel 内核工具和页面内容尺寸、Reader 路由／目录／文件操作、PDF／Markdown、DB／依赖／配置／发布。当前 `Reader.tsx` 存在他人未提交 BUG-055 改动，禁止修改或格式化。
- **数据设计**：无持久化／接口变化；DB 不适用。

## 2. 必须义务清单

| 编号 | 来源／版本 | 实现映射 | 验证 |
| --- | --- | --- | --- |
| WP-CR183-AC-01 | CR-183 AC-CR183-01 | OnlyOffice 外壳＋iframe 的高度分配 | Word／PPT／Excel iframe 视口占满父槽位，底部差值为 0；Excel tab 边界相贴 |
| WP-CR183-AC-02 | CR-183 AC-CR183-02 | 只动宿主容器 CSS，不改变内核内容比例 | PPT 保持 16:9；Word 页可滚至末页；表格仍可横纵向滚动 |
| WP-CR183-AC-03 | CR-183 AC-CR183-03 | 原状态组件继承；容器统一占满 | 未安装／空文档／loading／error 下容器填满且按钮不被裁切 |
| WP-CR183-AC-04 | CR-183 AC-CR183-04 | 宽窄视口的 flex shrink/min-height | 1440×900、900×700、390×844 无正文容器底部空带／页面横向溢出；阅读内容首尾可达 |
| WP-CR183-ROLL-01 | [UI-CR049-v1／UI-SCROLL-001](../UI/文档/UI-CR049-滚动条按需显示.md)，本次读取文件 SHA256 `A7CFE6449D07A76B0C83C9F3C6DB280A3F42EB4AFE00DEB4D3882AF7EA3FBD7C` | Office iframe 及外层 Reader 滚动容器；不修改共享 scrollbar 代码 | 初始隐藏、实际滚动显示、连续滚动延长、停止 700ms 隐藏、悬停不唤醒、嵌套隔离；真实 ONLYOFFICE iframe 内部仍须单列可验证限制，不能由父层推断通过 |
| WP-CR183-SAFE-01 | STORY-014 现有 Office 原件／保存契约 | 只改 CSS | session 状态、保存回调、原件 hash、文件权限与切换状态保持；无需 DB／IPC 修改 |

## 3. 验证计划与完成门槛

1. 源码修改前后核对 `git diff`；只修改上列 FEAT-009 文件，不碰 `Reader.tsx` 已有改动。
2. 运行项目 TypeScript／Vite 构建与 `node scripts/verify-cr183-software.mjs`。验证脚本以隔离 fixture 检查真实 Reader DOM 层级（`.kw-doc-pane > .kw-scroll > OnlyOfficeDocument`）与真实 `OnlyOfficeDocument` 组件布局，不连接用户知识库或外部文档服务。
3. 在相同视口／主题／文件样例下保存设计和软件截图；检查 Office 容器下边缘、tab 底边、内容比例、状态按钮和窄屏溢出。正式软件不可运行时记录未验证，不以原型结果冒充软件通过。
4. 动态滚动依 UI-SCROLL-001 实际验证；若安全隔离 fixture 无法控制第三方 iframe 原生滚动，记录该层限制为未验证，需真实内核证据，不用静态图放行。
5. 不发布、不改安装目录、不自动替换便携版；可回退仅限本工作包新建 diff。

## 4. 实际实现与验证增量（2026-12-22）

- 根因确认：真实 Reader 是 `.kw-doc-pane > .kw-scroll > OnlyOfficeDocument`；`.kw-scroll` 默认 block，不能将约束高度作为 flex 列传给直接子项。host 原有 `height:calc(100vh - 200px)`＋`min-height:640px`，iframe `min-height:500px`；窄屏另设 `height:calc(100vh - 190px)`、最小高 420／360px。固定 viewport 高与最小高度叠加中间非 flex 滚动槽的高度传递缺口，造成内容槽高度错配与底部差值。
- 实现仅在静态加载的 `knowledge-workbench.css`：Office专属滚动槽flex传递高度，host／iframe取消定高与大min-height；不改overflow:auto，不动Reader／IPC／内容尺寸。
- 最终软件专项11/11通过，0页面错误；真实DOM层级、首开不依赖preview CSS、旧规则156px底差反证、修复后0底差及三视口均已验证。最终构建exit1，因并行App.tsx数据库模块缺失／props错误，未越界修改。证据见正式验证报告。
- `UI-SCROLL-001`：宿主区域布局没有以隐藏溢出替代滚动，但实际 OnlyOffice 跨源 iframe 内部 700ms 显隐、连续滚动与嵌套隔离无法由隔离 harness 驱动，**未验证**；不以设计合成 DOM 序列代替真实内核验证。
- 截图只核对隔离组件的宿主边界，不包含真实 WebView2 与 Office 页面内容；无法据此宣称完整视觉一致。无发布／便携版替换。
