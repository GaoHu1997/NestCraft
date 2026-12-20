// Prevents additional console window on Windows in release, do not remove!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[cfg(feature = "native-acceptance")]
mod native_acceptance_startup;

fn main() {
    // This test-only build must prove its isolated root before any product or Tauri startup.
    // Failure is terminal: never fall back to the normal product data root.
    #[cfg(feature = "native-acceptance")]
    if let Err(error) = native_acceptance_startup::prepare() {
        eprintln!("native acceptance startup refused: {error}");
        std::process::exit(78);
    }

    /* CR-163：临时验证入口仅在 debug 构建存在；Release 二进制不再响应这个隐藏开关。 */
    #[cfg(debug_assertions)]
    if std::env::args().any(|arg| arg == "--ipc-goal-temp-v4") {
        std::process::exit(agent_workbench_lib::ipc_goal_temp::run_real());
    }
    // CR-059：内置 AI 工具集以 MCP stdio 服务器模式启动（不启动 GUI）。
    // 由派发层把本应用自身作为 `workbench` MCP 服务器交给 CLI 子进程；
    // stdin EOF 正常退出，启动失败以非零码退出并把原因写到 stderr。
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.first().is_some_and(|arg| arg == "--cr151-model-relay") {
        #[cfg(debug_assertions)]
        match agent_workbench_lib::cr151_model_relay::run(&args) {
            Ok(()) => return,
            Err(error) => eprintln!("CR-151 model relay unavailable: {error}"),
        }
        std::process::exit(1);
    }
    if args
        .first()
        .is_some_and(|arg| arg == "--app-review-mcp-stdio")
    {
        match agent_workbench_lib::commands::orchestration::review_artifact_transport::run_stdio() {
            Ok(()) => return,
            Err(error) => eprintln!("review MCP stdio failed: {error}"),
        }
        std::process::exit(1);
    }
    if args
        .first()
        .is_some_and(|arg| arg == "--app-dispatch-mcp-stdio")
    {
        if args.len() == 1 {
            match agent_workbench_lib::commands::child_dispatch_stdio::run() {
                Ok(()) => return,
                Err(error) => eprintln!("dispatch MCP stdio failed: {error}"),
            }
        } else {
            eprintln!("dispatch MCP stdio does not take arguments");
        }
        std::process::exit(1);
    }
    if args.iter().any(|a| a == "--app-mcp-stdio") {
        match agent_workbench_lib::commands::ai_tools::run_stdio_server(&args) {
            Ok(()) => return,
            Err(error) => {
                eprintln!("ai-tools stdio server failed: {error}");
                std::process::exit(1);
            }
        }
    }
    agent_workbench_lib::run()
}
