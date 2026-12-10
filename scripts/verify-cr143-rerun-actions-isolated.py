"""FEAT031定向隔离：原样动作模块/正式测试+生产SQLite模型，外部宿主缝隙明示。"""
import hashlib
import json
import pathlib
import re
import uuid

root = pathlib.Path(__file__).resolve().parents[1]
evidence = pathlib.Path(r"D:\github\AI_Delelovelop\docs\tmp")
lab = pathlib.Path(r"D:\tmp") / ("cr143-rerun-actions-" + uuid.uuid4().hex)
sources = root / "src-tauri/src/commands/orchestration"
module = lab / "src/commands/orchestration"
module.mkdir(parents=True)


def extract(text, name):
    matched = re.search(r"^(?:pub(?:\([^\n]*\))?\s+)?fn " + re.escape(name) + r"\(", text, re.M)
    if not matched:
        raise ValueError(name)
    opened = text.index("{", matched.start())
    depth, index, string, escaped, comment = 1, opened + 1, False, False, False
    while depth:
        char = text[index]
        if comment:
            if char == "\n":
                comment = False
        elif string:
            if escaped:
                escaped = False
            elif char == "\\":
                escaped = True
            elif char == '"':
                string = False
        elif text[index:index + 2] == "//":
            comment = True
        elif char == '"':
            string = True
        elif char == "{":
            depth += 1
        elif char == "}":
            depth -= 1
        index += 1
    return text[matched.start():index]


def read(name):
    return (sources / name).read_text(encoding="utf-8")


def save(name, text):
    (module / name).write_text(text, encoding="utf-8")


for name in ["actions.rs", "cr143_action_tests.rs", "types.rs", "store.rs", "flow.rs", "cron.rs"]:
    save(name, read(name))

run = read("run.rs")
run_names = ["create_inner", "insert_node", "initial_status", "get", "update_node", "set_status"]
save("run.rs", 'use super::{engine,files,flow,store,types::*};\nuse crate::models::{new_id,now_ms};\n'
     'use rusqlite::{params,Connection,OptionalExtension};\nuse serde_json::{json,Value};\n'
     'const REVIEW_PARTITION_NODE_PREFIX: &str="__r11_partition_";\n'
     + "\n".join(extract(run, name) for name in run_names)
     + '\nfn acceptance_state(_c:&Connection,_p:&str,_r:&str)->Result<Option<Value>,String>{Ok(None)}\n')

files = read("files.rs")
file_names = ["link", "root", "checked_path", "text_extension", "snapshots"]
save("files.rs", 'use super::{store,types::*};\nuse serde_json::{json,Value};\nuse std::io::Read;\nuse std::path::{Component,Path,PathBuf};\n'
     + "\n".join(extract(files, name) for name in file_names))

scope = read("scope.rs")
scope_prefix = scope[:scope.index("pub fn confirm_reverse")]
save("scope.rs", scope_prefix + r'''
pub struct FrozenScope {pub id:String,pub evidence_files:serde_json::Value}
impl FrozenScope {pub fn retain(self) {}}
pub fn freeze(_root:&str,_scope:&SourceScope)->Result<FrozenScope,String>{
    Ok(FrozenScope{id:"isolated-unused-freeze".into(),evidence_files:serde_json::json!([])})
}
''')

runtime = read("runtime.rs")
save("runtime.rs", 'use super::{files,store,types::*};\nuse rusqlite::Connection;\nuse serde_json::Value;\n'
     + "\n".join(extract(runtime, name) for name in ["configured_input", "preflight_current"])
     + r'''
fn validate_executor(_conn:&Connection,_providers:&[Value],_config:&Value,_review:bool)->Result<(),String>{
    Err("ISOLATED_BOUNDARY：此实验不连接真实CLI／模型验证".into())
}
''')
scheduler = read("scheduler.rs")
save("scheduler.rs", 'use super::{cron,flow,runtime,store,types::*};\nuse crate::models::now_ms;\n'
     'use rusqlite::{params,Connection};\nuse serde_json::json;\n'
     + "\n".join(extract(scheduler, name) for name in ["set_enabled_inner", "require_source_binding"]))

