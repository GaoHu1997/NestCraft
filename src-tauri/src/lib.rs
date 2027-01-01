//! Agent 工作台 Tauri 后端入口。
//!
//! 模块划分见 docs/LLD/LLD-FEAT-002-Tauri正式实现方案.md：
//! - db: SQLite 连接与迁移（ADR-001：正文 Markdown，SQLite 存索引/授权/配置/会话）
//! - commands: 各模块的 tauri command
//! - ssh: russh 会话管理（服务器模块）

pub mod browser;
pub mod commands;
#[cfg(debug_assertions)]
#[doc(hidden)]
pub mod cr151_model_relay;
/* CR-163：同一验证桥只在 debug 构建编入；生产包不包含它。 */
#[cfg(debug_assertions)]
#[doc(hidden)]
pub mod cr151_native_validation;
pub mod db;
pub mod dbkit;
pub mod http_pool;
/* CR-163：临时 IPC 验证模块里硬编码了开发机路径（`D:\devlop\NestCraft_portable\data`），
且原本无条件编进 Release 二进制。改为只在 debug 构建可用，避免发布产物带后门与冗余代码。 */
#[cfg(debug_assertions)]
#[doc(hidden)]
#[path = "db_ipc_goal_temp.rs"]
pub mod ipc_goal_temp;
pub mod models;
pub mod ssh;
mod startup_splash;
pub mod storage_layout;
pub mod updater;
pub mod util;

use tauri::Manager;

