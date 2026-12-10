"""Prepare a stable CR-148 candidate without changing the published or working tree."""
import hashlib
import json
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

current = Path(sys.argv[1]).resolve()
baseline = Path(sys.argv[2]).resolve()
for root in (current, baseline):
    if not (root / "src-tauri/tauri.conf.json").is_file():
        raise SystemExit(f"Missing trusted project source: {root}")
output = Path(tempfile.mkdtemp(prefix="NestCraft-CR148-", dir="D:/devlop"))
ignored = shutil.ignore_patterns("target", "node_modules", "dist", ".git", "__pycache__")
for name in ("src", "public", "src-tauri"):
    shutil.copytree(baseline / name, output / name, ignore=ignored)
for name in ("index.html", "package.json", "package-lock.json", "tsconfig.json", "vite.config.ts"):
    shutil.copy2(baseline / name, output / name)
# Only reviewed CR-148 runtime files are overlaid. Other unfinished tasks are not discarded
# from the working tree and are not silently included in this verification candidate.
files = [
    "src-tauri/src/commands/dispatch.rs",
    "src-tauri/src/commands/codex_child_dispatch.rs",
    "src/modules/chat/ModelPicker.tsx",
    "src/modules/chat/model-picker.css",
    "src/modules/chat/ChatPanel.tsx",
    "src/modules/chat/Composer.tsx",
    "src/modules/chat/sendDraftState.ts",
]
if len(sys.argv) > 3:
    files.extend(sys.argv[3:])
records = []
for name in dict.fromkeys(files):
    relative = Path(name)
    if relative.is_absolute() or ".." in relative.parts:
        raise SystemExit(f"Invalid overlay path: {name}")
    source = current / relative
    if not source.is_file():
        raise SystemExit(f"Incomplete CR-148 runtime source: {name}")
    target = output / relative
    target.parent.mkdir(parents=True, exist_ok=True)
    old_hash = hashlib.sha256(target.read_bytes()).hexdigest() if target.exists() else None
    shutil.copy2(source, target)
    records.append({"path": name, "baselineSha256": old_hash,
                    "currentSha256": hashlib.sha256(source.read_bytes()).hexdigest()})
modules = baseline / "node_modules"
subprocess.run(["cmd.exe", "/d", "/c", "mklink", "/J", str(output / "node_modules"), str(modules)], check=True, capture_output=True)
configuration = {"identifier": "com.nestcraft.cr148isolation"}
(output / "cr148-tauri.json").write_text(json.dumps(configuration), encoding="utf-8")
manifest = {"baseline": str(baseline), "workingTree": str(current), "output": str(output),
            "identifier": configuration["identifier"], "overlays": records,
            "scope": "frozen published source plus reviewed CR-148 runtime changes; not a portable replacement"}
(output / "cr148-source.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
print(json.dumps(manifest, ensure_ascii=False))
