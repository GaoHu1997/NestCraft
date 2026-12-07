# LLD-FEAT-030：会话浏览器实施方案

- 版本 CR119-v1；2026-12-01，已获正式开发授权；[CR-119](../PRD/CR-119-会话浏览器与网页验证.md)／[STORY-131](../Plan/Story/STORY-131-会话浏览器搜索与验证闭环.md)。
- 本执行上下文唯一 Feature：FEAT-030，项目根 D:/github/AI_Delelovelop。历史协调／调研阶段到此结束，仅实现本能力及必要适配，不开发其他 Feature。
- 授权顺序：GitHub 固定版本源码调研 → 本方案 → 可操作设计实查与版本登记 → 原生验证／编码 → 集成验证。

## 1. 完善后的技术选择

采用现有 Tauri 2.12.7 的独立子 WebView，Windows 通过受限 WebView2 CDP 调用读取 Accessibility 树与执行真实输入，截图用浏览器截图能力。开启当前锁定版本的 unstable 多 WebView 特性，不引入额外 Chromium 或 Node 运行时。CDP 仅宿主内部，工具层没有任意 evaluate／CDP。

GitHub 补充源码调研已实读多 WebView 创建／resize 示例、MCP 无障碍快照／真实动作、图片内容响应、profile 隔离与 origin 白名单限制。原生子窗口需主线程创建，异步命令用回调回包，不等待时持 DB 锁。先验证 child 挂载，再扩展执行；不能把官方例子当本项目实测。

## 2. 控制协议与资源归属

GUI 持有 BrowserService，数据根＋会话绑定。前端通过 browser_command 调用；内置 browser_* 工具通过同一进程服务或认证本机桥调用。桥使用随机 loopback 端口与不可由模型提供的随机凭证，凭证按 session 绑定并仅注入受管 MCP 子进程；不向网页或工具结果返回。避免持久明文凭证文件和数据库轮询。

每个 tab 对应随机原生 label，绑定 project/session/generation；创建时核对真实 session 表，不接受模型自造 projectId。每 tab 互斥执行动作，关闭／接管使旧节点和在途后续动作失效；超时明确 unknown，不自动重放。原生网页不配置任何主窗口 capability，禁止其调用宿主命令，前端命令额外核验调用来源 main。

原生页面安全边界：只 http/https 与 about:blank；拒绝 file/data/javascript／凭证 URL／不受管新窗口；新窗转受控 tab 或拒绝；下载不自动保存。公网用于自主搜索与浏览，默认开放；本地／私网 origin 由用户在当前会话浏览器地址栏打开时显式接入，AI 缺少授权返回 navigation_blocked。内部 bridge、工作台 host 与资源协议永久禁止，不因手动地址授权放开。子资源请求由原生 WebResourceRequested 过滤，DNS重绑定防护另做兼容验证，不将此实现宣称网络沙箱。现有 web_fetch 规则不变。

## 3. 工具与观测

browser_tabs、browser_navigate、browser_snapshot、browser_act、browser_wait、browser_screenshot、browser_diagnostics。快照使用真实 Chromium Accessibility 节点 role/name/state 与 backendDOMNodeId，ref 只来自最近快照；以 documentVersion 和 generation 拒绝过期目标。首期主 frame，跨源 iframe 不自动降级猜测；自绘组件用截图观察，未具备坐标能力时明确返回不支持。

click 解析节点真实边界并用 Input.dispatchMouseEvent；fill 先聚焦节点再用原生按键／insertText，press 仅允许键表；scroll 用真实 wheel 事件；不以 element.click 或修改 storage 替代用户路径。动作后重新快照。等待有界、可取消。诊断只返回当前 tab 的有界失败摘要，不泄露 headers/body。

## 4. 多模态与存储

截图 PNG 存受管数据根 browser/<session-hash>/artifacts，工具回包只允许宿主生成的图片引用。MCP 生成标准 image 内容块。平台回填在现有工具消息中解析带版本的浏览器结果：Anthropic 的 tool_result 内 image；OpenAI 的 tool 文字结果后追加关联的 user image_url 内容。历史回放重新按受管引用读取，大小上限 8MiB，丢失明确提示。只对浏览器结果启用该适配，不改变其他工具的文本语义。

无新业务表：session 表核对归属，工具消息保留 JSON 元信息；tab／租约／origin 授权均仅内存。profile 为每会话独立数据目录，不导入个人登录状态。重启不恢复控制租约。浏览器缓存与截图纳入受管数据根，未授权不清理旧数据。

