use serde_json::{json, Value};
use std::path::PathBuf;
use std::time::{Duration, Instant};
use tauri::Manager;

struct PointerRestore {
    path: PathBuf,
    previous: Option<Vec<u8>>,
}

impl Drop for PointerRestore {
    fn drop(&mut self) {
        match &self.previous {
            Some(bytes) => {
                let _ = std::fs::write(&self.path, bytes);
            }
            None => {
                let _ = std::fs::remove_file(&self.path);
            }
        }
    }
}

fn invoke(window: &tauri::WebviewWindow, command: &str, arguments: Value) -> Result<Value, Value> {
    let request = tauri::webview::InvokeRequest {
        cmd: command.to_string(),
        callback: tauri::ipc::CallbackFn(0),
        error: tauri::ipc::CallbackFn(1),
        url: "http://tauri.localhost".parse().unwrap(),
        body: tauri::ipc::InvokeBody::Json(arguments),
        headers: Default::default(),
        invoke_key: window.app_handle().invoke_key().to_string(),
    };
    let (sender, receiver) = std::sync::mpsc::sync_channel(1);
    window.as_ref().clone().on_message(
        request,
        Box::new(move |_, _, response, _, _| {
            let _ = sender.send(response);
        }),
    );
    match receiver
        .recv_timeout(Duration::from_secs(300))
        .expect("IPC response timed out")
    {
        tauri::ipc::InvokeResponse::Ok(body) => Ok(body.deserialize::<Value>().unwrap()),
        tauri::ipc::InvokeResponse::Err(tauri::ipc::InvokeError(error)) => Err(error),
    }
}

fn call(window: &tauri::WebviewWindow, command: &str, arguments: Value) -> Value {
    invoke(window, command, arguments)
        .unwrap_or_else(|error| panic!("{command} IPC failed: {error}"))
}

struct EphemeralProviderCleanup<'a> {
    window: &'a tauri::WebviewWindow,
    provider_id: String,
    session_id: Option<String>,
    active: bool,
}

impl Drop for EphemeralProviderCleanup<'_> {
    fn drop(&mut self) {
        if !self.active {
            return;
        }
        if let Some(session_id) = &self.session_id {
            let _ = invoke(
                self.window,
                "chat_session_delete",
                json!({ "id": session_id }),
            );
        }
        let _ = invoke(
            self.window,
            "provider_delete",
            json!({ "id": self.provider_id }),
        );
    }
}

fn requirement_counts(nodes: &[Value]) -> Value {
    let mut all = Vec::new();
    fn collect<'a>(nodes: &'a [Value], all: &mut Vec<&'a Value>) {
        for node in nodes {
            all.push(node);
            if let Some(children) = node["children"].as_array() {
                collect(children, all);
            }
        }
    }
    collect(nodes, &mut all);
    let count = |kind: &str| {
        all.iter()
            .filter(|node| {
                node["kind"]
                    .as_str()
                    .is_some_and(|value| value.eq_ignore_ascii_case(kind))
            })
            .count()
    };
    json!({
        "total": all.len(),
        "epic": count("epic"),
        "feature": count("feature"),
        "story": count("story")
    })
}

