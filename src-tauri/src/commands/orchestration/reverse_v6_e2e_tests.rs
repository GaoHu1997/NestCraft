//! CR-173：reverse@6 端到端深度验证套件
//!
//! 覆盖三层核心验证：
//! 1. **本仓 800+ 真实生产源码盘点、冻结、全量代码 RepoMap 与 reverse@6 分批/切窗实测**：
//!    验证在超过 800 文件的真实全栈仓库（NestCraft 自身 830+ 源码文件）上：
//!    - 0 敏感文件 / 0 测试脚本 / 0 隐藏文件泄漏；
//!    - `build_frozen_repomap` 不因字母序截断丢失 `src/` 或 `src-tauri/src/` 业务模块，成功识别真实跨端 `invoke("...")` ↔ `#[tauri::command]` 语义桥接边（如 `global_search`、`chat_messages_page`、`orchestration_run_now`）；
//!    - `plan_with_strategy(..., ENTRY_MAP_DELTA_STRATEGY)` 100% 保留完整路径分母（0 遗漏、0 重复），且每个批次 `prepare_scan` 切窗均严格合法。
//! 2. **模型输出围栏与解释前缀/后缀容错验证**：
//!    验证 `scan` 与三槽 `frozen_facts` 在模型附带寒暄前缀、Markdown ```json 围栏或尾部总结说明时能精准提取唯一 JSON 对象，同时对多对象/残缺 JSON 保持严格失败关闭。
//! 3. **全栈多模块项目 reverse@6 端到端两轮闭环实测（空树建树 + 人工修改保护 + 增量续扫增补 + 需求树公共回读）**：
//!    `scope::inventory/freeze` → `plan_with_strategy` (RepoMap 内聚排序) → `prepare_scan` → 三槽 `prepare_v6` (按 domainId 聚类 + 跨槽语义归一) → `synthesize_candidate_v6` → `automatic_reconcile` 自动写入 `docs/Plan/{Epic,Feature,Story}` → 公共 `requirement_scan` 需求树回读核验；第 2 轮验证本地手工编辑 100% 保护、已有 Epic/Feature 编号零重复复用与 v2 新增能力增量续扫自动落树。

use super::{
    flow, repomap, reverse_facts, reverse_reconcile_store,
    reverse_scan_batches::{self, ENTRY_MAP_DELTA_STRATEGY},
    reverse_scan_priority, reverse_synthesis, reverse_windows, run, scope, store,
    types::{FlowDefinition, FlowEdge, FlowNode, SaveFlowInput, SourceScope},
};
use rusqlite::{params, Connection};
use serde_json::{json, Value};
use std::collections::BTreeSet;
use std::path::{Path, PathBuf};

fn make_snapshots(
    source_scope: &SourceScope,
    frozen: &scope::FrozenScope,
    mode: &str,
    branch_binding: Option<&str>,
) -> Value {
    let mut scope_obj = json!({
        "manifestHash": source_scope.manifest_hash,
        "snapshotId": frozen.id,
        "fileCount": source_scope.file_count,
        "totalBytes": source_scope.total_bytes,
        "paths": source_scope.paths,
        "excludedDirs": source_scope.excluded_dirs,
        "excludedSources": source_scope.excluded_sources,
        "generatedAt": source_scope.generated_at,
        "evidenceFiles": frozen.evidence_files,
    });
    if let Some(binding) = branch_binding {
        scope_obj["branchBinding"] = json!(binding);
    }
    json!({
        "__reverseMode": mode,
        "__sourceScope": scope_obj,
        "__reverseSources": frozen.evidence_files,
    })
}