## 5. 界面与滚动

沿用现有三栏，右栏工具标签＋浏览器工具条，新增打开浏览器按钮；浏览器可扩大，窄屏覆盖工具区。固定设计 [UI-CR119-v2](../UI/文档/UI-CR119-会话浏览器.md)，先实查再登记 hash。用户收栏只 hide guest，切会话显示当前会话 tab，人工接管停止自动输入。模态／菜单／页面隐藏时主动 hide 原生 guest，清除遮挡后恢复，不丢页面。

UI-SCROLL-001 采用 [UI-CR049-v1](../UI/文档/UI-CR049-滚动条按需显示.md)，hash A7CFE6449D07A76B0C83C9F3C6DB280A3F42EB4AFE00DEB4D3882AF7EA3FBD7C；工具正文／证据列表／网页各 document 独立计时，实际滚动后700ms隐藏；不改 overflow 与正文宽度，保留输入选区。原生 viewer／自定义滚动控件未验则记录。

## 6. 文件责任与验证

新增 src-tauri/src/browser/（服务／原生适配／桥／结果）、src/modules/browser/（面板／类型／样式）。必要适配仅 commands/ai_tools.rs、commands/dispatch.rs、commands/platform_agent.rs、commands/capabilities.rs、lib.rs、Cargo.toml/lock、workbench/Workbench.tsx 与样式、panelRequest.ts。这些共用文件仅增本浏览器能力，保护已有未提交内容。

先设计视觉 → 原生最小宿主／真实 WebView2 → 搜索与保存刷新夹具 → 平台两协议及 CLI MCP → 跨会话／接管／失败回归 → 同条件截图与滚动动态证据。构建 npm run build、cargo check --lib，针对性 Rust 与隔离原生测试。只在独立数据启动，不操作或替换用户安装版。失败记录原结果和根因；未验不计通过。

## 7. 最终边界与收尾加固

- 新页配额检查与登记在同一个Registry锁内完成，每会话最多6页；注册前先取得主窗及profile路径，失败不留无宿主占位。原生创建显式focused(false)，后台新页不调用set_focus。
- 自动输入绑定本次动作的generation。宿主派发前和主线程真正调用CDP前分别核对会话取消、tab存活、generation与接管；用户接管后又恢复也不能使旧队列输入继续。多步fill不能跨导航／控制权变化继续提交。每tab动作互斥，布局仍可并发隐藏。
- 用户hide_panel记录当前运行turnId，自动new在同turn不再发browser:open；隐藏页继续存在，但隐藏截图明确capture_unavailable，不抢栏生成截图。MCP终止不会销毁标签。
- 面板切会话清理旧tab布局并拒收过期list／动作／截图回包，防止旧会话画面在新会话中重现。地址栏保留显式协议交后端拒绝，不将file:误拼成https。
- 图片读取统一受管data/browser目录。MCP按ToolContext.data_dir读取，平台只把真实browser_screenshot调用所对应的引用转图片；8MiB上限。模型未声明vision时返回vision_unavailable，路由组按有效候选组能力判断。browser数据分类纳入既有数据迁移。
- 当前诊断仅网页状态与导航错误，未实现完整console/network采集。公网默认开放、本地精确origin许可属于访问策略；DNS重绑定、WebSocket和跨源文档未构成完整网络隔离，禁止宣称网络沙箱或全部网站适配。
- 同条件视觉仅比较本次新增工具区。工作台历史、消息、导航与其数据沿用既有有效设计，v2简化壳不作为替代。滚动规范继续采用原hash，真实网页主题由站点决定，宿主深色不强制重绘网页。

## 8. 浏览器视觉重做

采用UI-CR119-v3：浏览器页签和控制通过既有controlSlot portal合并进辅助栏头部；导航行使用项目Icon、圆角地址和更多菜单。移除重复标题／内页签和固定页脚，不改原生surface归属。菜单显示时layout隐藏guest，关闭恢复；更多菜单仅已有截图记录／新建动作，不引入开发者工具、选元素或站点权限新能力。

BrowserPane保留会话切换回包守卫、取消、截图回传与接管调用；browser.css独立实现设计样式，不运行时引用设计CSS以免双向漂移。Workbench仅在browserSelected时调整头栏与扩大图标；文件预览及CR-122侧栏开关不回退。UI-SCROLL-001沿用当前规范，tab永久隐藏横条不变。

<a id="sidebar-batch-design"></a>

