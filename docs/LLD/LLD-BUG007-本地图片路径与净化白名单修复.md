# LLD-BUG007：本地图片路径与 Markdown 净化白名单修复

- 关联需求／Story／AC：[BUG-007](../PRD/BUG-007-本地图片预览不显示.md)、[STORY-062](../Plan/Story/STORY-062-会话答复呈现与文件定位.md)、AC-BUG007-01～07（以 BUG-007 §4 为单源）。
- 本次解决的问题：正式安装版会话正文中的 Windows 绝对路径图片在 Markdown 净化时被删除 `src`，导致无法显示与预览。
- 状态：已实现，技术验证通过，待验收。

## 1. 当前实现、复用点与边界

| 项 | 事实 |
| --- | --- |
| 渲染链 | `MessageList.tsx::Md` → `renderMarkdown()`（`marked` + DOMPurify）→ 后处理图片 → `convertFileSrc()` |
| 根因 | `marked` 将 `D:\...\a.png` 编码成 `D:%5C...a.png`；DOMPurify 默认 URI 白名单把 `D:` 当未知协议并移除 `src` |
| 受影响范围 | 会话正文 Markdown 图片，尤其是本机生成图片、绝对路径、中文与空格路径 |
| 明确不改 | 图片上游生成、外部图片自动加载策略、知识库图片查看器、附件上传协议、后端 assetProtocol |
| 数据库 | 不适用：无持久化结构、字段或迁移 |

## 2. 选定方案

### 2.1 DOMPurify 白名单增量

在 `src/components/ui.tsx` 的 `renderMarkdown()` 调用中显式传入 `ALLOWED_URI_REGEXP`。新表达式在 DOMPurify 默认分支之后，仅增加：

```text
[a-zA-Z]:(?:%5[Cc]|[\\/])
```

即盘符后紧跟反斜杠、正斜杠或编码后的 `%5C`。这保留了默认白名单对 `http(s)`、`data:image/*`、相对路径等的既有行为，同时不放行 `javascript:`、`vbscript:`、`data:text/html` 或任意未知协议。

### 2.2 路径还原与资产 URL

新增 `src/modules/chat/imageSource.ts`：

1. `decodeImgSrc()`：仅在存在百分号编码时调用 `decodeURIComponent()`，非法编码原样返回。
2. `resolveImgPath()`：协议地址直通；还原后的 `C:\`、`C:/`、`/` 绝对路径直通；相对路径按 `rootUri` 拼接。
3. `imgFallbackPath()`：失败占位优先解码并使用原始 `src`，原始值为空时回退到解码后的地址，避免显示 `D:%5C...`。

`MessageList.tsx` 将解析后的本地路径交给 `convertFileSrc()`，不把编码后的 `D:%5C...` 直接当 URL。

### 2.3 正文图片回焦

正文 Markdown `<img>` 设置 `tabIndex=-1`。它允许 BUG-008 的预览卸载逻辑对原图执行程序化 `focus()`，同时不增加 Tab 顺序停靠点；图片仍保持原始 alt、尺寸约束和点击行为。

## 3. 核心流程与契约

- 输入：Markdown 字符串中的图片地址（绝对路径、相对路径或已有协议地址）。
- 净化：保留合法图片 URI；脚本协议被拒绝。
- 输出：`convertFileSrc()` 返回的 WebView 可加载 URL；图片元素带 `chat-img` 类、alt、失败监听与点击预览。
- 失败：出现可辨认的「图片加载失败：{路径}」占位，不把未净化地址用于执行。
- 兼容：`data:` 图片、HTTP(S) 图片、blob/asset 地址与相对路径行为不变。

## 4. UI / 滚动条 / 安全 / 数据库

- UI 基准：[UI-CR034](../UI/文档/UI-CR034-会话答复呈现与文件定位.md) §2.2 图片预览、§4.2 点击图片；本次无新增视觉样式，修复的是软件偏离既有设计。
- **UI-SCROLL-001**（[规范](../UI/文档/UI-CR049-滚动条按需显示.md)，v1）：本次未新增／修改任何 `overflow`、滚动条样式或滚动容器；消息图片不成为滚动区域，故不新增滚动显隐场景；既有消息滚动行为保持，按不适用登记并由既有回归覆盖。
- 安全：只放行盘符路径；保留 DOMPurify 默认协议白名单；脚本协议回归见验证报告。
- 权限：不改变文件访问授权、assetProtocol scope 或项目根边界。
- 数据库：不适用。

## 5. 实现文件与验证

| 文件 | 作用 |
| --- | --- |
| `src/components/ui.tsx` | `ALLOWED_URI_REGEXP` 与 `sanitize` 配置 |
| `src/modules/chat/imageSource.ts` | 编码还原、路径解析、失败回退 |
| `src/modules/chat/MessageList.tsx` | 图片后处理、资产 URL、失败占位、`tabIndex=-1` |

验证命令：

- `node scripts/cr076-image-source-check.mjs`：9/9
- `node scripts/verify-bug007.mjs --phase=after`：13/13（含脚本协议安全回归）
- `node scripts/verify-bug007-real-app.mjs`：真实 WebView2 5/5
- `npm run build`：exit 0

## 6. §7.2.1 工作包义务清单

| 编号 | 义务 | 源与版本 | 实现／验证 |
| --- | --- | --- | --- |
| OB-BUG007-01 | 盘符绝对路径在净化后保留 `src` | BUG-007 §4 AC-01 | 自定义 `ALLOWED_URI_REGEXP`；改前 1 项失败、改后 13/13 |
| OB-BUG007-02 | 编码路径还原、资产 URL 转换、相对路径不误判 | BUG-007 §4 AC-02 | `imageSource.ts`；9/9 单测与真实应用 5/5 |
| OB-BUG007-03 | 失败占位有可读路径 | BUG-007 §4 AC-03 | `imgFallbackPath()` 与 error 监听 |
| OB-BUG007-04 | 既有协议与 data:image 行为保持 | BUG-007 §4 AC-04 | `verify-bug007.mjs` 合法地址断言 |
| OB-BUG007-05 | 脚本协议仍拒绝 | BUG-007 §4 AC-05 | `javascript:`／`vbscript:`／`data:text/html` 回归 |
| OB-BUG007-06 | 真实目标会话显示图片、无占位 | BUG-007 §4 AC-06 | 真实 WebView2 `bug007-real-app.json` 5/5 |
| OB-BUG007-07 | 用户目视验收 | BUG-007 §4 AC-06/07 | **未完成，保持待验收** |
| OB-BUG007-08 | UI-SCROLL-001 适用性登记 | UI-CR049-v1 | 不适用：未新增／修改滚动容器 |
| OB-BUG007-09 | 设计与软件对照、版本登记 | AGENTS §6.3.1 | 复用 UI-CR034-v1；无新视觉；报告记录修复差异 |
| OB-BUG007-10 | DB 结论 | AGENTS §6.3 | 不适用，无数据变化 |

## 7. 回退与风险

- 回退：删除 `ALLOWED_URI_REGEXP` 配置、移除 `imageSource.ts` 调用并恢复原路径逻辑，即可回到改前行为；无迁移、无配置变更。
- 风险：若自定义正则未来扩大范围，可能改变 URI 安全边界；当前表达式仅增加盘符路径分支，安全回归必须随任何修改重跑。
- 未验证：用户目视图片内容与 UI 比例；系统级文件选择器与真实上游生图不在本缺陷范围。
