#[cfg(feature = "preview-verification")]
fn main() {
    let output = std::env::args_os()
        .nth(1)
        .map(std::path::PathBuf::from)
        .expect("provide isolated evidence directory");
    use agent_workbench_lib::commands::knowledge::preview::verification;
    let result = if let Some(root) = std::env::args_os().nth(2) {
        verification::office_probe(
            &output,
            std::path::Path::new(&root),
            std::env::args().nth(3).as_deref() == Some("reopen"),
        )
    } else {
        verification::run(&output)
    };
    match result {
        Ok(report) => println!("{}", serde_json::to_string_pretty(&report).unwrap()),
        Err(error) => {
            eprintln!("{error}");
            std::process::exit(1);
        }
    }
}
#[cfg(not(feature = "preview-verification"))]
fn main() {
    eprintln!("requires --features preview-verification");
    std::process::exit(1);
}
