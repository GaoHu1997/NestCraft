"""从当前正式源码抽取无宿主依赖的统计逻辑；GUI 进程测试另外保留未验。"""
from pathlib import Path
root = Path(__file__).resolve().parents[1]
output = root / 'docs/tmp/bug041-rust-core'
(output / 'src').mkdir(parents=True, exist_ok=True)
(output / 'Cargo.toml').write_text('''[package]
name = "bug041-rust-core"
version = "0.0.0"
edition = "2021"
[dependencies]
serde = { version = "1", features = ["derive"] }
serde_json = "1"
rusqlite = { version = "0.32", features = ["bundled"] }
''', encoding='utf-8')
stats = (root / 'src-tauri/src/commands/chat_stats.rs').read_text(encoding='utf-8')
stats = stats[:stats.index('#[tauri::command]')] + stats[stats.index('#[cfg(test)]'):]
chat = (root / 'src-tauri/src/commands/chat.rs').read_text(encoding='utf-8')
generation = chat[chat.index('fn claude_generation_events('):chat.index('fn codex_collab_events(')]
generation_test = (root / 'src-tauri/src/commands/chat_bug041_tests.rs').read_text(encoding='utf-8')
generation_test = generation_test[generation_test.index('#[test]'):generation_test.index('#[test]', generation_test.index('#[test]') + 1)]
subagent = (root / 'src-tauri/src/commands/subagent.rs').read_text(encoding='utf-8')
usage = subagent[subagent.index('fn parse_line('):subagent.index('fn parse_line_content(')]
usage_test = subagent[subagent.index('    #[test]\n    fn bug041_claude_child_usage'):]
usage_test = usage_test[:usage_test.index('    #[test]', 12)]
source = '''#![allow(dead_code)]
use serde_json::{json,Value};
mod stats {
''' + stats + '''
}
fn now_ms() -> i64 { 10000 }
#[derive(Default)]
struct StreamOutcome {
    claude_generation: Option<(String, std::time::Instant)>,
    claude_finished_generations: std::collections::HashSet<String>,
    cli_closed_steps: Vec<stats::ModelTiming>,
}
''' + generation + '''
#[derive(Default)]
struct Sink {
    current_message: String,
    usage: Option<(i64,i64,i64)>,
    observed_usage: std::collections::HashMap<String,(i64,i64,i64)>,
    completed_frame: bool,
}
// 这里只隔离非统计正文解析；正文／工具完整管道由 ChatPanel 组件与正式编译覆盖。
fn parse_line_content(value: &Value, _cli: &str, sink: &mut Sink) -> Vec<Value> {
    if let Some(id) = value.pointer("/event/message/id").and_then(Value::as_str) { sink.current_message = id.into(); }
    vec![]
}
''' + usage + generation_test + usage_test
(output / 'src/lib.rs').write_text(source, encoding='utf-8')
print(output)