pub fn run_real() -> i32 {
    let data_root = PathBuf::from(r"D:\devlop\NestCraft_portable\data");
    let database = data_root.join("db").join("workbench.db");
    if let Err(error) = crate::db::init_client(&database) {
        eprintln!("IPC_V4_INIT_FAILED {error}");
        return 1;
    }
    let executable_directory = match std::env::current_exe()
        .ok()
        .and_then(|path| path.parent().map(PathBuf::from))
    {
        Some(path) => path,
        None => {
            eprintln!("IPC_V4_INIT_FAILED current executable directory unavailable");
            return 1;
        }
    };
    let pointer_path = executable_directory.join("storage-root.txt");
    let pointer_restore = PointerRestore {
        previous: std::fs::read(&pointer_path).ok(),
        path: pointer_path.clone(),
    };
    if let Err(error) = std::fs::write(&pointer_path, data_root.to_string_lossy().as_bytes()) {
        eprintln!("IPC_V4_INIT_FAILED {error}");
        return 1;
    }
    crate::commands::orchestration::with_conn(|connection| {
        let active: i64 = connection.query_row(
            "SELECT COUNT(*) FROM orchestration_run WHERE status IN ('running','queued','waiting_human','stopping')",
            [],
            |row| row.get(0),
        ).map_err(|error| error.to_string())?;
        if active != 0 {
            return Err("存在活跃编排，禁止启动第二个调度实例".into());
        }
        Ok(())
    }).expect("IPC scheduler ownership check failed");
    let app = match tauri::Builder::default()
        .any_thread()
        .invoke_handler(tauri::generate_handler![
            crate::commands::projects::list_projects,
            crate::commands::projects::create_project,
            crate::commands::projects::read_requirements_ipc,
            crate::commands::projects::read_doc,
            crate::commands::providers::provider_save,
            crate::commands::providers::provider_delete,
            crate::commands::chat::chat_session_create,
            crate::commands::chat::chat_session_delete,
            crate::commands::orchestration::orchestration_authorize,
            crate::commands::orchestration::orchestration_reverse_default,
            crate::commands::orchestration::orchestration_flow_list,
            crate::commands::orchestration::orchestration_flow_get,
            crate::commands::orchestration::orchestration_flow_validate,
            crate::commands::orchestration::orchestration_flow_save,
            crate::commands::orchestration::orchestration_flow_publish,
            crate::commands::orchestration::orchestration_plan_prepare,
            crate::commands::orchestration::orchestration_run_now,
            crate::commands::orchestration::orchestration_run_get,
            crate::commands::orchestration::orchestration_reverse_candidates,
            crate::commands::orchestration::orchestration_reverse_acceptance,
        ])
        .setup(|app| {
            let window = app
                .get_webview_window("main")
                .ok_or_else(|| std::io::Error::other("main IPC window unavailable"))?;
            window
                .hide()
                .map_err(|error| std::io::Error::other(error.to_string()))?;
            let handle = app.handle().clone();
            crate::commands::orchestration::scheduler::start(handle.clone());
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_secs(1));
                let success = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                    perform_ipc_v4(&window)
                }))
                .is_ok();
                handle.exit(if success { 0 } else { 1 });
            });
            Ok(())
        })
        .build(tauri::generate_context!())
    {
        Ok(app) => app,
        Err(error) => {
            eprintln!("IPC_V4_INIT_FAILED {error}");
            drop(pointer_restore);
            return 1;
        }
    };
    app.run_return(|_, _| {});
    drop(pointer_restore);
    0
}

