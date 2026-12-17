fn main() {
    /* CR-163：验证入口随 `ipc_goal_temp` 模块一起只在 debug 构建可用。 */
    #[cfg(debug_assertions)]
    std::process::exit(agent_workbench_lib::ipc_goal_temp::run_real());
    #[cfg(not(debug_assertions))]
    {
        eprintln!("ipc_goal_temp is a debug-only verification entry");
        std::process::exit(1);
    }
}