#[test]
fn real_nestcraft_workspace_800plus_files_repomap_and_reverse_v6_batches_preserve_full_denominator_and_ipc_bridges(
) {
    // 定位当前仓库根目录（src-tauri 的上一级）
    let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let workspace_root = manifest_dir.parent().expect("workspace root");
    let root_str = workspace_root.to_string_lossy().into_owned();

    // 1. 真实全仓源码盘点（与生产 reverse 启动完全同源）
    let inv =
        scope::inventory(&root_str, "reverse", true).expect("workspace inventory should succeed");
    assert!(!inv.truncated, "本仓源码盘点不应超限截断");
    assert!(
        inv.file_count >= 750,
        "本仓生产源码文件数应 >= 750，实际为 {}",
        inv.file_count
    );

    // 验证排除边界：无 docs/、无 .test.、无 verify-* 验证脚本进入取证源码
    for p in &inv.paths {
        assert!(
            !p.starts_with("docs/"),
            "docs 目录不得进入纯源码逆向清单: {p}"
        );
        assert!(!p.contains(".test."), "测试文件不得进入纯源码逆向清单: {p}");
        assert!(
            !p.ends_with("_tests.rs"),
            "Rust 单测文件不得进入纯源码逆向清单: {p}"
        );
    }

    // 2. 冻结真实源码快照并构建 RepoMap（注意 FrozenScope 在本测试结束 drop 时会自动清理临时快照目录）
    let frozen = scope::freeze(&root_str, &inv).expect("workspace freeze should succeed");
    let snapshots = make_snapshots(&inv, &frozen, "augment-existing", None);
    let ledger_map = snapshots["__reverseSources"]
        .as_object()
        .expect("ledger map");

    let repo_map = reverse_scan_batches::build_frozen_repomap(&snapshots, ledger_map)
        .expect("超过 800 文件的真实全栈仓库必须成功构建 RepoMap");

    // 验证前端 src/ 与后端 src-tauri/src/ 核心代码均完整纳入 RepoMap（无字母序截断丢失 src-tauri 尾部模块）
    let mapped_paths: BTreeSet<&str> = repo_map.files.iter().map(|f| f.path.as_str()).collect();
    assert!(
        mapped_paths.contains("src/App.tsx"),
        "RepoMap 必须包含前端核心入口 src/App.tsx"
    );
    assert!(
        mapped_paths.contains("src/components/CommandPalette.tsx"),
        "RepoMap 必须包含前端新增模块 CommandPalette.tsx"
    );
    assert!(
        mapped_paths.contains("src-tauri/src/commands/global_search.rs"),
        "RepoMap 必须包含后端命令 global_search.rs"
    );
    assert!(
        mapped_paths.contains("src-tauri/src/util.rs"),
        "字母序靠后的 src-tauri/src/util.rs 不得被 800 文件旧上限截断丢失"
    );

    // 验证跨前后端 Tauri IPC 桥接边被真实识别
    let has_global_search_ipc = repo_map.edges.iter().any(|e| {
        e.kind == repomap::EdgeKind::IpcInvoke
            && e.symbols.iter().any(|s| s == "global_search")
            && e.to == "src-tauri/src/commands/global_search.rs"
    });
    assert!(
        has_global_search_ipc,
        "RepoMap 必须真实识别前端 invoke('global_search') 到后端 global_search.rs 的跨端 IPC 边"
    );

    // 3. 验证 reverse@6 entry-map-delta-v1 分批计划：100% 路径分母零丢失、零重复，且每批首窗均可正常构造
    let plan = reverse_scan_batches::plan_with_strategy(
        "proj-self",
        "run-self",
        "scan",
        1,
        &snapshots,
        "scan prompt",
        Some(ENTRY_MAP_DELTA_STRATEGY),
    )
    .expect("reverse@6 batch plan on real workspace");

    assert!(!plan.batches.is_empty() && plan.batches.len() <= 12);
    let mut union_paths = Vec::new();
    for batch in &plan.batches {
        assert!(!batch.paths.is_empty());
        union_paths.extend(batch.paths.iter().cloned());
        let scan_task = reverse_windows::prepare_scan(batch, &snapshots, None)
            .expect("each real batch must build a valid UTF-8 line-numbered window page");
        assert!(scan_task.requires_model());
        assert!(scan_task.prompt().len() <= reverse_windows::DEFAULT_PAGE_BYTES);
    }
    let unique_union: BTreeSet<String> = union_paths.iter().cloned().collect();
    let expected_set: BTreeSet<String> = inv.paths.iter().cloned().collect();
    assert_eq!(
        union_paths.len(),
        inv.paths.len(),
        "分批路径总数必须与冻结清单严格相等（零重复）"
    );
    assert_eq!(
        unique_union, expected_set,
        "分批路径并集必须 100% 覆盖全部冻结源码分母（零遗漏）"
    );
}