fn perform_ipc_v4(window: &tauri::WebviewWindow) {
    let baseline_id = "proj-092e3380f64348ba87c30f9da198799d";
    let baseline = call(
        &window,
        "read_requirements",
        json!({ "projectId": baseline_id }),
    );
    let baseline = baseline
        .as_array()
        .expect("baseline requirement read failed");
    let baseline_counts = requirement_counts(baseline);
    let baseline_count = baseline_counts["total"].as_u64().unwrap_or(0);
    assert!(
        baseline_count > 0,
        "baseline project has no indexed requirements"
    );

    let project_name = "IPC逆向-20261213-v4-B-纯源码";
    let project_root = r"D:\ipc-test-20261213-v4\production-code";
    let projects = call(&window, "list_projects", json!({}));
    let existing_project = projects
        .as_array()
        .unwrap()
        .iter()
        .find(|project| project["name"] == project_name)
        .cloned();
    let project = if let Some(existing) = existing_project {
        let existing_root = existing["rootUri"]
            .as_str()
            .expect("existing target project root is missing")
            .trim_start_matches(r"\\?\");
        assert_eq!(
            existing_root, project_root,
            "existing target project points outside the code-only copy"
        );
        existing
    } else {
        call(
            &window,
            "create_project",
            json!({
                "name": project_name,
                "kind": "code",
                "rootUri": project_root,
                "owner": null,
                "description": "当前仓库源码的纯代码副本；用于最新逆向编排内容对照。",
                "tags": ["IPC", "reverse-v4", "code-only"]
            }),
        )
    };
    let project_id = project["id"]
        .as_str()
        .expect("reverse project ID missing")
        .to_string();
    let empty_tree = call(
        &window,
        "read_requirements",
        json!({ "projectId": project_id }),
    );
    assert_eq!(
        empty_tree.as_array().unwrap().len(),
        0,
        "code-only project must begin without requirement documents"
    );

    let provider_id = "ipc-local-gpt61sol-20261213";
    let api_key = std::env::var("IPC_GPT61SOL_API_KEY").expect("IPC_GPT61SOL_API_KEY is missing");
    let mut cleanup = EphemeralProviderCleanup {
        window: &window,
        provider_id: provider_id.to_string(),
        session_id: None,
        active: true,
    };
    let provider = call(
        &window,
        "provider_save",
        json!({
            "draft": {
                "id": null,
                "createId": provider_id,
                "apiMode": "Anthropic",
                "name": "IPC 本地逆向模型 20261213",
                "protocol": "anthropic",
                "disabled": false,
                "headersJson": null,
                "keys": [{
                    "id": null,
                    "alias": "IPC 本轮专用",
                    "secret": api_key,
                    "enabled": true,
                    "protocol": "Anthropic",
                    "models": ["group/gpt-6.1-sol"],
                    "scopeSource": "manual"
                }],
                "endpoints": [{
                    "id": null,
                    "protocol": "anthropic",
                    "baseUrl": "http://127.0.0.1:3425",
                    "enabled": true
                }],
                "models": [{
                    "id": null,
                    "modelId": "group/gpt-6.1-sol",
                    "displayName": "group/gpt-6.1-sol",
                    "text": true,
                    "vision": false,
                    "imageGen": false,
                    "efforts": {"low": "low"},
                    "defaultEffort": null,
                    "contextWindow": null,
                    "maxTokens": null,
                    "sortOrder": 0
                }]
            }
        }),
    );
    let saved_provider_id = provider.as_str().expect("provider save returned no ID");
    assert_eq!(saved_provider_id, provider_id);
    let session = call(
        &window,
        "chat_session_create",
        json!({
            "projectId": project_id,
            "serverId": null,
            "cliId": "claude",
            "providerId": provider_id,
            "modelId": "group/gpt-6.1-sol",
            "effort": null,
            "featureId": null,
            "runner": "cli",
            "ordinaryDefaults": false,
            "permissionId": null
        }),
    );
    cleanup.session_id = session["id"].as_str().map(str::to_string);
    call(
        &window,
        "orchestration_authorize",
        json!({
            "projectId": project_id,
            "enabled": true,
            "reason": "用户授权：使用本地 IPC 逆向功能生成源码候选，并与正向需求基线作内容对照。"
        }),
    );

    let default_flow = call(
        &window,
        "orchestration_reverse_default",
        json!({ "projectId": project_id, "legacy": false }),
    );
    assert_eq!(
        default_flow["templateVersion"], 4,
        "latest reverse template was not selected"
    );
    assert!(default_flow["sourceFileCount"].as_u64().unwrap_or(0) > 0);
    let mut definition = default_flow["definition"].clone();
    for node in definition["nodes"].as_array_mut().unwrap() {
        if node["type"] == "exec" {
            node["config"]["effort"] = json!("low");
        }
        if let Some(members) = node["config"]["members"].as_array_mut() {
            for member in members {
                member["effort"] = json!("low");
            }
        }
    }
    let start = definition["nodes"]
        .as_array_mut()
        .unwrap()
        .iter_mut()
        .find(|node| node["id"] == "start")
        .unwrap();
    start["config"]["reverseMode"] = json!("source-only");
    start["config"]["parallelism"] = json!(2);
    let start = definition["nodes"]
        .as_array()
        .unwrap()
        .iter()
        .find(|node| node["id"] == "start")
        .unwrap();
    assert_eq!(start["config"]["templateRef"], "reverse");
    assert_eq!(start["config"]["templateVersion"], 4);
    assert_eq!(start["config"]["reverseMode"], "source-only");
    assert_eq!(
        start["config"]["scanInventoryStrategy"],
        "entry-map-delta-v1"
    );
    let issues = call(
        &window,
        "orchestration_flow_validate",
        json!({ "definition": definition }),
    );
    assert!(
        issues.as_array().unwrap().is_empty(),
        "latest reverse flow failed validation: {issues}"
    );
    let saved = call(
        &window,
        "orchestration_flow_list",
        json!({ "projectId": project_id, "scope": "code" }),
    );
    let existing_flow = saved
        .as_array()
        .unwrap()
        .iter()
        .find(|flow| flow["name"] == "逆向源码内容对照 v4")
        .cloned();
    let flow_id = if let Some(existing) = &existing_flow {
        Some(
            existing["id"]
                .as_str()
                .expect("existing flow ID missing")
                .to_string(),
        )
    } else {
        None
    };
    let expected_revision = existing_flow
        .as_ref()
        .and_then(|flow| flow["revision"].as_i64())
        .unwrap_or(0);
    let saved = call(
        &window,
        "orchestration_flow_save",
        json!({
            "input": {
                "projectId": project_id,
                "scope": "code",
                "id": flow_id,
                "name": "逆向源码内容对照 v4",
                "description": "纯代码副本的最新逆向编排；对照现有 A 项目需求，输出差异与相似度。",
                "revision": expected_revision,
                "definition": definition
            }
        }),
    );
    let flow_id = saved["id"].as_str().expect("flow ID missing").to_string();
    let revision = saved["revision"].as_i64().expect("flow revision missing");
    let published = call(
        &window,
        "orchestration_flow_publish",
        json!({ "projectId": project_id, "flowId": flow_id, "revision": revision }),
    );
    let prepared = call(
        &window,
        "orchestration_plan_prepare",
        json!({ "projectId": project_id, "flowId": flow_id }),
    );
    let blockers = prepared["blockers"].as_array().unwrap();
    assert!(
        blockers.is_empty(),
        "reverse execution is blocked: {blockers:?}"
    );
    let plan_hash = prepared["planHash"].as_str().expect("plan hash missing");
    let source_scope_hash = prepared["sourceScope"]["manifestHash"]
        .as_str()
        .expect("source scope hash missing");
    let run = call(
        &window,
        "orchestration_run_now",
        json!({
            "projectId": project_id,
            "flowId": flow_id,
            "requestId": "ipc-reverse-v4-source-only-20261213-capability-entry-low-1",
            "planHash": plan_hash,
            "sourceScopeHash": source_scope_hash,
            "sourceConsent": true
        }),
    );
    let run_id = run["id"]
        .as_str()
        .or_else(|| run["summary"]["id"].as_str())
        .or_else(|| run["runId"].as_str())
        .expect("run ID missing")
        .to_string();
    let started = Instant::now();
    let maximum_wait = Duration::from_secs(2 * 60 * 60);
    let mut current_run = run;
    let mut last_report = Instant::now();
    loop {
        let status = current_run["summary"]["status"]
            .as_str()
            .or_else(|| current_run["status"].as_str())
            .unwrap_or("unknown");
        if matches!(
            status,
            "succeeded" | "failed" | "cancelled" | "stopped" | "waiting_human" | "blocked"
        ) {
            break;
        }
        assert!(
            started.elapsed() < maximum_wait,
            "reverse run exceeded the 120-minute platform limit"
        );
        if last_report.elapsed() >= Duration::from_secs(30) {
            println!(
                "IPC_V4_PROGRESS project_id={} run_id={} status={} elapsed_seconds={}",
                project_id,
                run_id,
                status,
                started.elapsed().as_secs()
            );
            last_report = Instant::now();
        }
        std::thread::sleep(Duration::from_secs(2));
        current_run = call(
            &window,
            "orchestration_run_get",
            json!({ "projectId": project_id, "runId": run_id }),
        );
    }
    let final_status = current_run["summary"]["status"]
        .as_str()
        .or_else(|| current_run["status"].as_str())
        .unwrap_or("unknown");
    let candidates = call(
        &window,
        "orchestration_reverse_candidates",
        json!({ "projectId": project_id, "runId": run_id }),
    );
    let acceptance = call(
        &window,
        "orchestration_reverse_acceptance",
        json!({ "projectId": project_id, "runId": run_id }),
    );
    let final_tree = call(
        &window,
        "read_requirements",
        json!({ "projectId": project_id }),
    );
    let final_tree = final_tree
        .as_array()
        .expect("reverse project re-read failed");
    let mut documents = Vec::new();
    let mut pending = final_tree.to_vec();
    while let Some(node) = pending.pop() {
        if let Some(children) = node["children"].as_array() {
            pending.extend(children.iter().cloned());
        }
        let source = node["sourceUri"]
            .as_str()
            .expect("requirement source missing");
        let content = call(window, "read_doc", json!({"sourceUri":source}));
        documents.push(json!({"id":node["entityId"],"kind":node["kind"],"title":node["title"],"parentId":node["parentId"],"path":source,"content":content}));
    }
    std::fs::write(
        r"D:\ipc-test-20261213-v4\b-requirements.json",
        serde_json::to_string_pretty(&documents).unwrap(),
    )
    .expect("B snapshot write failed");
    println!(
        "IPC_V4_FINISHED baseline={:?} project_id={} tree={:?} candidates={} acceptance_complete={} status={} source_files={} template_version=4 flow_id={} run_id={} published_plan_hash={}",
        baseline_counts,
        project_id,
        requirement_counts(final_tree),
        candidates.as_array().map(Vec::len).unwrap_or(0),
        acceptance["auditComplete"].as_bool().unwrap_or(false),
        final_status,
        default_flow["sourceFileCount"],
        flow_id,
        run_id,
        published["publishedPlanHash"]
    );
    drop(cleanup);
}
