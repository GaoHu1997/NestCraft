"""CR-141 CLI 最后增量：冻结正式宿主，限定原源码测试与证据。"""
from pathlib import Path
import datetime
import hashlib
import json
import os
import shutil
import subprocess

root = Path(__file__).resolve().parents[1]
source = root / "src-tauri"
stamp = datetime.datetime.now().strftime("%Y%m%d-%H%M%S")
lab = root / "docs/tmp" / ("cr141-cli-final-host-" + stamp)
evidence = root / "docs/Test/cr141-cli-final" / stamp
lab.mkdir(parents=True)
evidence.mkdir(parents=True)


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


for name in ["src", "tests", "managed-runner-release", "icons", "seed", "capabilities", "semantic", "third-party"]:
    if (source / name).is_dir():
        shutil.copytree(source / name, lab / name)
for name in ["Cargo.toml", "Cargo.lock", "build.rs", "tauri.conf.json"]:
    shutil.copy2(source / name, lab / name)
(lab / "dist").mkdir()
(lab / "dist/index.html").write_text("<!doctype html><title>隔离 CLI 审批测试</title>", encoding="utf-8")

paths = [
    "src/commands/cli_ssh_approval.rs", "src/commands/cli_ssh_approval_tests.rs", "src/commands/chat.rs",
    "src/commands/subagent.rs", "src/commands/ai_tools.rs", "src/commands/server_approval_wait.rs",
    "src/commands/server_approval_wait_tests.rs", "src/commands/server_approvals.rs", "src/commands/servers.rs",
    "src/db.rs", "src/ssh/trust.rs",
]
hashes = [{"path": path, "production": sha(source / path), "frozen": sha(lab / path)} for path in paths]
assert all(row["production"] == row["frozen"] for row in hashes)
patches = []
# 仅修临时宿主无关测试的 Debug 泛型约束；该编排测试不在本次过滤范围内。
planner = lab / "src/commands/orchestration/planner.rs"
if planner.is_file():
    before = planner.read_text(encoding="utf-8")
    old = '''        .unwrap_err()
        .contains("请求格式"));'''
    new = '''        .err().expect("应拒绝不兼容请求格式")
        .contains("请求格式"));'''
    if old in before:
        assert before.count(old) == 1
        planner.write_text(before.replace(old, new), encoding="utf-8")
        patches.append({"path": "src/commands/orchestration/planner.rs", "change": "仅临时、未执行的 CR143 测试：unwrap_err 改为 err().expect，避免 Protocol:Debug 约束"})
manifest = lab / "Cargo.toml"
before = manifest.read_text(encoding="utf-8")
after = before.replace('crate-type = ["staticlib", "cdylib", "rlib"]', 'crate-type = ["rlib"]')
if after != before:
    manifest.write_text(after, encoding="utf-8")
    patches.append({"path": "Cargo.toml", "change": "临时测试宿主仅发出 rlib，不构建安装或发布产物"})
for row in hashes:
    assert sha(lab / row["path"]) == row["production"]

command = ["cargo", "test", "--locked", "--offline", "--manifest-path", str(manifest),
           "--target-dir", str(source / "target"), "--lib", "cr141_cli_ssh", "--", "--test-threads=1", "--nocapture"]
record = {"createdAt": datetime.datetime.now().astimezone().isoformat(), "lab": str(lab), "hashes": hashes,
          "hostPatches": patches, "command": command,
          "scope": "正式 CLI 审批桥和真实 SQLite/Channel 测试；不执行 CR143/真实SSH/供应商/安装/UI"}
record_path = evidence / "results.json"
record_path.write_text(json.dumps(record, ensure_ascii=False, indent=2), encoding="utf-8")
with (evidence / "host-diff.log").open("w", encoding="utf-8") as log:
    for patch in patches:
        subprocess.run(["git", "diff", "--no-index", "--", str(source / patch["path"]), str(lab / patch["path"])], cwd=root, stdout=log, stderr=log)
env = os.environ.copy()
env["NESTCRAFT_TEST_MANIFEST"] = "1"
for key, folder in [("APPDATA", "roaming"), ("LOCALAPPDATA", "local"), ("TEMP", "temp"), ("TMP", "temp")]:
    destination = lab / "environment" / folder
    destination.mkdir(parents=True, exist_ok=True)
    env[key] = str(destination)
print(json.dumps({"lab": str(lab), "evidence": str(evidence), "command": command}, ensure_ascii=False), flush=True)
with (evidence / "cargo.log").open("w", encoding="utf-8") as log:
    result = subprocess.run(command, cwd=root, env=env, stdout=log, stderr=log)
record["exitCode"] = result.returncode
record["completedAt"] = datetime.datetime.now().astimezone().isoformat()
record["productionStillEqual"] = [{"path": row["path"], "equal": sha(source / row["path"]) == row["production"]} for row in hashes]
record_path.write_text(json.dumps(record, ensure_ascii=False, indent=2), encoding="utf-8")
print(json.dumps({"exitCode": result.returncode, "results": str(record_path)}, ensure_ascii=False), flush=True)
raise SystemExit(result.returncode)