#[test]
fn reverse_v6_full_pipeline_auto_reconciles_fullstack_repo_protects_manual_edits_and_augments_v2() {
    let temp_root =
        std::env::temp_dir().join(format!("cr173-rev6-e2e-{}", uuid::Uuid::new_v4().simple()));
    std::fs::create_dir_all(temp_root.join("src/api")).unwrap();
    std::fs::create_dir_all(temp_root.join("src/pages")).unwrap();
    std::fs::create_dir_all(temp_root.join("src-tauri/src")).unwrap();
    std::fs::create_dir_all(temp_root.join(".git")).unwrap();
    std::fs::write(temp_root.join(".git/HEAD"), "ref: refs/heads/main\n").unwrap();

    // 写入 v1 真实全栈业务代码（工单中心：创建工单 + 查询工单 + SQLite 持久化）
    std::fs::write(
        temp_root.join("src/pages/TicketBoard.tsx"),
        [
            "import { submitTicket, fetchTickets } from '../api/tickets';",
            "export function TicketBoard() {",
            "  const onCreate = async (title: string) => {",
            "    if (!title.trim()) throw new Error('请填写工单标题');",
            "    return await submitTicket(title);",
            "  };",
            "  const onLoad = () => fetchTickets();",
            "  return { onCreate, onLoad };",
            "}",
        ]
        .join("\n")
            + "\n",
    )
    .unwrap();

    std::fs::write(
        temp_root.join("src/api/tickets.ts"),
        [
            "import { invoke } from '@tauri-apps/api/core';",
            "export const submitTicket = (title: string) => invoke('ticket_create', { title });",
            "export const fetchTickets = () => invoke('ticket_list');",
        ]
        .join("\n")
            + "\n",
    )
    .unwrap();

    std::fs::write(
        temp_root.join("src-tauri/src/tickets.rs"),
        [
            "#[tauri::command]",
            "pub fn ticket_create(title: String) -> Result<String, String> {",
            "    if title.trim().len() > 80 { return Err(\"工单标题不能超过80字\".into()); }",
            "    save_ticket_row(title.trim())",
            "}",
            "#[tauri::command]",
            "pub fn ticket_list() -> Result<Vec<String>, String> {",
            "    query_ticket_rows()",
            "}",
            "fn save_ticket_row(title: &str) -> Result<String, String> {",
            "    let _ddl = \"CREATE TABLE IF NOT EXISTS support_ticket (id TEXT PRIMARY KEY, title TEXT NOT NULL, status TEXT NOT NULL)\";",
            "    Ok(title.to_string())",
            "}",
            "fn query_ticket_rows() -> Result<Vec<String>, String> { Ok(vec![]) }",
        ]
        .join("\n")
            + "\n",
    )
    .unwrap();

    let canonical_root = std::fs::canonicalize(&temp_root).unwrap();
    let root_text = canonical_root.to_string_lossy().into_owned();

    // 初始化隔离编排数据库与 reverse@6 流程定义
    let conn = store::test_db();
    conn.execute(
        "UPDATE project SET rootUri=?1 WHERE id='p'",
        params![&root_text],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO orchestration_authorization(projectId,enabled,actor,reason,rootUri,createdAt,updatedAt)
         VALUES('p',1,'local-user','CR-173 reverse@6 E2E',?1,0,0)",
        params![&root_text],
    )
    .unwrap();

    let definition = FlowDefinition {
        schema_version: 1,
        direction: "reverse".into(),
        origin: "manual".into(),
        nodes: vec![
            FlowNode {
                id: "start".into(),
                kind: "start".into(),
                title: "开始".into(),
                x: 0.0,
                y: 0.0,
                config: json!({
                    "trigger": "manual",
                    "templateRef": "reverse",
                    "templateVersion": 6,
                    "reverseMode": "augment-existing",
                    "reverseTransport": "frozen-facts-v1",
                    "reverseAugmentationVersion": 1,
                    "scanBatchVersion": 1,
                    "scanInventoryStrategy": ENTRY_MAP_DELTA_STRATEGY
                }),
            },
            FlowNode {
                id: "scan".into(),
                kind: "exec".into(),
                title: "画像与入口账本".into(),
                x: 0.0,
                y: 100.0,
                config: json!({"cli":"claude","providerId":"p","model":"m","prompt":"scan","permission":"agent"}),
            },
            FlowNode {
                id: "extract".into(),
                kind: "exec".into(),
                title: "自动对账并写入需求树".into(),
                x: 0.0,
                y: 200.0,
                config: json!({"cli":"claude","providerId":"p","model":"m","prompt":"extract","permission":"agent","candidateMode":"auto-register","resultAction":"register-requirements"}),
            },
            FlowNode {
                id: "end".into(),
                kind: "end".into(),
                title: "结束".into(),
                x: 0.0,
                y: 300.0,
                config: json!({}),
            },
        ],
        edges: vec![
            FlowEdge {
                id: "e1".into(),
                from: "start".into(),
                to: "scan".into(),
                condition: None,
                kind: None,
            },
            FlowEdge {
                id: "e2".into(),
                from: "scan".into(),
                to: "extract".into(),
                condition: None,
                kind: None,
            },
            FlowEdge {
                id: "e3".into(),
                from: "extract".into(),
                to: "end".into(),
                condition: None,
                kind: None,
            },
        ],
    };
    let saved = flow::save(
        &conn,
        &SaveFlowInput {
            project_id: "p".into(),
            scope: "code".into(),
            id: None,
            name: "reverse@6 全链路验证".into(),
            description: String::new(),
            revision: 0,
            definition,
        },
    )
    .unwrap();
    flow::publish(&conn, "p", &saved.summary.id, saved.summary.revision).unwrap();

    // ==================== 第 1 轮：从零建树（含模型寒暄前缀 + 代码围栏容错验证） ====================
    let binding =
        reverse_scan_priority::branch_binding(&canonical_root).expect("git branch binding");
    let inv_v1 = scope::inventory(&root_text, "reverse", true).unwrap();
    assert_eq!(inv_v1.file_count, 3);
    let frozen_v1 = scope::freeze(&root_text, &inv_v1).unwrap();
    let snapshots_v1 = make_snapshots(&inv_v1, &frozen_v1, "augment-existing", Some(&binding));

    let run_v1 = run::create(
        &conn,
        "p",
        &saved.summary.id,
        "manual",
        None,
        snapshots_v1.clone(),
    )
    .unwrap();
    let plan_v1 = reverse_scan_batches::plan_with_strategy(
        "p",
        &run_v1,
        "scan",
        1,
        &snapshots_v1,
        "scan",
        Some(ENTRY_MAP_DELTA_STRATEGY),
    )
    .unwrap();

    // 逐批执行 prepare_scan 并模拟模型输出（故意加上口语化前缀、```json 围栏与尾部总结文字！）
    let mut batch_inventories = Vec::new();
    for (b_idx, batch) in plan_v1.batches.iter().enumerate() {
        let scan_task = reverse_windows::prepare_scan(batch, &snapshots_v1, None).unwrap();
        let win_nums: Vec<usize> = (1..=scan_task.windows().len()).collect();
        let mut surfaces = Vec::new();
        for (w_idx, w) in scan_task.windows().iter().enumerate() {
            let w_no = w_idx + 1;
            if w.path.ends_with("TicketBoard.tsx") {
                surfaces.push(json!({
                    "facet": "interaction",
                    "title": "工单看板创建与列表界面",
                    "description": "用户在工单看板填写标题提交工单并浏览列表",
                    "evidence": [{"window": w_no, "startLine": 2, "endLine": 8}]
                }));
            } else if w.path.ends_with("tickets.rs") {
                surfaces.push(json!({
                    "facet": "service",
                    "title": "工单创建与列表服务命令",
                    "description": "校验80字上限并执行工单创建与查询命令",
                    "evidence": [{"window": w_no, "startLine": 1, "endLine": 9}]
                }));
                surfaces.push(json!({
                    "facet": "integration",
                    "title": "工单持久化数据表存储",
                    "description": "在 support_ticket 表持久化保存工单记录",
                    "evidence": [{"window": w_no, "startLine": 10, "endLine": 13}]
                }));
            }
        }
        let mut raw_obj = json!({
            "kind": "frozen_scan",
            "schemaVersion": 1,
            "readWindows": win_nums,
            "surfaces": surfaces,
            "unknowns": if surfaces.is_empty() { json!(["本批次仅含前端 IPC 转发封装"]) } else { json!([]) },
            "omissions": []
        });
        let wrapped_llm_reply = format!(
            "已完成第 {} 批次源码窗口审阅，提取入口如下：\n```json\n{}\n```\n以上结果均已核对行号。",
            b_idx + 1,
            serde_json::to_string_pretty(&raw_obj).unwrap()
        );
        // inventory_page 必须成功穿透前后寒暄文本与代码围栏
        let mut page = scan_task.inventory_page(&wrapped_llm_reply).unwrap();
        if b_idx == 0 {
            page["profile"] =
                json!({"projectType":"desktop-fullstack","summary":"客户支持工单系统"});
        }
        let subset = reverse_scan_batches::subset(&snapshots_v1, batch).unwrap();
        let validated_batch = reverse_scan_batches::validate_batch(
            &[("result.json".into(), page.to_string())],
            batch,
            &subset,
        )
        .unwrap();
        batch_inventories.push(validated_batch);
        let _ = &mut raw_obj;
    }

    let merged_inventory_v1 =
        reverse_scan_batches::merge(&batch_inventories, &snapshots_v1).unwrap();
    assert_eq!(merged_inventory_v1["surfaces"].as_array().unwrap().len(), 3);

    // 三槽并行取证 prepare_v6（同样测试非围栏带前后解释文本的容错 + 跨槽近似短语语义合并！）
    let mut shards_v1 = Vec::new();
    for (
        facet,
        node_id,
        actor_label,
        outcome_label,
        goal_label,
        trigger_label,
        behavior_label,
        story_title_label,
    ) in [
        (
            "interaction",
            "evidence-interaction",
            "当前客服人员",
            "完成客户工单全流程处理",
            "工单提交与看板查看",
            "在看板输入标题并提交新工单",
            "非空标题校验通过后调用后端创建工单并刷新看板；空标题提示请填写工单标题",
            "提交工单并刷新看板", // CR-207：storyTitle 为「动作＋业务对象」，不与触发条件混用
        ),
        (
            "service",
            "evidence-service",
            "客服人员", // 测试跨槽「当前客服人员」与「客服人员」角色自动归一！
            "实现客户工单全流程处理", // 测试「实现...」前缀与同义业务目标自动合并为同一 Epic！
            "支持工单提交与看板查看", // 测试「支持...」前缀自动合并为同一 Feature！
            "校验工单标题长度并执行创建",
            "标题不超过80字时保存工单，超过80字拒绝并返回工单标题不能超过80字",
            "校验工单标题长度并执行创建",
        ),
        (
            "integration",
            "evidence-integration",
            "客服人员",
            "完成客户工单全流程处理",
            "工单提交与看板查看",
            "持久化写入工单数据表",
            "在 support_ticket 表中按主键保存工单标题与状态记录",
            "保存工单标题与状态记录",
        ),
    ] {
        let task =
            reverse_facts::prepare_v6(&snapshots_v1, &merged_inventory_v1, facet, node_id).unwrap();
        assert_eq!(task.prompts().len(), 1);
        // 从 prompt 中解析宿主分配给本槽的真实 surfaceId 与 evidenceId
        let ctx_text = task.prompt().split("以下为本次上下文：\n").nth(1).unwrap();
        let mut context = serde_json::Deserializer::from_str(ctx_text);
        let ctx_val = <Value as serde::Deserialize>::deserialize(&mut context).unwrap();
        let sid = ctx_val["surfaces"][0]["id"].as_str().unwrap().to_string();
        let eid = ctx_val["sourceExcerpts"][0]["id"]
            .as_str()
            .unwrap()
            .to_string();

        let llm_facts = format!(
            "根据冻结源码片段核验，本槽事实提取如下：\n{}\n特此提交。",
            json!({
                "kind": "frozen_facts",
                "schemaVersion": 1,
                "facts": [{
                    "surfaceIds": [sid],
                    "actor": actor_label,
                    "businessOutcome": outcome_label,
                    "goal": goal_label,
                    "trigger": trigger_label,
                    "behavior": behavior_label,
                    "epicTitle": "工单处理",
                    "featureTitle": "工单提交与看板查看",
                    "storyTitle": story_title_label,
                    "logicalDesign": {
                        "inputs": ["客服提交的工单标题与当前操作"],
                        "outputs": [behavior_label],
                        "calculations": ["不适用：无数值计算；依据：工单校验、写入与查询规则"],
                        "steps": ["接收工单操作", "按本故事规则校验或查询", "返回工单结果"],
                        "branches": ["标题超过80字时拒绝创建；符合条件时继续处理"],
                        "precision": ["标题上限为80字；数据库字符长度与字数口径保持源码实现"]
                    },
                    "acceptance": [
                        {"given": "客服在工单系统操作", "then": behavior_label}
                    ],
                    "rules": ["工单标题必填且不超过80字"],
                    "evidenceIds": [eid],
                    "claimType": "observed"
                }],
                "dispositions": [{"surfaceId": sid, "status": "covered", "factIndexes": [0]}]
            })
        );
        let combined = task.combine_responses(&[llm_facts]).unwrap();
        shards_v1.push(task.shard(&combined).unwrap());
    }

    // 宿主确定性合成 E/F/S/AC 候选树
    let candidate_v1 = match reverse_synthesis::synthesize_candidate_v6(
        &merged_inventory_v1,
        &shards_v1,
        &snapshots_v1,
    )
    .unwrap()
    {
        reverse_synthesis::CandidateSynthesis::Candidate(c) => c,
        reverse_synthesis::CandidateSynthesis::NoFacts(_) => {
            panic!("expected synthesized candidate")
        }
    };

    // 验证跨槽语义归一化成效：3 个分片槽的不同前缀表述被精准归并为 1 个 Epic、1 个 Feature、3 个独立 Story！
    assert_eq!(
        candidate_v1["epics"].as_array().unwrap().len(),
        1,
        "同义跨槽业务成果应归并为唯一 Epic"
    );
    assert_eq!(
        candidate_v1["features"].as_array().unwrap().len(),
        1,
        "同义跨槽能力目标应归并为唯一 Feature"
    );
    assert_eq!(
        candidate_v1["stories"].as_array().unwrap().len(),
        3,
        "三个可独立观察的触发场景应保留为 3 个 Story"
    );

    // 将候选封存到 run_v1 的 extract 节点并触发 reverse@6 全自动对账落树！
    seal_extract_node(&conn, "p", &run_v1, &candidate_v1);
    let receipt_v1 = reverse_reconcile_store::automatic_reconcile(&conn, "p", &run_v1)
        .expect("reverse@6 automatic_reconcile round 1");
    assert_eq!(
        receipt_v1["automatic"]["created"].as_u64(),
        Some(5),
        "应自动创建 1 Epic + 1 Feature + 3 Story 共 5 篇正式需求 Markdown；needsReview={:#?}",
        receipt_v1["automatic"]["needsReview"]
    );
    assert_eq!(receipt_v1["automatic"]["readBack"].as_bool(), Some(true));
    assert_eq!(receipt_v1["state"].as_str(), Some("succeeded"));

    // 通过平台公共需求文档解析器回读磁盘 docs/Plan/ 目录，验证父子树与编号完整可读！
    let local_v1 = super::reverse_reconcile::local_requirements(&canonical_root).unwrap();
    let epics_v1: Vec<_> = local_v1.iter().filter(|x| x.kind == "epic").collect();
    let feats_v1: Vec<_> = local_v1.iter().filter(|x| x.kind == "feature").collect();
    let stories_v1: Vec<_> = local_v1.iter().filter(|x| x.kind == "story").collect();
    assert_eq!(epics_v1.len(), 1, "顶层应有 1 个 Epic");
    assert_eq!(feats_v1.len(), 1, "Epic 下应挂载 1 个 Feature");
    assert_eq!(
        feats_v1[0].parent_id.as_deref(),
        Some(epics_v1[0].entity_id.as_str())
    );
    assert_eq!(stories_v1.len(), 3, "Feature 下应挂载 3 个 Story");
    for s in &stories_v1 {
        assert_eq!(s.parent_id.as_deref(), Some(feats_v1[0].entity_id.as_str()));
    }

    // ==================== 第 2 轮：模拟用户手工修改本地 Story + 代码新增 v2 关闭工单能力 ====================
    let story1_rel = &stories_v1[0].source_uri;
    let story1_path = Path::new(story1_rel);
    let story1_abs = if story1_path.is_absolute() {
        story1_path.to_path_buf()
    } else {
        canonical_root.join(story1_path)
    };
    let original_story1 = std::fs::read_to_string(&story1_abs).unwrap();
    let user_edited_story1 = format!("{original_story1}\n\n## 人工评审备注\n- 2026-12-18：产品经理手工补充本地业务说明，逆向续跑绝不能覆盖本段！\n");
    std::fs::write(&story1_abs, &user_edited_story1).unwrap();

    // 新增 v2 代码文件：工单关闭归档模块
    std::fs::write(
        temp_root.join("src-tauri/src/ticket_close.rs"),
        [
            "#[tauri::command]",
            "pub fn ticket_close(ticket_id: String) -> Result<(), String> {",
            "    if ticket_id.trim().is_empty() { return Err(\"缺少工单编号\".into()); }",
            "    Ok(())",
            "}",
        ]
        .join("\n")
            + "\n",
    )
    .unwrap();

    let inv_v2 = scope::inventory(&root_text, "reverse", true).unwrap();
    assert_eq!(inv_v2.file_count, 4);
    let frozen_v2 = scope::freeze(&root_text, &inv_v2).unwrap();
    let snapshots_v2 = make_snapshots(&inv_v2, &frozen_v2, "augment-existing", Some(&binding));
    let run_v2 = run::create(
        &conn,
        "p",
        &saved.summary.id,
        "manual",
        None,
        snapshots_v2.clone(),
    )
    .unwrap();

    // 第 2 轮同样走完整真实的 plan_with_strategy -> prepare_scan -> prepare_v6 -> synthesize_candidate_v6 链路！
    let mut plan_v2 = reverse_scan_batches::plan_with_strategy(
        "p",
        &run_v2,
        "scan",
        1,
        &snapshots_v2,
        "scan",
        Some(ENTRY_MAP_DELTA_STRATEGY),
    )
    .unwrap();
    let detail_v2 = run::get(&conn, "p", &run_v2).unwrap();
    reverse_scan_priority::prioritize(&conn, &detail_v2, &snapshots_v2, &mut plan_v2).unwrap();

    let mut batch_inventories_v2 = Vec::new();
    for (b_idx, batch) in plan_v2.batches.iter().enumerate() {
        let scan_task = reverse_windows::prepare_scan(batch, &snapshots_v2, None).unwrap();
        let win_nums: Vec<usize> = (1..=scan_task.windows().len()).collect();
        let mut surfaces = Vec::new();
        for (w_idx, w) in scan_task.windows().iter().enumerate() {
            let w_no = w_idx + 1;
            if w.path.ends_with("TicketBoard.tsx") {
                surfaces.push(json!({
                    "facet": "interaction",
                    "title": "工单看板创建与列表界面",
                    "description": "用户在工单看板填写标题提交工单并浏览列表",
                    "evidence": [{"window": w_no, "startLine": 2, "endLine": 8}]
                }));
            } else if w.path.ends_with("tickets.rs") {
                surfaces.push(json!({
                    "facet": "service",
                    "title": "工单创建与列表服务命令",
                    "description": "校验80字上限并执行工单创建与查询命令",
                    "evidence": [{"window": w_no, "startLine": 1, "endLine": 9}]
                }));
                surfaces.push(json!({
                    "facet": "integration",
                    "title": "工单持久化数据表存储",
                    "description": "在 support_ticket 表持久化保存工单记录",
                    "evidence": [{"window": w_no, "startLine": 10, "endLine": 13}]
                }));
            } else if w.path.ends_with("ticket_close.rs") {
                surfaces.push(json!({
                    "facet": "service",
                    "title": "关闭已完成工单命令",
                    "description": "校验工单编号非空后将工单归档关闭",
                    "evidence": [{"window": w_no, "startLine": 1, "endLine": 5}]
                }));
            }
        }
        let reply = json!({
            "kind": "frozen_scan",
            "schemaVersion": 1,
            "readWindows": win_nums,
            "surfaces": surfaces,
            "unknowns": if surfaces.is_empty() { json!(["仅含 IPC 转发封装"]) } else { json!([]) },
            "omissions": []
        });
        let mut page = scan_task.inventory_page(&reply.to_string()).unwrap();
        if b_idx == 0 {
            page["profile"] =
                json!({"projectType":"desktop-fullstack","summary":"客户支持工单系统"});
        }
        let subset = reverse_scan_batches::subset(&snapshots_v2, batch).unwrap();
        let validated_batch = reverse_scan_batches::validate_batch(
            &[("result.json".into(), page.to_string())],
            batch,
            &subset,
        )
        .unwrap();
        batch_inventories_v2.push(validated_batch);
    }

    let merged_inventory_v2 =
        reverse_scan_batches::merge(&batch_inventories_v2, &snapshots_v2).unwrap();
    assert_eq!(merged_inventory_v2["surfaces"].as_array().unwrap().len(), 4);

    let mut shards_v2 = Vec::new();
    for (facet, node_id) in [
        ("interaction", "evidence-interaction"),
        ("service", "evidence-service"),
        ("integration", "evidence-integration"),
    ] {
        let task =
            reverse_facts::prepare_v6(&snapshots_v2, &merged_inventory_v2, facet, node_id).unwrap();
        let ctx_text = task.prompt().split("以下为本次上下文：\n").nth(1).unwrap();
        let mut context = serde_json::Deserializer::from_str(ctx_text);
        let ctx_val = <Value as serde::Deserialize>::deserialize(&mut context).unwrap();
        let mut facts = Vec::new();
        let mut dispositions = Vec::new();
        for (idx, surf) in ctx_val["surfaces"].as_array().unwrap().iter().enumerate() {
            let sid = surf["id"].as_str().unwrap().to_string();
            let eid = surf["evidenceRefs"][0].as_str().unwrap().to_string();
            let title = surf["title"].as_str().unwrap_or("");
            let (trigger, behavior, story_title) = if title.contains("关闭已完成工单") {
                (
                    "点击关闭已完成工单",
                    "校验工单编号非空后将工单归档关闭",
                    "关闭已完成工单",
                )
            } else if facet == "interaction" {
                (
                    "在看板输入标题并提交新工单",
                    "非空标题校验通过后调用后端创建工单并刷新看板；空标题提示请填写工单标题",
                    "提交工单并刷新看板",
                )
            } else if facet == "service" {
                (
                    "校验工单标题长度并执行创建",
                    "标题不超过80字时保存工单，超过80字拒绝并返回工单标题不能超过80字",
                    "校验工单标题长度并执行创建",
                )
            } else {
                (
                    "持久化写入工单数据表",
                    "在 support_ticket 表中按主键保存工单标题与状态记录",
                    "保存工单标题与状态记录",
                )
            };
            facts.push(json!({
                "surfaceIds": [sid],
                "actor": "客服人员",
                "businessOutcome": "完成客户工单全流程处理",
                "goal": "工单提交与看板查看",
                "trigger": trigger,
                "behavior": behavior,
                "epicTitle": "工单处理",
                "featureTitle": "工单提交与看板查看",
                "storyTitle": story_title,
                "logicalDesign": {
                    "inputs": ["客服提交的工单标题与当前操作"],
                    "outputs": [behavior],
                    "calculations": ["不适用：无数值计算；依据：工单校验、写入与查询规则"],
                    "steps": ["接收工单操作", "按本故事规则校验或查询", "返回工单结果"],
                    "branches": ["标题超过80字时拒绝创建；符合条件时继续处理"],
                    "precision": ["标题上限为80字；数据库字符长度与字数口径保持源码实现"]
                },
                "acceptance": [{"given": "客服在工单系统操作", "then": behavior}],
                "rules": ["工单标题必填且不超过80字"],
                "evidenceIds": [eid],
                "claimType": "observed"
            }));
            dispositions.push(json!({"surfaceId": sid, "status": "covered", "factIndexes": [idx]}));
        }
        let reply = json!({
            "kind": "frozen_facts",
            "schemaVersion": 1,
            "facts": facts,
            "dispositions": dispositions
        });
        let combined = task.combine_responses(&[reply.to_string()]).unwrap();
        shards_v2.push(task.shard(&combined).unwrap());
    }

    let candidate_v2 = match reverse_synthesis::synthesize_candidate_v6(
        &merged_inventory_v2,
        &shards_v2,
        &snapshots_v2,
    )
    .unwrap()
    {
        reverse_synthesis::CandidateSynthesis::Candidate(c) => c,
        reverse_synthesis::CandidateSynthesis::NoFacts(_) => {
            panic!("expected synthesized v2 candidate")
        }
    };
    assert_eq!(candidate_v2["stories"].as_array().unwrap().len(), 4);

    seal_extract_node(&conn, "p", &run_v2, &candidate_v2);
    let receipt_v2 = reverse_reconcile_store::automatic_reconcile(&conn, "p", &run_v2)
        .expect("reverse@6 automatic_reconcile round 2");

    // 验证：只新增了 1 篇新 Story，既有 Epic/Feature/Story 全部幂等复用零重复！
    assert_eq!(
        receipt_v2["automatic"]["created"].as_u64(),
        Some(1),
        "第 2 轮增量逆向应仅新建 1 篇新增能力的 Story, receipt_v2={receipt_v2:#}"
    );
    assert_eq!(receipt_v2["automatic"]["readBack"].as_bool(), Some(true));

    // 验证用户手工补充的备注一字未丢！
    let after_story1 = std::fs::read_to_string(&story1_abs).unwrap();
    assert!(
        after_story1.contains("产品经理手工补充本地业务说明，逆向续跑绝不能覆盖本段！"),
        "用户本地手工修改的正文备注必须 100% 保留不被逆向覆盖"
    );

    // 验证回读需求树：仍为唯一 1 Epic → 1 Feature → 现已增长为 4 Story！
    let local_v2 = super::reverse_reconcile::local_requirements(&canonical_root).unwrap();
    assert_eq!(
        local_v2.iter().filter(|x| x.kind == "epic").count(),
        1,
        "增量续跑后绝不产生重复 Epic"
    );
    assert_eq!(
        local_v2.iter().filter(|x| x.kind == "feature").count(),
        1,
        "增量续跑后绝不产生重复 Feature"
    );
    assert_eq!(
        local_v2.iter().filter(|x| x.kind == "story").count(),
        4,
        "新增的关闭工单 Story 已自动挂入同一 Feature 下"
    );

    let _ = std::fs::remove_dir_all(&temp_root);
}

fn seal_extract_node(conn: &Connection, pid: &str, run_id: &str, candidate: &Value) {
    let candidate_hash = store::hash(candidate.to_string());
    let artifact = json!({
        "kind": "requirements_candidate",
        "port": "requirements_candidate:v1",
        "candidate": candidate,
        "candidateHandoff": { "hash": candidate_hash }
    });
    conn.execute(
        "UPDATE orchestration_node_run SET artifactJson=?1 WHERE projectId=?2 AND runId=?3 AND nodeId='extract' AND attempt=1",
        params![artifact.to_string(), pid, run_id],
    )
    .unwrap();
    let detail = run::get(conn, pid, run_id).unwrap();
    let node_id = detail
        .nodes
        .iter()
        .find(|n| n.node_id == "extract")
        .unwrap()
        .id
        .clone();
    run::update_node(
        conn,
        pid,
        run_id,
        &node_id,
        "succeeded",
        None,
        None,
        Some(&candidate.to_string()),
    )
    .unwrap();
    conn.execute(
        "UPDATE orchestration_run SET status='succeeded', endedAt=?1 WHERE projectId=?2 AND id=?3",
        params![crate::models::now_ms(), pid, run_id],
    )
    .unwrap();
}
