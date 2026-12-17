# UI-CR162-v1：设置 → SDK 与 CLI 六执行器统一管理设计

- **设计版本**：`UI-CR162-v1`（2026-12-17；替代 [UI-CR139-v3](UI-CR139-新增执行器与会话设计.md) 中 MiMo / Kimi / DSH 的双轨设置表单，完全向 [UI-CR085-v1](UI-CR085-设置中心精简与交互补正.md) / [UI-CR140-015-v1](UI-CR140-FEAT015-SDK顶部操作.md) 的 Claude / Codex / Grok 卡片对齐）
- **状态**：**已获用户 2026-12-17 授权编码并已实施，验证中**；用户补充：权限参考 ccgui 的逐 CLI 权限选项（每 CLI 不同，ccgui 已验证）、DSH 不区分稳定/预览，其他按推荐。
- **归属**：EPIC-007 → [FEAT-015](../../Plan/Feature/FEAT-015-CLISDK装卸与会话可用性.md) → [STORY-174 CR-162 增量](../../Plan/Story/STORY-174-新增执行器目录与实例就绪.md#cr-162-三新执行器统一全局-npm-与界面对齐增量2026-12-17) · [CR-162 需求](../../PRD/CR-162-SDK与CLI新执行器统一全局安装与界面对齐.md) · [LLD-CR162 方案](../../LLD/LLD-CR162-SDK与CLI新执行器统一全局安装与路径规范化.md)
- **唯一可操作入口**：
  - CLI 管理（MiMo 展开）：[仿真原型UI.html?design=sdk-cli-cr162&panel=cli&executor=mimo](../仿真原型UI.html?design=sdk-cli-cr162&panel=cli&executor=mimo)
  - SDK 管理（MiMo 升级态）：[仿真原型UI.html?design=sdk-cli-cr162&panel=sdk&executor=mimo](../仿真原型UI.html?design=sdk-cli-cr162&panel=sdk&executor=mimo)
  - SDK 管理（DSH 统一版本列表）：[仿真原型UI.html?design=sdk-cli-cr162&panel=sdk&executor=dsh](../仿真原型UI.html?design=sdk-cli-cr162&panel=sdk&executor=dsh)
  - SDK 管理（Kimi 全局 Node 版本不足）：[仿真原型UI.html?design=sdk-cli-cr162&panel=sdk&executor=kimi&fixture=node-low](../仿真原型UI.html?design=sdk-cli-cr162&panel=sdk&executor=kimi&fixture=node-low)
  - 深色主题：[仿真原型UI.html?design=sdk-cli-cr162&panel=sdk&executor=mimo&theme=dark](../仿真原型UI.html?design=sdk-cli-cr162&panel=sdk&executor=mimo&theme=dark)

---

## 1. 设计改动对照（解决割裂与路径异常）

| 界面区域 | 原实现问题（UI-CR139-v3） | 新设计基准（UI-CR162-v1） |
| --- | --- | --- |
| **CLI 管理卡片正文（MiMo / Kimi / DSH）** | 多出「工具来源（静态说明）」「可执行文件路径（输入框＋保存并检测）」「启动配置（工作台受管配置＋重新检测）」「检测详情（折叠表格）」；DSH 权限栏与其他 5 款不同构 | **与 Claude / Codex / Grok 100% 统一**：仅保留「任务模型路由（兜底模型＋0～5 槽＋思考等级）」「权限模式下拉（含说明）」「保存 / 放弃修改 / 刷新」按钮行；彻底移除上述 4 块冗余区域 |
| **SDK 管理卡片头** | MiMo / Kimi / DSH 不显示 `当前 → 最新` 与 `有新版本` 标签；已装却常显 `未验证` 告警 | **6 款统一**：有新版本时显示琥珀色 `有新版本` 与 `v当前 → v最新`；最新已安装不显示冗余状态 tag；仅未安装／检测失败／处理中显示对应状态 |
| **SDK 管理卡片正文** | 强行落盘应用私有目录 `sdk-managed`，外部全局安装时锁死安装按钮；刷新按钮仅拉版本不同步本机检测 | **6 款统一全局 npm**：目标版本下拉（最新 10 项＋当前补入）＋ 单一「刷新」（同步本机检测与版本列表）＋ 合并安装/升级主按钮 ＋ 全局卸载按钮 ＋ 版本摘要 ＋ 干净全局安装路径；**DSH 不区分稳定/预发布（无版本通道），统一版本下拉，预发布项标「最新预发布」** |
| **安装路径展示** | 出现 `\\?\` / `//?/` 前缀与 `sdk-managed\npm\...\generations\...` 冗长私有路径 | 统一展示规范化全局 npm 绝对路径（如 `C:\Users\demo\AppData\Roaming\npm\mimo.cmd`），任何状态绝无 `\\?\` 或 `//?/` |
| **卸载确认弹窗** | 新三项写“卸载工作台管理的运行包”，旧三项写“从全局 npm 环境卸载” | 6 款统一文案：「将从全局 npm 环境卸载 `<package>`。你的登录、配置和历史会话会保留。确定继续？」 |

---

## 2. 场景覆盖与状态矩阵

| 场景编号 | 场景与状态 | 对应 AC | 设计验证状态 |
| --- | --- | --- | --- |
| SC-162-01 | CLI 管理（1440×900 浅/深）：6 款卡片并列，MiMo / Kimi / DSH 展开无冗余字段、含路由增删/放弃修改/权限下拉 | AC-STORY-174-CR162-01 | 已验证（01 / 06 截图已图审） |
| SC-162-02 | SDK 管理（1440×900 浅/深）：MiMo 有新版本（`v0.1.17 → v0.1.18`）、升级交互、角标 1→0、卸载确认弹窗 | AC-STORY-174-CR162-02 / 03 | 已验证（02 / 05 截图已图审） |
| SC-162-03 | SDK 管理（DSH 统一版本列表 & Kimi Node 不足）：DSH 无版本通道，全部版本合并下拉并显式标注最新预发布；Kimi 全局 Node 低于 `>=22.19.0` 禁用安装并提示 | AC-STORY-174-CR162-05 | 已验证（03 / 04 截图已图审） |
| SC-162-04 | 路径规范化与旧私有路径兼容：`\\?\`、`//?/`、`\\?\UNC\`、`//?/UNC/` 全剥离，旧 `sdk-managed` 路径读时清洗 | AC-STORY-174-CR162-04 / 06 | 已验证（脚本断言通过） |
| SC-162-05 | 窄屏 390×844 布局：无文档级横向溢出、卡片与路径可读 | AC-STORY-174-CR162-08 | 已验证（07 截图已图审） |
| SC-162-06 | `UI-SCROLL-001`（`UI-CR049-v1`）动态滚动：静止透明 → 悬停不唤醒 → 实际滚动显示 → 停止 700ms 后隐藏 | AC-STORY-174-CR162-08 | 已验证（08/09/10 三帧序列已图审） |
| SC-162-07 | CLI 管理权限模式按 ccgui 逐 CLI：Claude 5 档（默认/规划/代理/自动审批/全自动）、Codex 5 档（建议模式/规划模式/自动编辑/替我审批/全自动）、Grok/Kimi/DSH/MiMo 3 档（默认模式/代理模式/全自动） | AC-STORY-174-CR162-09 | 已按授权同步原型 |

> **样例与范围声明**：原型中的版本号、用户目录 `C:\Users\demo\...`、模型列表及操作日志均为本地合成演示夹具，不代表真实安装结果或软件已修改。正式实现后的软件同条件成对截图对照，须在获得明确编码授权后执行。

---

## 3. 滚动条按需显示义务（`UI-SCROLL-001`）

- 遵循规范：[UI-CR049-滚动条按需显示.md](UI-CR049-滚动条按需显示.md)（`UI-CR049-v1`，SHA-256 `A7CFE6449D07A76B0C83C9F3C6DB280A3F42EB4AFE00DEB4D3882AF7EA3FBD7C`）。
- 适用容器：设置弹窗滚动正文（`.set-scroll`）、长安装路径横滚槽（`.s85-path` / `.set-sdk-path`）、操作记录列表（`.s85-record-list`）与脱敏日志（`.s85-record-log`）。
- 验证结论：无头 Edge（禁用 `--hide-scrollbars`）采集三帧动态证据——`08-scroll-idle.png`（静止无滑块）、`09-scroll-active.png`（滚动时显示细滑块）、`10-scroll-hidden.png`（停止 700ms 后恢复透明，布局宽度零抖动）；且悬停不唤醒。

---

## 4. 资源指纹与验证产物

- 自动化验证脚本：[verify-cr162-design.mjs](../../../scripts/verify-cr162-design.mjs)（**27/27 通过，0 页面错误**）
- 原始验证结果：[cr162-design-results.json](../../Test/cr162-design-results.json)
- 截图证据目录：`docs/Test/screenshots/cr162-design/`（`01`～`10` 共 10 张，主代理已逐张用图像工具实际审阅）

| 资源文件 | SHA-256 |
| --- | --- |
| `docs/UI/workbench-v4/cr138-settings.js` | `F78DE30CDA3F25B7882B6E76E439F99540593F0265658F0F7930CFD8390380D3` |
| `docs/UI/仿真原型UI.html` | `1333D7DC28676EFEC05A0413A5277415E23879C81E382A41975D6419F2081D53` |
| `docs/UI/文档/UI-CR049-滚动条按需显示.md` | `A7CFE6449D07A76B0C83C9F3C6DB280A3F42EB4AFE00DEB4D3882AF7EA3FBD7C` |

- **已获 2026-12-17 授权编码并实施**：`src/modules/settings/SettingsSdk.tsx`、`src/modules/settings/cliCapabilities.ts`、`src-tauri/src/util.rs`、`src-tauri/src/commands/sdk.rs`、`src-tauri/src/commands/sdk/catalog.rs`、`src-tauri/src/commands/sdk/npm.rs`、`src-tauri/src/commands/executor_capabilities.rs`、`src-tauri/src/commands/dispatch/external_config.rs`；实际结果见 [REPORT-CR162](../../Test/REPORT-CR162-SDK与CLI新执行器统一全局安装与路径规范化验证.md)。