pub fn run() {
    // Cover the native window immediately; HTML calls startup_present_main after its first paint.
    let _native_startup = startup_splash::start();
    // CR-184：数据库管理工作台（移植自参考项目 NavKit，模块见 dbkit/）运行期状态。
    let dbkit_store = dbkit::storage::Store::load();
    let dbkit_datasource_sync = dbkit::datasource_sync::Service::new(&dbkit_store);
    let dbkit_registry: std::sync::Arc<dbkit::db::DbRegistry> =
        std::sync::Arc::new(parking_lot::RwLock::new(std::collections::HashMap::new()));
    let dbkit_state = dbkit::commands::AppState {
        store: dbkit_store,
        registry: dbkit_registry,
        manual_transactions: Default::default(),
        activity: Default::default(),
        executions: Default::default(),
        mutations: Default::default(),
        query_results: Default::default(),
        connection_runtime: Default::default(),
    };
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .manage(dbkit_state)
        .manage(dbkit_datasource_sync)        .manage(commands::window::WindowCloseState::default())
        .manage(commands::database::DatabaseState::default())
        .on_window_event(|window, event| {
            if matches!(event, tauri::WindowEvent::Destroyed) {
                commands::fs::document::destroyed(window.label());
                commands::knowledge::performance::close_window(window.label());
                commands::knowledge::snapshot::close_window(window.label());
                commands::knowledge::preview::close_window(window.label());
                commands::knowledge::onlyoffice::close_window(window.label());
                commands::knowledge::native_office::close_window(window.label());
            }
            if window.label() == "main" {
                if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                    // 无条件拦截；缺状态、前端未 ready 或 emit 失败都不能自动关闭。
                    api.prevent_close();
                    if let Err(error) = commands::window::request_close(window.app_handle()) {
                        eprintln!("main window close request blocked: {error}");
                    }
                }
            }
        })
        .setup(|app| {
            let startup_started = std::time::Instant::now();
            // CR-184：数据库工作台持久调度服务（移植自参考项目）。
            {
                let scheduler = dbkit::scheduler_desktop::SchedulerHost::new(app.handle().clone(), app.state::<dbkit::commands::AppState>().store.data_root().to_owned());
                app.manage(scheduler);
                let scheduler_app = app.handle().clone();
                tauri::async_runtime::spawn(async move {
                    if scheduler_app.state::<dbkit::scheduler_desktop::SchedulerHost>().start().is_err() {
                        eprintln!("[dbkit] 持久调度服务未启动；已保留任务和运行记录");
                    }
                });
            }            // V10-ISO-01：在任何旧根／系统应用目录解析和迁移前固定既有 smoke 模式。
            let startup_mode = storage_layout::StartupMode::from_env();
            commands::servers::deployment::release::initialize_host(startup_mode);
            let smoke = startup_mode.is_smoke();
            let dir = storage_layout::root().map_err(|error| std::io::Error::new(std::io::ErrorKind::Other, error))?;
            let data_root_ms = startup_started.elapsed().as_millis();
            // 迁移来源按优先级：上次切换前的数据根 > 系统应用数据目录；合并式迁移幂等不覆盖。
            // 启动同步段只迁核心数据（含数据库）；chat/<cli>-profiles 可达数 GB，放后台续传，
            // 避免跨盘复制阻塞窗口消息循环、被系统判为「未响应」（BUG-001）。
            let deferred = storage_layout::migrate_startup_sources(
                startup_mode,
                &dir,
                storage_layout::previous_root,
                || app.path().app_data_dir().ok(),
            );
            for name in storage_layout::CATEGORIES { let _ = std::fs::create_dir_all(dir.join(name)); }
            commands::fs::document::save::initialize_recovery(dir.join("editor"))
                .map_err(|error| std::io::Error::new(std::io::ErrorKind::Other, error))?;
            let storage_ready_ms = startup_started.elapsed().as_millis();
            // TAURI_SMOKE=1：冒烟测试模式，使用独立隔离库（默认每次全新）并触发前端套件。
            // SMOKE_KEEP_DB=1：保留上次冒烟库——用于 CR-037「重启后仍属原会话」续接验证。
            let db_path = startup_mode.prepare_database(&dir);
            db::init(&db_path)?;
            // CR-201：幂等初始化系统默认项目（<数据根>/default-project 目录 + project 记录）；
            // 失败只记日志，不阻断其它启动步骤，下次启动或工作区首次访问时重试。
            if let Ok(guard) = db::conn() {
                if let Some(conn) = guard.as_ref() {
                    if let Err(error) = commands::projects::ensure_default_project(conn, &dir) {
                        eprintln!("[CR-201] 默认项目初始化失败：{error}");
                    }
                }
            }
            commands::chat::start_title_backfill(app.handle().clone());
            let database_ready_ms = startup_started.elapsed().as_millis();
            commands::servers::initialize_change_events(app.handle());
            commands::execution::worker::initialize_host(app.handle().clone())
                .map_err(|error| std::io::Error::new(std::io::ErrorKind::Other, error))?;
            commands::sync::reverse_host::initialize_host()
                .map_err(|error| std::io::Error::new(std::io::ErrorKind::Other, error))?;
            commands::execution_artifact_publications::host::initialize_host()
                .map_err(|error| std::io::Error::new(std::io::ErrorKind::Other, error))?;
            commands::execution_evidence_host::initialize_host()
                .map_err(|error| std::io::Error::new(std::io::ErrorKind::Other, error))?;
            commands::execution_verification::initialize_host()
                .map_err(|error| std::io::Error::new(std::io::ErrorKind::Other, error))?;
            browser::initialize(app.handle().clone());
            // CR-150: modern DOCX/XLSX/PPTX no longer start the external document service on boot.
            // Legacy binary formats start their controlled local path only when explicitly opened.
            let host_ready_ms = startup_started.elapsed().as_millis();
            // CR-092：首启幂等创建内置「个人记忆库」（sourceKind='personal-memory'）与 memory/{画像,记忆,日志}。
            if !smoke {
                if let Ok(guard) = db::conn() {
                    if let Some(conn) = guard.as_ref() {
                        if let Err(error) = commands::memory::ensure_memory_library(conn, &dir) {
                            eprintln!("[CR-092] 个人记忆库初始化失败：{error}");
                        }
                    }
                }
            }
            // CR-046：清理上次更新留下的旧版程序与未完成下载；保留已就绪的暂存包。
            // cleanup 也会解析系统 app_data_dir 并清理旧更新目录，smoke 必须跳过。
            // CR-165：移入后台线程执行，避免启动同步段在 Win32 主线程遍历安装目录做文件删除。
            if !smoke {
                let cleanup_handle = app.handle().clone();
                std::thread::spawn(move || updater::cleanup(&cleanup_handle));
            }
            commands::sdk::seed_sdk_rows_pub()?;
            // CR-057：首次启动自动安装内置示例（编码 / 办公项目 + 知识库）。
            // 幂等且不覆盖：已安装则跳过；失败只记日志不阻塞启动，下次启动重试。
            // 冒烟模式跳过，保持冒烟库的确定性（冒烟夹具自建）。
            // CR-089：模型缺失则首次启动联网下载（不打进安装包），完成后再建索引。
            // CR-097：模型统一落在数据根 `<data>/semantic-model`，旧应用数据目录启动时幂等补齐。
            if !smoke {
                let model_dir_opt = crate::storage_layout::category("semantic-model").ok();
                if let Some(ref model_dir) = model_dir_opt {
                    commands::knowledge::semantic::set_model_root(model_dir.clone());
                }
                let semantic_handle = app.handle().clone();
                let memory_root = dir.clone();
                std::thread::spawn(move || {
                    use tauri::Emitter;
                    // CR-165：将最高 41MB 旧目录语义模型复制移入后台线程，并让出首屏渲染静默窗口。
                    if let Some(ref model_dir) = model_dir_opt {
                        for note in commands::knowledge::semantic::migrate_legacy_root(model_dir) {
                            eprintln!("[CR-097] 语义模型迁移：{note}");
                        }
                    }
                    std::thread::sleep(std::time::Duration::from_millis(1200));
                    // Metadata first, no ONNX inside the shared business DB lock.
                    if let Ok(guard) = db::conn() { if let Some(conn) = guard.as_ref() {
                        if let Err(error) = commands::memory::sync_personal_metadata_at(conn, &memory_root) {
                            eprintln!("[MEM-FIX-001] 个人记忆回填未完成：{error}");
                        }
                    }}
                    if commands::knowledge::semantic::installed_root().join(".disabled").is_file() { return; }
                    if !commands::knowledge::semantic::model_available() {
                        eprintln!("[CR-089] 本地语义模型未安装，开始首次下载（约 41MB）");
                        let mut progress = |phase: &str, done: u64, total: u64| {
                            let _ = semantic_handle.emit(
                                "kb-semantic-progress",
                                serde_json::json!({ "phase": phase, "done": done, "total": total }),
                            );
                        };
                        let cancel = std::sync::atomic::AtomicBool::new(false);
                        match commands::knowledge::semantic::install::install_runtime(&mut progress, &cancel) {
                            Ok(dir) => { eprintln!("[CR-089] 模型下载完成：{}", dir.display()); let _=semantic_handle.emit("kb-semantic-progress",serde_json::json!({"phase":"done","done":1,"total":1})); },
                            Err(error) => {
                                eprintln!("[CR-089] 模型下载失败（检索仅用关键词）：{error}");
                                let _ = semantic_handle.emit("kb-semantic-error", serde_json::json!({ "error": error }));
                                return;
                            }
                        }
                    }
                    let libraries: Vec<String> = match crate::db::conn() {
                        Ok(guard) => match guard.as_ref() {
                            Some(conn) => conn.prepare("SELECT id FROM knowledge_library WHERE enabled=1")
                                .and_then(|mut stmt| stmt.query_map([], |row| row.get::<_, String>(0))
                                    .and_then(|rows| rows.collect::<Result<Vec<_>, _>>()))
                                .unwrap_or_default(),
                            None => Vec::new(),
                        },
                        Err(_) => Vec::new(),
                    };
                    for library in libraries {
                        commands::knowledge::semantic::schedule_library(&library);
                    }
                });
            }
            if !smoke {
                match commands::examples_seed::ensure_seeded(app.handle()) {
                    Ok(report) => {
                        for warning in &report.warnings {
                            eprintln!("examples seed warning: {warning}");
                        }
                    }
                    Err(error) => eprintln!("examples seed failed: {error}"),
                }
                // CR-083：首次启动预置 4 个演示样例项目（对齐项目管理设计稿）。幂等、不复活、不阻塞。
                if let Err(error) = commands::demo_seed::ensure_seeded(app.handle()) {
                    eprintln!("demo seed failed: {error}");
                }
                // CR-126：示例与演示数据落库后启动无人值守同步；启动补跑、写操作
                // 与外部文件轮询共用同一原子快照发布链路。
                commands::knowledge::auto::start(app.handle().clone());
            }
            if smoke {
                use tauri::Manager;
                // 把 mock CLI 钉进 SDK 登记路径，保证会话链路确定性（mockbin/claude.cmd 等）
                if let Some(mock_dir) = std::env::var_os("SMOKE_MOCKBIN") {
                    let guard = db::conn()?;
                    if let Some(conn) = guard.as_ref() {
                        for id in ["claude", "codex", "grok"] {
                            let p = std::path::Path::new(&mock_dir).join(format!("{}.exe", id));
                            if p.is_file() {
                                let _ = conn.execute(
                                    "UPDATE cli_sdk SET path=?2, installState='installed', version='9.9.9-mock' WHERE id=?1",
                                    rusqlite::params![id, p.to_string_lossy()],
                                );
                            }
                        }
                    }
                }
                let _ = commands::smoke::seed_live_key_from_env();
                let _ = commands::smoke::smoke_instrument(app.get_webview_window("main").unwrap());
            }
            // 窗口与数据库就绪后再做后台续传，避免和启动同步段争 IO。
            commands::orchestration::scheduler::start(app.handle().clone());
            let setup_ready_ms = startup_started.elapsed().as_millis();
            storage_layout::log_startup(&dir, &format!(
                "setup finished; window ready; data_root_ms={data_root_ms} storage_ready_ms={storage_ready_ms} database_ready_ms={database_ready_ms} host_ready_ms={host_ready_ms} setup_ready_ms={setup_ready_ms}"
            ));
            std::thread::spawn(|| {
                let _ = commands::fs::document::save::gc_materials(Default::default());
            });
            if !smoke { storage_layout::spawn_deferred_migration(dir.clone(), deferred); }
            /* CR-163：CR-151 原生验证桥只在 debug 构建启动；`start()` 内部原本也判断
               `debug_assertions`，这里提前到编译期，Release 不再编入该模块。 */
            #[cfg(debug_assertions)]
            if let Err(error) = cr151_native_validation::start(app.handle()) {
                eprintln!("CR-151 native validation bridge disabled: {error}");
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            browser::browser_command,
            browser::browser_image,
            // 通用
            commands::general::ping,
            commands::general::startup_present_main,
            commands::database::database_driver_inventory,
            commands::database::database_source_list,
            commands::database::database_source_save,
            commands::database::database_source_delete,
            commands::database::database_source_test,
            commands::database::database_source_connect,
            commands::database::database_source_disconnect,
            commands::database::database_table_list,
            commands::database::database_table_columns,
            commands::database::database_table_primary_keys,
            commands::database::database_update_row,
            commands::database::database_delete_row,
            commands::database::database_apply_row_edits,
            commands::database::database_insert_rows,
            commands::database::database_table_page,
            commands::database::database_query,
            commands::database::database_transaction_begin,
            commands::database::database_transaction_commit,
            commands::database::database_transaction_rollback,
            commands::orchestration::orchestration_capabilities,
            commands::orchestration::orchestration_tool_approvals,
            commands::orchestration::orchestration_tool_approval_decide,
            commands::orchestration::platform_tools::broker::command_config::orchestration_node_command_capabilities,
            commands::orchestration::platform_tools::broker::command_config::orchestration_node_command_register,
            commands::orchestration::orchestration_reverse_default,
            commands::orchestration::orchestration_reverse_candidates,
            commands::orchestration::orchestration_reverse_candidates_page,
            commands::orchestration::orchestration_reverse_reconcile_compare,
            commands::orchestration::orchestration_reverse_reconcile_save,
            commands::orchestration::orchestration_reverse_reconcile_prepare,
            commands::orchestration::orchestration_reverse_reconcile_apply,
            commands::orchestration::orchestration_reverse_reconcile_reconcile,
            commands::orchestration::orchestration_reverse_acceptance,
            // CR-208 / FEAT-005：逆向特性评分台账（宿主写入校验 + 需求树只读查询）
            commands::orchestration::reverse_score::reverse_requirement_score_upsert,
            commands::orchestration::reverse_score::reverse_requirement_scores_list,
            // CR-216：数据库设计模型只读查询（一表一模型；模型存应用 SQLite）
            commands::design_model::design_model_list,
            commands::orchestration::orchestration_authorize,
            commands::orchestration::orchestration_flow_list,
            commands::orchestration::orchestration_flow_get,
            commands::orchestration::orchestration_flow_validate,
            commands::orchestration::orchestration_flow_save,
            commands::orchestration::orchestration_flow_save_and_activate,
            commands::orchestration::orchestration_flow_publish,
            commands::orchestration::orchestration_flow_schedule,
            // CR-213：任务模板管理、从模板创建任务与任务行操作
            commands::orchestration::orchestration_template_seed_defaults,
            commands::orchestration::orchestration_template_list,
            commands::orchestration::orchestration_template_get,
            commands::orchestration::orchestration_template_save,
            commands::orchestration::orchestration_template_delete,
            commands::orchestration::orchestration_template_confirm_preview,
            commands::orchestration::orchestration_flow_create_from_template,
            commands::orchestration::orchestration_flow_delete,
            commands::orchestration::orchestration_flow_duplicate,
            commands::orchestration::orchestration_source_scope,
            commands::orchestration::orchestration_plan_prepare,
            commands::orchestration::orchestration_ai_draft,
            commands::orchestration::orchestration_cron_preview,
            commands::orchestration::orchestration_start,
            commands::orchestration::orchestration_schedule_current,
            commands::orchestration::orchestration_run_now,
            commands::orchestration::orchestration_run_list,
            commands::orchestration::orchestration_run_get,
            commands::orchestration::orchestration_run_node_get,
            commands::orchestration::orchestration_collaboration_get,
            commands::orchestration::orchestration_plan_patch_decide,
            commands::orchestration::orchestration_assessment_report,
            commands::orchestration::orchestration_node_messages,
            commands::orchestration::orchestration_run_cancel,
            commands::orchestration::orchestration_run_retry,
            commands::orchestration::orchestration_run_continue,
            commands::orchestration::orchestration_review_decide,
            commands::orchestration::orchestration_end_decide,
            commands::orchestration::orchestration_files,
            commands::orchestration::orchestration_designer_import_file,
            commands::orchestration::orchestration_artifacts,
            // CR-057：内置示例安装（setup 已自动执行；此命令供前端查询 / 手动补装，幂等）
            commands::examples_seed::seed_example_workspace,
            // CR-044：所有 main 原生关闭来源统一使用一次性 token 门控
            commands::window::window_request_close,
            commands::window::window_confirm_close,
            commands::window::window_cancel_close,
            commands::window::window_pending_close,
            // 冒烟测试支撑（TAURI_SMOKE=1）
            commands::smoke::smoke_should_run,
            commands::smoke::smoke_reverse_coverage_flag,
            commands::smoke::smoke_reverse_coverage_config,
            commands::smoke::smoke_reverse_coverage_provider,
            commands::smoke::smoke_reverse_coverage_claim,
            commands::smoke::smoke_reverse_coverage_tree,
            commands::smoke::smoke_autorun_flag,
            commands::smoke::smoke_prepare_fixtures,
            commands::smoke::smoke_report_write,
            commands::smoke::smoke_report_write_execution,
            commands::smoke::smoke_exec_suite_flag,
            commands::smoke::smoke_pin_suite_flag,
            commands::smoke::smoke_report_write_pin,
            commands::smoke::smoke_grok_suite_flag,
            commands::smoke::smoke_dual_suite_flag,
            commands::smoke::smoke_token_suite_flag,
            commands::smoke::smoke_report_write_grok,
            commands::smoke::smoke_instrument,
            commands::smoke::smoke_spawn_probe,
            commands::smoke::smoke_mock_full,
            commands::smoke::smoke_channel_probe,
            commands::smoke::smoke_start_ssh,
            commands::smoke::smoke_use_real_claude,
            commands::smoke::smoke_use_real_cli,
            commands::smoke::smoke_mock_resume,
            commands::smoke::smoke_keep_db_flag,
            commands::smoke::smoke_gateway_record,
            commands::smoke::smoke_set_tierflow_key,
            commands::smoke::smoke_progress,
            commands::smoke_seed::smoke_seed_chat_demo,
            commands::general::app_data_dir,
            commands::general::get_setting,
            commands::general::set_setting,
            commands::general::storage_data_dir,
            commands::general::storage_open_logs,
            commands::general::storage_set_data_dir,
            commands::general::get_theme,
            commands::general::set_theme,
            commands::general::get_avatar_style,
            commands::general::set_avatar_style,
            commands::general::get_avatar_image,
            commands::general::set_avatar_image,
            commands::general::save_avatar,
            commands::general::clear_avatar_image,
            commands::general::avatar_image_data,
            // 项目与需求
            commands::projects::list_projects,
            commands::projects::create_project,
            commands::projects::update_project,
            commands::projects::delete_project,
            // CR-201：工作区系统默认项目（幂等 ensure；不在普通项目列表）
            commands::projects::workspace_default_project,
            commands::projects::read_requirements_ipc,
            commands::projects::read_requirement_sources_ipc,
            commands::requirement_orchestration::requirement_orchestration_preview,
            commands::requirement_orchestration::requirement_orchestration_generate,
            commands::projects::read_doc,
            commands::projects::write_doc,
            // 文件系统（编码区）
            commands::fs::fs_list_dir,
            commands::fs::fs_list_tree,
            commands::fs::fs_read_file,
            // CR-195：AI 工作台侧栏文件管理（只读目录列举 / 文件预览）
            commands::workbench_files::workbench_list_files,
            commands::workbench_files::workbench_read_file,
            commands::fs::fs_write_file,
            commands::fs::fs_delete_file,
            commands::fs::ops::fs_create_file,
            commands::fs::ops::fs_create_dir,
            commands::fs::ops::fs_rename,
            commands::fs::ops::fs_delete_path,
            commands::fs::ops::fs_path_exists,
            commands::fs::ops::fs_copy_path,
            commands::fs::ops::fs_reveal_path,
            commands::fs::fs_search,
            commands::fs::performance::fs_perf_dir_page,
            commands::fs::performance::fs_perf_search_start,
            commands::fs::performance::fs_perf_search_poll,
            commands::fs::performance::fs_perf_cancel,
            commands::fs::document::read::fs_perf_open_document,
            commands::fs::document::read::fs_perf_read_window,
            commands::fs::document::read::fs_perf_close_document,
            commands::fs::document::read::fs_perf_release_file,
            commands::fs::document::save::fs_perf_save_begin_v2,
            commands::fs::document::save::fs_perf_save_append_v2,
            commands::fs::document::save::fs_perf_save_seal_v2,
            commands::fs::document::save::fs_perf_save_commit_v2,
            commands::fs::document::save::fs_perf_save_status_v2,
            commands::fs::document::save::fs_perf_save_abort_v2,
            commands::fs::document::save::fs_perf_save_release_v2,
            commands::fs::app_data_ensure_dir,
            commands::fs::pick_project_directory,
            commands::fs::pick_local_files,
            // Git
            commands::gitcmd::git_status,
            commands::gitcmd::git_stage,
            commands::gitcmd::git_unstage,
            commands::gitcmd::git_discard,
            commands::gitcmd::git_commit,
            commands::gitcmd::git_diff_file,
            commands::gitcmd::git_branches,
            commands::gitcmd::git_switch_branch,
            commands::gitcmd::git_log,
            commands::gitcmd::git_commit_files,
            commands::gitcmd::git_fetch,
            commands::gitcmd::git_pull_ff_only,
            commands::gitcmd::git_push,
            commands::gitcmd::git_branch_state,
            // Git 侧栏配置（CR-067）：远程、国内加速、按主机令牌
            commands::gitconfig::git_remotes,
            commands::gitconfig::git_remote_save,
            commands::gitconfig::git_remote_remove,
            commands::gitconfig::git_accel_get,
            commands::gitconfig::git_accel_set,
            commands::gitconfig::git_credentials_list,
            commands::gitconfig::git_credentials_save,
            commands::gitconfig::git_credentials_delete,
            commands::gitconfig::git_credential_status,
            // 模型供应商
            commands::providers::provider_list,
            // CR-078：概览页日程 / 待办 / 用量 / 天气
            commands::schedule::schedule_event_list,
            commands::schedule::schedule_event_save,
            commands::schedule::schedule_event_delete,
            commands::schedule::schedule_todo_list,
            commands::schedule::schedule_todo_save,
            commands::schedule::schedule_todo_delete,
            commands::usage_stats::usage_stats,
            commands::weather::weather_current,
            commands::weather::weather_refresh,
            commands::weather::weather_set_enabled,
            commands::providers::provider_save,
            commands::providers::provider_key_reveal,
            commands::providers::provider_reorder,
            commands::providers::provider_models_reorder,
            commands::providers::provider_delete,
            commands::providers::provider_set_disabled,
            commands::providers::model_candidates,
            commands::model_routing::model_routing_list,
            commands::model_routing::model_routing_save_auto,
            commands::model_routing::model_routing_save,
            commands::model_routing::model_routing_delete,
            commands::model_routing::model_routing_auto_status,
            commands::model_routing_gateway::model_routing_speeds,
            commands::providers::fingerprint_check,
            commands::providers::provider_discover_models,
            commands::providers::provider_resolve_efforts,
            commands::providers::provider_probe_key_scopes,
            commands::image_gen::image_gen_get,
            commands::image_gen::image_gen_save,
            // CR-058：模型检测九针探针
            commands::model_probe::model_probe_run,
            commands::model_probe::model_probe_cancel_fingerprint,
            commands::model_probe::model_probe_history_list,
            // CR-193：模型检测＝三题整数挑战取样 + 指纹库候选概率排序
            commands::model_probe::detect::model_detect_challenges,
            commands::model_probe::detect::model_detect_run,
            commands::model_probe::detect::model_detect_cancel,
            commands::model_probe::detect::model_detect_retry,
            commands::model_probe::detect::model_detect_match,
            commands::model_probe::detect::model_detect_history_list,
            commands::model_probe::detect::model_detect_history_get,

            // SDK
            commands::sdk::sdk_list,
            // CR-059 D5/E4：缓存先行 + 逐项并发检测
            commands::sdk::sdk_snapshot,
            commands::sdk::sdk_detect_one,
            commands::sdk::sdk_run_job,
            commands::sdk::sdk_job,
            commands::sdk::sdk_cancel,
            commands::sdk::sdk_versions,
            commands::sdk::sdk_set_enabled,
            commands::sdk::sdk_cli_candidates,
            // CR-139：新增执行器能力投影（设置与会话共用只读快照）
            commands::executor_capabilities::executor_capability_snapshot,
            // CR-053：CLI 命令工具（Shell）探测/读取/保存
            commands::shell::cli_shell_candidates,
            commands::shell::cli_shell_get,
            commands::shell::cli_shell_save,
            // 能力
            commands::capabilities::skill_list,
            commands::capabilities::skill_save,
            commands::capabilities::skill_delete,
            commands::capabilities::skill_set_enabled,
            commands::capabilities::skill_read,
            // CR-059 F1/F2：Skill 文件夹识别/导入与跨 agent 扫描
            commands::capabilities::skill_folder_preview,
            commands::capabilities::skill_import_folder,
            commands::capabilities::skill_scan_sources,
            commands::capabilities::tool_list,
            commands::capabilities::tool_set_enabled,
            // CR-093/CR-104：AI 本地与联网搜索（会话级授权 + 联网后端配置）
            commands::search_tools::search_session_scope_get,
            commands::search_tools::search_session_dirs_add,
            commands::search_tools::search_session_dirs_remove,
            commands::search_tools::search_config_get,
            commands::search_tools::search_config_set,
            commands::search_tools::search_engine_test,
            commands::capabilities::mcp_list,
            commands::capabilities::mcp_save,
            commands::capabilities::mcp_delete,
            commands::capabilities::mcp_set_enabled,
            commands::capabilities::mcp_discover_tools,
            commands::capabilities::mcp_auth_start,
            commands::capabilities::mcp_auth_status,
            commands::capabilities::mcp_auth_logout,
            // CR-059 F4：MCP 跨 agent 扫描导入
            commands::capabilities::mcp_scan_sources,
            commands::capabilities::mcp_import_source,
            // 会话
            commands::chat::chat_sessions,
            commands::chat::chat_sessions_page,
            commands::chat::chat_session_create,
            commands::chat::chat_new_draft_get,
            commands::chat::chat_new_draft_save,
            commands::chat::chat_new_draft_clear,
            commands::chat::chat_session_promote_draft,
            commands::chat::chat_restore_cr200_backup,
            commands::chat::chat_session_get,
            commands::chat_worktree::chat_worktree_status,
            commands::chat_worktree::chat_worktree_set,
            commands::chat::chat_session_set_permission,
            commands::chat::chat_session_update,
            commands::chat::chat_session_generate_title,
            commands::chat::chat_session_delete,
            // CR-196：会话归档 / 恢复 / 归档列表
            commands::chat::chat_session_archive,
            commands::chat::chat_session_restore,
            commands::chat::chat_archived_projects,
            commands::chat::chat_archived_sessions,
            commands::chat::chat_session_pin,
            commands::chat::chat_session_fork,
            commands::chat::chat_messages,
            commands::chat::stats::chat_session_stats,
            commands::chat::chat_send,
            commands::chat::chat_abort,
            commands::chat::chat_status,
            commands::chat::chat_approve_tool,
            commands::chat::chat_platform_operations,
            commands::chat::chat_platform_operation_reconcile,
            // 待发恢复 / 配额 / 运行时退出横幅（只读）
            commands::chat::chat_action_status,
            // CR-037：侧栏原生续接——fresh 重建确认
            commands::chat_binding::chat_session_confirm_fresh,
            // 服务器
            commands::servers::deployment::gui::server_deployment_list,
            commands::servers::deployment::gui::server_deployment_plan,
            commands::servers::deployment::gui::server_deployment_prepare,
            commands::servers::deployment::gui::server_deployment_request_approval,
            commands::servers::deployment::gui::server_deployment_status,
            commands::servers::deployment::gui::server_deployment_reconcile,
            commands::servers::deployment::gui::server_deployment_cancel,
            commands::servers::deployment::gui::server_deployment_context,
            commands::servers::deployment::gui::server_deployment_scope_begin,
            commands::servers::deployment::gui::server_deployment_scope_candidates,
            commands::servers::deployment::gui::server_deployment_scope_bind,
            commands::servers::deployment::gui::server_deployment_selection,
            commands::servers::server_list,
            commands::servers::server_save,
            commands::servers::server_delete,
            commands::servers::server_connect,
            commands::servers::server_host_key_probe,
            commands::servers::server_host_key_trust,
            commands::servers::server_host_key_revoke,
            commands::servers::server_disconnect,
            // 测试连接：不保存表单也可验证主机可达并取回系统名
            commands::servers::server_test_connection,
            commands::servers::server_term_open,
            commands::servers::server_term_input,
            commands::servers::server_term_resize,
            commands::servers::server_term_close,
            commands::servers::server_tree,
            commands::servers::server_read_file,
            commands::servers::server_exec,
            commands::servers::server_exec_approved,
            commands::servers::server_exec_reject,
            // CR-059 二期：内置 AI 工具高风险命令的跨进程审批
            commands::servers::server_pending_approvals,
            commands::servers::server_decide_approval,
            commands::servers::server_metrics,
            commands::servers::server_ai_exec,
            // 知识库
            commands::knowledge::kb_list,
            commands::knowledge::kb_save,
            commands::knowledge::kb_create_library,
            commands::knowledge::kb_set_icon,
            commands::knowledge::kb_set_icon_color,
            commands::knowledge::kb_set_appearance,
            commands::knowledge::kb_update_meta,
            commands::knowledge::kb_delete,
            commands::knowledge::kb_scan,
            commands::knowledge::kb_tree,
            commands::knowledge::kb_read,
            // CR-045：本人知识文件管理；不加入 AI 写入网关
            commands::knowledge::kb_create_folder,
            commands::knowledge::kb_create_markdown,
            commands::knowledge::kb_save_markdown,
            commands::knowledge::kb_create_richtext,
            commands::knowledge::kb_create_diagram,
            commands::knowledge::kb_save_diagram,
            commands::knowledge::kb_save_richtext,
            commands::knowledge::kb_rename_doc,
            commands::knowledge::kb_delete_doc,
            commands::knowledge::kb_move_doc,
            commands::knowledge::kb_copy_doc,
            commands::knowledge::kb_import_docs,
            commands::knowledge::kb_recycle_doc,
            commands::knowledge::kb_recycle_list,
            commands::knowledge::kb_recycle_restore,
            commands::knowledge::kb_recycle_purge,
            commands::knowledge::kb_write_media,
            // CR-137：知识卡片（FEAT-045）
            commands::knowledge::cards::kb_cards_graph,
            commands::knowledge::cards::kb_card_create,
            commands::knowledge::cards::kb_card_update,
            commands::knowledge::cards::kb_card_set_status,
            commands::knowledge::cards::kb_card_link,
            commands::knowledge::cards::kb_card_hub_set,
            commands::knowledge::cards::kb_card_hub_members,
            commands::knowledge::cards::kb_card_review_queue,
            commands::knowledge::cards::kb_cards_extract,
            commands::knowledge::cards::kb_cards_auto_run,
            commands::knowledge::cards::kb_card_recheck,
            commands::knowledge::cards::kb_cards_extract_model,
            commands::knowledge::cards::kb_cards_search,
            commands::knowledge::cards::kb_cards_quality,
            commands::knowledge::cards::kb_cards_faces,
            commands::knowledge::cards::kb_card_promote_entities,
            commands::knowledge::cards::kb_card_delete,
            commands::knowledge::cards::kb_card_restore,
            commands::knowledge::cards::kb_card_recycle_list,
            commands::knowledge::kb_upload_files,
            commands::knowledge::kb_file_info,
            commands::knowledge::kb_read_file,
            commands::knowledge::kb_export_file,
            // CR-084 FEAT-009: owner-only PDF ranges and local Office previews.
            commands::knowledge::preview::kb_preview_open,
            commands::knowledge::preview::kb_preview_read,
            commands::knowledge::preview::kb_preview_close,
            commands::knowledge::preview::kb_preview_image,
            commands::knowledge::preview::kb_file_view_open,
            commands::knowledge::preview::kb_archive_list,
            commands::knowledge::preview::kb_archive_read,
            // CR-088 FEAT-009: derived wikilink index, backlinks and rename preview.
            commands::knowledge::links::kb_links_backlinks,
            commands::knowledge::links::kb_links_outgoing,
            commands::knowledge::links::kb_links_resolve,
            commands::knowledge::links::kb_links_rename_preview,
            commands::knowledge::links::kb_links_rebuild,
            // CR-089 FEAT-009: 图谱与内置知识工具（进程内只读）。
            commands::knowledge::graph::kb_graph,
            commands::knowledge::entities::kb_entities_config_get,
            commands::knowledge::entities::kb_entities_config_save,
            commands::knowledge::entities::kb_entities_graph,
            commands::knowledge::entities::kb_entities_query,
            commands::knowledge::tools::kb_tool_search,
            commands::knowledge::tools::kb_tool_read,
            commands::knowledge::tools::kb_tool_links,
            commands::knowledge::tools::kb_tool_graph,
            commands::knowledge::tools::kb_tool_list,
            // CR-092 FEAT-026：个人记忆命令（UI 记忆管理界面）
            commands::memory_tools::memory_list_items,
            commands::memory_tools::memory_get_item,
            commands::memory_tools::memory_create_item,
            commands::memory_tools::memory_update_item,
            commands::memory_tools::memory_move_item_scope,
            commands::memory_tools::memory_delete_item,
            commands::memory_tools::memory_clear_session,
            commands::memory_tools::memory_tier_overview,
            commands::memory_tools::memory_get_profile,
            commands::memory_tools::memory_update_profile,
            commands::memory_tools::memory_stats,
            commands::memory_tools::memory_ensure_library,
            commands::memory_tools::memory_resediment_session,
            // CR-089：语义模型状态与首次下载。
            commands::knowledge::semantic::install::kb_semantic_model_state,
            commands::knowledge::semantic::install::kb_semantic_install,
            commands::knowledge::plugins::kb_plugin_remove,
            commands::knowledge::plugins::kb_plugin_reveal,
            commands::knowledge::edit::kb_save_csv,
            commands::knowledge::onlyoffice::kb_onlyoffice_state,
            commands::knowledge::onlyoffice::kb_onlyoffice_prepare,
            commands::knowledge::onlyoffice::kb_onlyoffice_control,
            commands::knowledge::onlyoffice::kb_onlyoffice_open,
            commands::knowledge::onlyoffice::kb_onlyoffice_cancel_open,
            commands::knowledge::onlyoffice::kb_onlyoffice_session,
            commands::knowledge::onlyoffice::kb_onlyoffice_close,
            commands::knowledge::onlyoffice::kb_onlyoffice_save,
            commands::knowledge::native_office::kb_native_office_open,
            commands::knowledge::native_office::kb_native_office_read,
            commands::knowledge::native_office::kb_native_office_save_begin,
            commands::knowledge::native_office::kb_native_office_save_write,
            commands::knowledge::native_office::kb_native_office_save_abort,
            commands::knowledge::native_office::kb_native_office_save_commit,
            commands::knowledge::native_office::kb_native_office_close,
            commands::knowledge::native_office::kb_native_office_xlsx_meta,
            commands::knowledge::native_office::kb_native_office_xlsx_window,
            commands::knowledge::native_office::kb_native_office_xlsx_edit,
            commands::knowledge::native_office::kb_native_office_xlsx_discard_edits,
            commands::knowledge::native_office::kb_native_office_xlsx_save,
            // CR-055 FEAT-008: owner metadata tasks; not AI mutation tools.
            commands::knowledge::performance::kb_list_children,
            commands::knowledge::performance::live_directory::kb_live_directory_page,
            commands::knowledge::performance::live_directory::kb_live_directory_close,
            commands::knowledge::performance::kb_scan_start,
            commands::knowledge::performance::kb_task_status,
            commands::knowledge::performance::kb_task_cancel,
            commands::knowledge::performance::kb_search_indexed,
            commands::knowledge::performance::kb_search_cancel,
            commands::knowledge::performance::windows::kb_open_document,
            commands::knowledge::performance::windows::kb_read_window,
            commands::knowledge::performance::windows::kb_close_document,
            commands::knowledge::performance::windows::kb_search_document,
            commands::knowledge::performance::windows::kb_search_document_cancel,
            // CR-055 FEAT-008: immutable index generations remain human-searchable while rebuilding.
            commands::knowledge::snapshot::kb_index_start,
            commands::knowledge::snapshot::kb_index_rebuild_sqlite,
            commands::knowledge::snapshot::kb_index_status,
            commands::knowledge::snapshot::kb_index_cancel,
            commands::knowledge::auto::kb_auto_status,
            commands::knowledge::auto::kb_auto_check,
            // CR-055 FEAT-008: bounded GB-scale original transfer tasks (progress/cancel; index stays pending).
            commands::knowledge::transfers::kb_transfer_import,
            commands::knowledge::transfers::kb_transfer_export,
            commands::knowledge::transfers::kb_transfer_status,
            commands::knowledge::transfers::kb_transfer_cancel,
            commands::knowledge::kb_search,
            commands::knowledge::kb_grants,
            commands::knowledge::kb_grant_set,
            commands::knowledge::kb_grant_permissions_set,
            commands::knowledge::kb_operations_pending,
            commands::knowledge::kb_operation_reconcile,
            commands::knowledge::kb_gateway,
            // CR-117 FEAT-029: review-first knowledge compilation (owner window only).
            commands::knowledge::compile_host::kb_compile_config_get,
            commands::knowledge::compile_host::kb_compile_config_save,
            commands::knowledge::compile_host::kb_compile_source_manifest,
            commands::knowledge::compile_host::kb_compile_start,
            commands::knowledge::compile_host::kb_compile_task,
            commands::knowledge::compile_host::kb_compile_cancel,
            commands::knowledge::compile_host::kb_compile_retry,
            commands::knowledge::compile_host::kb_compile_recover,
            commands::knowledge::compile_host::kb_compile_candidates,
            commands::knowledge::compile_host::kb_compile_preview,
            commands::knowledge::compile_host::kb_compile_diff,
            commands::knowledge::compile_host::kb_compile_reviews,
            commands::knowledge::compile_host::kb_compile_review_action,
            commands::knowledge::compile_host::kb_compile_structure_lint,
            commands::knowledge::compile_host::kb_compile_semantic_lint,
            commands::knowledge::compile_host::kb_compile_research,
            commands::knowledge::compile_host::kb_compile_submit_generated,
            commands::knowledge::compile_host::kb_compile_publish,
            commands::knowledge::compile_host::kb_compile_publication_status,
            commands::knowledge::compile_host::kb_compile_publication_retry,
            commands::knowledge::compile_host::kb_compile_canonical_candidates,
            commands::knowledge::compile_host::kb_compile_canonical_resolve,
            // CR-117 FEAT-028: explainable relatedness and deterministic communities.
            commands::knowledge::entities::kb_entities_relatedness,
            commands::knowledge::entities::kb_entities_communities,
            // CR-047 / FEAT-019：任务执行账本与工作包（M0；不 spawn CLI）
            commands::execution::execution_batch_create,
            commands::execution::execution_batch_list,
            commands::execution::execution_batch_get,
            commands::execution::execution_task_claim,
            commands::execution::execution_task_list,
            commands::execution::execution_forward_task_list,
            commands::execution::execution_event_list_ipc,
            commands::execution::execution_task_transition,
            commands::execution::execution_checkpoint_save,
            commands::execution::execution_checkpoint_latest,
            commands::execution::execution_recovery_inspect,
            commands::execution::execution_recovery_resume,
            commands::execution::execution_package_create,
            commands::execution::execution_package_confirm,
            commands::execution::execution_package_get,
            commands::execution::execution_task_package_preview,
            commands::execution::dispatch_preparation::execution_requirements_dispatch_preview,
            commands::execution::dispatch_preparation::execution_requirements_dispatch_prepare,
            commands::execution::dispatch_preparation::execution_requirements_dispatch_lookup,
            commands::execution::published_input_queries::execution_task_published_inputs_status,
            commands::execution::published_input_queries::execution_task_published_input_read,
            commands::execution::execution_obligation_map,
            commands::execution::execution_plan_create,
            commands::execution::execution_plan_get,
            commands::execution::execution_plan_authorize,
            commands::execution::execution_plan_revoke,
            commands::execution::execution_plan_check,
            commands::execution::execution_plan_task_status,
            commands::execution::execution_approval_request,
            commands::execution::execution_approval_decide,
            commands::execution::execution_approval_pending,
            commands::execution::execution_approval_get,
            commands::execution::execution_dispatch_once,
            commands::execution::worker::execution_runtime_candidate,
            commands::execution::worker::execution_runtime_freeze_plan,
            commands::execution::worker::execution_runtime_bind,
            commands::execution::worker::execution_worker_start,
            commands::execution::worker::execution_worker_stop,
            commands::execution::worker::execution_worker_process,
            commands::execution::worker::execution_worker_status,
            commands::execution::delivery::execution_delivery_get,
            commands::execution::delivery::execution_delivery_review,
            commands::execution_verification::execution_verification_get,
            commands::execution_verification::execution_verification_register,
            commands::execution_verification::execution_verification_prepare,
            commands::execution_verification::execution_verification_authorize,
            commands::execution_verification::execution_verification_revoke,
            commands::execution_verification::execution_verification_run,
            commands::execution_verification::execution_verification_review,
            commands::execution_verification::execution_verification_settle,
            commands::execution_artifact_publications::host::artifact_publication_candidates,
            commands::execution_artifact_publications::host::artifact_publication_preview,
            commands::execution_artifact_publications::host::artifact_publication_read_preview,
            commands::execution_artifact_publications::host::artifact_publication_publish,
            commands::execution_artifact_publications::host::artifact_publication_list,
            commands::execution_artifact_publications::host::artifact_publication_detail,
            commands::execution_artifact_publications::host::artifact_publication_read,
            commands::execution_artifact_publications::host::artifact_publication_operation,
            commands::execution_artifact_publications::host::artifact_publication_revoke,
            commands::execution_evidence_host::execution_evidence_get,
            commands::execution_evidence_host::execution_evidence_prepare,
            commands::execution_evidence_host::execution_evidence_confirm,
            commands::execution_evidence_host::execution_evidence_start,
            commands::execution_evidence_host::execution_evidence_append,
            commands::execution_evidence_host::execution_evidence_import,
            commands::execution_evidence_host::execution_evidence_settle,
            commands::execution_evidence_host::execution_evidence_query_plan,
            commands::execution_evidence_host::execution_evidence_query_run,
            commands::execution_evidence_host::execution_evidence_query_request,
            commands::execution_evidence_host::execution_evidence_revoke,
            commands::execution_evidence_host::execution_evidence_read_source,
            // CR-032 / FEAT-004/005：双向同步基线、批次与目标对账（M0；不自动写文件）
            commands::sync::sync_baseline_current,
            commands::sync::sync_baseline_publish,
            commands::sync::sync_batch_create,
            commands::sync::sync_batch_get,
            commands::sync::sync_batch_decide,
            commands::sync::sync_target_stage,
            commands::sync::sync_target_apply,
            commands::sync::sync_target_write,
            commands::sync::reverse_field_write_prepare,
            commands::sync::reverse_field_write_apply,
            commands::sync::reverse_field_write_reconcile,
            commands::sync::sync_reconcile_pending,
            commands::sync::sync_batch_list,
            commands::sync::sync_publish_baseline,
            commands::sync::sync_target_preview,
            commands::sync::sync_batch_reconcile,
            commands::sync::reverse_draft_generate,
            commands::sync::reverse_draft_get,
            commands::sync::reverse_draft_list,
            commands::sync::reverse_draft_document,
            commands::sync::reverse_draft_accept,
            commands::sync::reverse_draft_reject,
            commands::sync::reverse_host::reverse_analysis_target,
            commands::sync::reverse_host::reverse_analysis_preview,
            commands::sync::reverse_host::reverse_analysis_runs,
            commands::sync::reverse_host::reverse_analysis_process,
            commands::sync::reverse_host::reverse_analysis_start,
            commands::sync::reverse_host::reverse_analysis_status,
            commands::sync::reverse_host::reverse_analysis_query_request,
            commands::sync::reverse_host::reverse_analysis_stop,
            commands::sync::reverse_host::reverse_review_list,
            commands::sync::reverse_host::reverse_review_get,
            commands::sync::reverse_host::reverse_review_save,
            commands::sync::reverse_host::reverse_review_source,
            commands::sync::reverse_host::reverse_review_source_metadata,
            commands::sync::reverse_host::reverse_accept_prepare,
            commands::sync::reverse_host::reverse_accept_plan,
            commands::sync::reverse_host::reverse_accept_commit,
            commands::sync::reverse_host::reverse_review_reconcile,
            commands::sync::reverse_host::reverse_review_reject,
            // CR-046：右上角软件更新入口
            commands::updater::update_environment,
            commands::updater::update_check,
            commands::updater::update_download,
            commands::updater::update_status,
            commands::updater::update_apply,
            // CR-160：编码区多语言静态只读 LSP 导航、只读包内文档与受管语言分析插件
            commands::lsp::lsp_plugins_state,
            commands::lsp::lsp_plugin_state,
            commands::lsp::lsp_plugin_install,
            commands::lsp::lsp_plugin_remove,
            commands::lsp::lsp_plugin_reveal,
            commands::lsp::lsp_plugin_config_get,
            commands::lsp::lsp_plugin_config_detect,
            commands::lsp::lsp_plugin_config_save,
            commands::lsp::lsp_status,
            commands::lsp::lsp_prewarm,
            commands::lsp::lsp_sync_document,
            commands::lsp::lsp_navigate,
            commands::lsp::lsp_hover,
            commands::lsp::lsp_read_readonly_doc,
            commands::lsp::lsp_shutdown_root,
            // CR-171：全局统一混合秒搜与 AI 长会话分页 / Git 检查点 / Worktree 三方合并
            commands::global_search::global_search,
            commands::chat_checkpoints::chat_messages_page,
            commands::chat_checkpoints::chat_message_full_content,
            commands::chat_checkpoints::chat_checkpoint_create,
            commands::chat_checkpoints::chat_checkpoint_list,
            commands::chat_checkpoints::chat_checkpoint_restore,
            commands::chat_checkpoints::chat_workspace_changes,
            commands::chat_checkpoints::chat_workspace_file_diff,
            commands::chat_checkpoints::chat_worktree_apply_to_source,
            // CR-184：数据库工作台（dbkit）命令
            dbkit::scheduler_desktop::scheduler_list_jobs,
            dbkit::scheduler_desktop::scheduler_list_templates,
            dbkit::scheduler_desktop::scheduler_load_template,
            dbkit::scheduler_desktop::scheduler_save_template,
            dbkit::scheduler_desktop::scheduler_save_job,
            dbkit::scheduler_desktop::scheduler_pause_job,
            dbkit::scheduler_desktop::scheduler_delete_job,
            dbkit::scheduler_desktop::scheduler_history,
            dbkit::scheduler_desktop::scheduler_cancel_run,
            dbkit::scheduler_desktop::scheduler_preview_times,
            dbkit::scheduler_desktop::scheduler_prepare_approval,
            dbkit::scheduler_desktop::scheduler_approve_job,
            dbkit::scheduler_desktop::scheduler_run_now,
            dbkit::scheduler_desktop::scheduler_prepare_legacy_migration,
            dbkit::scheduler_desktop::scheduler_confirm_legacy_migration,
            dbkit::runtime_commands::runtime_profile_view,
            dbkit::runtime_commands::test_runtime_connection,
            dbkit::commands::check_connection_health,
            dbkit::commands::get_connection_health,
            dbkit::datasource_sync::datasource_sync_get_config,
            dbkit::datasource_sync::datasource_sync_set_config,
            dbkit::datasource_sync::datasource_sync_test,
            dbkit::datasource_sync::datasource_sync_preview,
            dbkit::datasource_sync::datasource_sync_commit,
            dbkit::datasource_sync::datasource_sync_cancel,
            dbkit::object_commands::read_object_mutation_baseline,
            dbkit::object_commands::preview_object_mutation,
            dbkit::object_commands::execute_object_mutation,
            dbkit::commands::get_settings,
            dbkit::commands::set_settings,
            dbkit::commands::list_connections,
            dbkit::commands::list_groups,
            dbkit::commands::add_group,
            dbkit::commands::move_connection,
            dbkit::commands::ensure_connection,
            dbkit::commands::open_database,
            dbkit::commands::read_sql_file,
            dbkit::commands::run_sync,
            dbkit::commands::sync_type_mapping,
            dbkit::commands::run_import_task,
            dbkit::commands::run_export_task,
            dbkit::commands::transfer_task_progress,
            dbkit::commands::cancel_transfer_task,
            dbkit::commands::save_connection,
            dbkit::commands::delete_connection,
            dbkit::commands::rename_group,
            dbkit::commands::test_connection,
            dbkit::commands::validate_connection_options,
            dbkit::commands::open_connection,
            dbkit::commands::close_connection,
            dbkit::commands::close_all_connections,
            dbkit::commands::list_databases,
            dbkit::commands::table_option_choices,
            dbkit::commands::list_objects,
            dbkit::commands::list_tables,
            dbkit::commands::list_routines,
            dbkit::object_commands::list_object_catalog,
            dbkit::object_commands::get_object_definition,
            dbkit::object_commands::read_routine_creation_baseline,
            dbkit::object_commands::preview_routine_creation,
            dbkit::object_commands::execute_routine_creation,
            dbkit::object_commands::read_exact_routine_design,
            dbkit::object_commands::get_routine_call_metadata,
            dbkit::object_commands::preview_routine_call,
            dbkit::object_commands::execute_routine_call,
            dbkit::object_commands::preview_routine_replacement,
            dbkit::object_commands::execute_routine_replacement,
            dbkit::commands::get_table_schema,
            dbkit::commands::get_archery_table_metadata,
            dbkit::commands::get_diagram_metadata,
            dbkit::commands::apply_table_design,
            dbkit::table_workflows::read_table_design_snapshot,
            dbkit::table_workflows::preview_table_design,
            dbkit::table_workflows::execute_table_design,
            dbkit::table_workflows::preview_table_operation,
            dbkit::table_workflows::execute_table_operation,
            dbkit::commands::read_routine_design,
            dbkit::commands::apply_routine_replacement,
            dbkit::commands::preview_row_mutation,
            dbkit::commands::execute_row_mutation,
            dbkit::query_commands::query_result_snapshot,
            dbkit::query_commands::preview_query_row_mutation,
            dbkit::query_commands::release_query_result,
            dbkit::commands::list_table_constraints,
            dbkit::commands::drop_table_trigger,
            dbkit::commands::preview_structure_sync,
            dbkit::commands::apply_structure_sync,
            dbkit::structure_commands::preview_controlled_structure_sync,
            dbkit::structure_commands::execute_structure_sync,
            dbkit::commands::page_table,
            dbkit::commands::execute_sql,
            dbkit::commands::issue_execution_grant,
            dbkit::commands::execute_sql_v2,
            dbkit::commands::plan_query_pagination,
            dbkit::commands::count_query_page,
            dbkit::commands::plan_query_keyset,
            dbkit::commands::plan_query_keyset_page,
            dbkit::commands::export_query_requery,
            dbkit::commands::execute_sql_streaming,
            dbkit::commands::execution_stream_snapshot,
            dbkit::commands::cancel_execution,
            dbkit::commands::execution_status,
            dbkit::commands::execution_capabilities,
            dbkit::commands::manual_transaction_start,
            dbkit::commands::manual_transaction_status,
            dbkit::commands::manual_transaction_finish,
            dbkit::commands::manual_transaction_mutate,
            dbkit::commands::update_row,
            dbkit::commands::insert_row,
            dbkit::commands::delete_row,
            dbkit::commands::execute_ddl,
            dbkit::commands::list_favorites,
            dbkit::commands::add_favorite,
            dbkit::commands::remove_favorite,
            dbkit::commands::list_recent,
            dbkit::commands::push_recent,
            dbkit::commands::clear_recent,
            dbkit::commands::run_import,
            dbkit::commands::run_export,
            dbkit::batch_export::run_batch_export,
            dbkit::commands::export_query_result,
            dbkit::commands::fetch_query_rows,
            dbkit::commands::export_query_spooled,
            dbkit::commands::drop_query_spool,
            dbkit::commands::preview_csv,
            dbkit::commands::run_transfer,
            dbkit::commands::run_dump,
            dbkit::commands::list_backups,
            dbkit::commands::create_backup,
            dbkit::commands::restore_backup,
            dbkit::commands::restore_backup_detailed,
            dbkit::commands::delete_backup,
            dbkit::commands::open_backup_folder,
            dbkit::commands::rename_backup,
            dbkit::commands::run_sql_file,
            dbkit::commands::dump_database_to_file,
            dbkit::commands::list_db_users,
            dbkit::commands::create_db_user,
            dbkit::commands::drop_db_user,
            dbkit::commands::alter_db_user_password,
            dbkit::db_users::read_db_user,
            dbkit::db_users::preview_db_user_changes,
            dbkit::db_users::apply_db_user_changes,
            dbkit::commands::get_view_definition,
            dbkit::commands::get_routine_definition,
            dbkit::commands::table_status,
            dbkit::commands::get_table_ddl,
            dbkit::commands::list_jobs,
            dbkit::commands::save_job,
            dbkit::commands::delete_job,
            dbkit::commands::list_job_history,
            dbkit::commands::run_job_now,
            dbkit::commands::record_job_history,
            dbkit::commands::server_info,
            dbkit::commands::completion_data,
            dbkit::commands::read_log,
            dbkit::commands::list_sql_log,
            dbkit::commands::clear_sql_log,
            dbkit::monitor::list_db_processes,
            dbkit::monitor::kill_db_process,
            dbkit::commands::run_sync_database,
            dbkit::commands::sync_diff,
            dbkit::commands::preview_diff_memory,
            dbkit::commands::db_kinds,
            dbkit::driver_manager::list_custom_drivers,
            dbkit::driver_manager::downloads::list_driver_statuses,
            dbkit::driver_manager::downloads::download_database_driver,
            dbkit::driver_manager::downloads::delete_managed_driver,
            dbkit::java_runtime::java_runtime_status,
            dbkit::java_runtime::install_java_runtime,
            dbkit::batch_execution::register_batch_execution,
            dbkit::batch_execution::run_batch_execution,
            dbkit::batch_execution::batch_execution_status,
            dbkit::batch_execution::preview_generated_recipe,
            dbkit::data_generator::insert_generated_rows,
            dbkit::driver_manager::save_custom_driver,
            dbkit::driver_manager::delete_custom_driver,
            dbkit::driver_manager::list_odbc_inventory,
            dbkit::driver_manager::test_custom_driver,
            dbkit::driver_manager::test_connection_with_saved_password,
            dbkit::commands::db_categories,
            dbkit::commands::about_info,
            dbkit::commands::dictionary_metadata,
            dbkit::commands::dictionary_export,
            dbkit::commands::open_path_in_explorer,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