save("review.rs", r'''
pub fn ensure_schema(_conn:&rusqlite::Connection)->Result<(),String>{Ok(())}
pub fn get(_conn:&rusqlite::Connection,_pid:&str,_id:&str)->Result<Option<serde_json::Value>,String>{Ok(None)}
pub fn validate(_config:&serde_json::Value)->Vec<String>{vec![]}
''')
save("reverse_default.rs", 'pub fn validate_definition(_def:&super::types::FlowDefinition)->Vec<super::types::ValidationIssue>{vec![]}\n')
save("engine.rs", '')
save("mod.rs", r'''
pub mod actions;
pub mod types;
pub mod store;
pub mod flow;
pub mod run;
pub mod files;
pub mod scope;
pub mod runtime;
pub mod scheduler;
pub mod cron;
pub mod review;
pub mod reverse_default;
pub mod engine;
pub fn with_conn<T>(_f:impl FnOnce(&rusqlite::Connection)->Result<T,String>)->Result<T,String>{
    Err("ISOLATED_BOUNDARY：全局Tauri连接未接入，正式测试使用Fixture独立Connection".into())
}
''')
(lab / "src/commands/mod.rs").write_text(r'''
pub mod orchestration;
pub mod execution {
    pub fn ensure_schema(conn:&rusqlite::Connection)->Result<(),String>{
        conn.execute_batch("CREATE TABLE execution_task(id TEXT PRIMARY KEY,projectId TEXT,UNIQUE(id,projectId));CREATE TABLE execution_attempt(id TEXT PRIMARY KEY,projectId TEXT,taskId TEXT,UNIQUE(id,projectId));").map_err(|e|e.to_string())
    }
}
pub mod chat {
    pub fn validate_permission(_cli:&str,_permission:Option<&str>)->Result<(),String>{Ok(())}
}
pub mod requirement_orchestration {
    pub fn verify_definition_scope(_conn:&rusqlite::Connection,_pid:&str,_fid:&str,definition:&super::orchestration::types::FlowDefinition)->Result<(),String>{
        if definition.nodes.iter().any(|node|node.config.get("requirementSource").is_some()){
            Err("ISOLATED_BOUNDARY：有需求来源的用例必须使用真实FEAT018适配，不在本实验通过".into())
        }else{Ok(())}
    }
}
pub mod providers {
    pub fn load_providers_inner(_conn:&rusqlite::Connection)->Result<Vec<serde_json::Value>,String>{
        Err("ISOLATED_BOUNDARY：此实验不连接真实CLI／模型目录".into())
    }
}
''', encoding="utf-8")
(lab / "src/lib.rs").write_text(r'''
#![allow(dead_code,unused_imports,unused_mut)]
pub mod commands;
pub mod models {
    pub fn new_id(prefix:&str)->String{format!("{prefix}-{}",uuid::Uuid::new_v4())}
    pub fn now_ms()->i64{std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() as i64}
}
''', encoding="utf-8")
(lab / "Cargo.toml").write_text(
    '[package]\nname="cr143-rerun-action-check"\nversion="0.1.0"\nedition="2021"\n'
    '[dependencies]\nrusqlite={version="0.32",features=["bundled"]}\nserde={version="1",features=["derive"]}\nserde_json="1"\n'
    'uuid={version="1",features=["v4"]}\nsha2="0.10"\nwalkdir="2"\nchrono={version="0.4",features=["serde"]}\nchrono-tz="0.10"\n',
    encoding="utf-8",
)
input_names = ["actions.rs", "cr143_action_tests.rs", "types.rs", "store.rs", "flow.rs", "cron.rs", "run.rs", "files.rs", "scope.rs", "runtime.rs", "scheduler.rs", "mod.rs"]
manifest = {
    "lab": str(lab), "sourceRoot": str(root),
    "sourceHashes": {name:hashlib.sha256((sources / name).read_bytes()).hexdigest() for name in input_names},
    "wholeProductionModules": ["actions.rs", "cr143_action_tests.rs", "types.rs", "store.rs", "flow.rs", "cron.rs"],
    "extractedProduction": {"run.rs":run_names,"files.rs":file_names,"runtime.rs":["configured_input","preflight_current"],"scheduler.rs":["set_enabled_inner","require_source_binding"],"scope.rs":"生产路径盘点全段（freeze为明示替身）"},
    "real": "正式动作/测试原样编译；真实SQLite全表/触发器/回执/事件/运行/版本，生产校验/冻结/调度启用/路径盘点与资料快照",
    "seams": "Tauri全局with_conn不接（测试直接独立Fixture）；执行账本只最小外键表；需求来源/模型/CLI有连接时明确拒绝；review/默认逆向特定业务/验收状态不接；scope.freeze未接，不能证明真实源码冻结或进程；无原生/视觉",
}
(evidence / "cr143-rerun-actions-isolated-manifest.json").write_text(json.dumps(manifest,ensure_ascii=False,indent=2),encoding="utf-8")
(evidence / "cr143-rerun-actions-isolated-path.txt").write_text(str(lab),encoding="utf-8")
print(json.dumps({"lab":str(lab),"tests":"原样cr143_action_tests全部"},ensure_ascii=False))