## 9. 工作台浏览器快速操作（2026-12-04，FEAT-030／STORY-131）

授权「按方案授权编码并执行，注意这个是操作平台在工作台的侧栏中的浏览器，而不是电脑安装的浏览器」「进行开发吧」「继续开发」。唯一执行对象为现有 Tauri 子 WebView2，采用 UI-CR119-v3 已有页面与审批卡。工作区起点 `138495a`，本轮文件范围为浏览器 Rust owner、平台会话工具注册与权限、同域针对性测试及文档。浏览器面板、滚动条、布局与交互控件沿用原稿。无数据库 schema 变更，批次走现有平台操作日志。

- 新增受限 `browser_batch`。同一个 tab，1～6 步，动作按白名单验证，整批预检，错误时停止。填充可连续执行，引用当前快照的不同字段。点击、按键、导航等可能改变页面的动作最多一个，置于写入序列末尾。导航后由下一次工具调用观察。观察可放在批次最后。回执区分已派发、未执行及结果未知，禁止自动重放已开始动作。
- 锁定会话当前轮次、tab 与 generation。进入批次、每步及主线程派发前复检，失效停止，超时停止。对表单目标检查 DOM 身份及敏感字段，对点击补命中检查，发现新页面或旧引用须重新观察。审批沿用平台一次性卡片，批次由同一份参数受理，标签页范围和权限在执行时复查。批次首期由平台运行时提供，保留既有 MCP 单步协议。
- 有界 AX 输出仅带定位所需字段、精简文本及必要控件状态，模型可选择默认紧凑或子树/深度受限观察。批次中间仅回执，至多在结尾生成一次观察。页面可能动态更新，首期不跨文档或接管缓存活动 ref，也不将未经验证的视口近似称为真实视口裁剪。
- 等待以目标文字条件完成，避免重复跨进程序列化全文。时间预算覆盖单步、整批及尚未派发的主线程任务。普通截图与现行数据范围沿用原规则。
- 现场性能验证分别记录快照字节、CDP 次数、批次工具调用数、主线程/结果耗时和审批。自动化检查参数边界、陈旧引用、部分结果和权限。真实 WebView2、视觉与模型耗时仅按实际证据验收。回滚时停用新增批次工具，原单步工具继续可用。

### 9.1 当前实现与交付边界

`browser_batch` 由平台审批和操作日志路径专门派发；MCP 目录不发布，也不接受调用。只读放行限 `browser_snapshot/browser_wait/browser_diagnostics`，混合 list/new/close 的标签页工具仍按写操作处理，截图保留原权限。一个批次整体审批一次（含 full 模式），执行已确定的参数，不允许嵌套、跳转其他 tab 或执行模型代码。连续填写最多受6步预算限制，至多一个 click/press/scroll 结束写入序列；navigate 单独执行。最多一个 wait 和最后一个 snapshot，不做跨导航的引用续用。

输入绑定当前 turn、会话审批代次、tab generation；工具撤销使用独立内存代次，在认领前捕获并传入批次。关闭浏览器能力或AI工具总开关会使未完成批次失效，启动还复查总开关和批次开关。点击命中允许原控件的子元素，拒绝外部覆盖层；字段填写在聚焦和快捷键之后复核实际焦点。批次12秒、原生调用最多8秒并受批次剩余预算限制。尚在主线程队列且超时的调用不再派发；已派发调用不能承诺撤销，返回 unknown/partial 并由现有操作日志阻止未经对账重放。取消等待期间允许只读条件检查收敛（目前最多3.5秒），不继续输入。批次错误保留已派发步骤与跳过数，不声称业务提交成功。

快照节点序列化上限13KiB／300条，name最多120字符，保留checked等必要状态兼容字段；省略或截断明确返回。`depth` 通过CDP限制，`rootNode`只返回该节点的AX上下文，不宣称完整子树或视口。默认底层仍 `getFullAXTree`，未消除原生整树生成成本；优化为批次中间不取树及缩减模型回包，JSON解析移到调用线程。无跨文档快照缓存和增量ref承诺。

仅复用既有外观和审批入口，无UI资源/滚动行为改动，UI-SCROLL-001继续适用旧实现，旧视觉记录不能代表新一轮全软件视觉验收。验证摘要见 [STORY-131](../Plan/Story/STORY-131-会话浏览器搜索与验证闭环.md#sidebar-batch)，本地执行结果见[验证报告](../Test/REPORT-CR119-会话浏览器提速验证.md)。
