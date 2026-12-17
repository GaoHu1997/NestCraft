# WP-CR161 / FEAT-014 接续检查点

- projectId：AI_Delelovelop；featureId：FEAT-014；Story：STORY-128 CR-161。用户2026-12-17原话「授权编码」；不含发布/便携版替换/推送。
- 当前状态：正式编码已落地；本地编译/契约/真实试算回执/组件验证通过；Story保持验证中，非已完成。UI基线UI-CR161-v1；UI-SCROLL-001 / UI-CR049-v1（700ms）必须保留。
- 主工作区分支main，大量其他任务未提交修改。本轮不恢复/回退用户工作，未提交代码。
- 正式范围：model_routing.rs、model_routing_gateway.rs、executor_capabilities.rs、orchestration/planner.rs、lib.rs、src/api/index.ts、SettingsModelRouting.tsx、routing-cr161.ts、cr118-routing.css；设置共享index.tsx的CR164等改动保护不改。
- 完成：v2/旧v1兼容、规则/评分/三档/权重/防抖/回退、安全网关、只读试算IPC、真实设置三分栏抽屉。试算和网关共享排序函数/克隆状态，不复制评分至前端；思考建议保持用户显式参数与私有续接。
- 本轮新增：`src-tauri/tests/cr161_simulate_evidence.rs` 直编正式模块，读取组件实测请求夹具，用正式 `simulate_with_candidates` 生成 4 条真实八维回执；组件验证脚本按提示词匹配该回执，`simSource=rust`。补齐 900×900 与 390 各自的浅色/深色列表与抽屉成对截图，并新增窄屏页签可达断言。
- 最后命令（均 exit 0）：`cargo test --test model_routing_contract` => 42通过0失败1忽略；`cargo test --test cr161_simulate_evidence` => 43通过0失败1忽略；`node scripts/verify-cr161-software.mjs` => 78/78、0页面异常、14组成对截图（1440/900/390 各自浅深，列表与抽屉）。此前 `npx tsc --noEmit`、`npx vite build` exit0；本轮未改前端源码，不重复运行。
- 后台 job pwsh-80f999854cfd481d 已完成；routing-ui/routing-review 已结束writer，勿重复派writer未检查版本。
- 证据：docs/Test/cr161-simulate-requests.json、cr161-simulate-rust-evidence.json、cr161-software-results.json；截图 docs/Test/screenshots/cr161-software/（01～13 与 04b，共 14 组）。指纹与时间见 REPORT 第7节。
- 仍待：CR161-V01（真实可拖导航约224px/头像与设计212px合成头像、390外缘16px）；CR161-V02余项（真实Tauri命令层+用户DB的端到端，固定合同已收口）；CR161-V03余项（原生WebView2全状态、外部供应商）；CR161-V04（390第三子页签需横向滚动，功能可达已验证，是否压缩间距/字号待用户决定）。不宣称全部视觉一致。
- 下步：若要继续，优先补真实Tauri上下文试算（命令层+用户库）、原生WebView2全状态；不要用原型自身验证或mock回执宣称原生软件通过；不得读取用户真实密钥或付费运行来补测试。
- 验证报告：docs/Test/REPORT-CR161-模型路由分层实现验证.md；导航、Story、汇总、UI设计已同步实际状态。Goal保持active；本地代码完成不代表整体目标/用户验收已完成。
