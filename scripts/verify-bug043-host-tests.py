# 仅为隔离测试副本补 Windows Common Controls v6 清单；不修改构建缓存、正式 exe 或系统注册表。
import ctypes as c
import ctypes.wintypes as w
import hashlib
import json
import os
import re
import shutil
import subprocess
from pathlib import Path

filter_names = [
    "commands::fs::performance::",
    "commands::fs::document::read::tests::",
]
candidates = list(Path("src-tauri/target/debug/deps").glob("agent_workbench_lib-*.exe"))
if not candidates:
    raise SystemExit("请先执行 cargo test --offline --lib --no-run")

source = max(candidates, key=lambda path: path.stat().st_mtime).resolve()
target = Path("docs/tmp/bug043-fs-performance-tests.exe").resolve()
target.parent.mkdir(parents=True, exist_ok=True)
test_temp = Path("docs/tmp/bug043-test-temp").resolve()
test_temp.mkdir(parents=True, exist_ok=True)
shutil.copy2(source, target)

manifest = b'''<assembly xmlns="urn:schemas-microsoft-com:asm.v1" manifestVersion="1.0"><dependency><dependentAssembly><assemblyIdentity type="win32" name="Microsoft.Windows.Common-Controls" version="6.0.0.0" processorArchitecture="*" publicKeyToken="6595b64144ccf1df" language="*" /></dependentAssembly></dependency></assembly>'''
kernel32 = c.WinDLL("kernel32", use_last_error=True)
kernel32.BeginUpdateResourceW.argtypes = [w.LPCWSTR, w.BOOL]
kernel32.BeginUpdateResourceW.restype = w.HANDLE
kernel32.UpdateResourceW.argtypes = [w.HANDLE, c.c_void_p, c.c_void_p, w.WORD, c.c_void_p, w.DWORD]
kernel32.EndUpdateResourceW.argtypes = [w.HANDLE, w.BOOL]
handle = kernel32.BeginUpdateResourceW(str(target), False)
if not handle:
    raise c.WinError(c.get_last_error())
buffer = c.create_string_buffer(manifest)
if not kernel32.UpdateResourceW(handle, 24, 1, 0, buffer, len(manifest)):
    kernel32.EndUpdateResourceW(handle, True)
    raise c.WinError(c.get_last_error())
if not kernel32.EndUpdateResourceW(handle, False):
    raise c.WinError(c.get_last_error())

environment = os.environ.copy()
environment["TEMP"] = str(test_temp)
environment["TMP"] = str(test_temp)
runs = []
exit_code = 0
for index, filter_name in enumerate(filter_names, start=1):
    result = subprocess.run(
        [str(target), filter_name, "--test-threads=1", "--nocapture"],
        env=environment,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        timeout=300,
    )
    log = Path(f"docs/tmp/bug043-host-tests-{index}.log")
    log.write_bytes(result.stdout)
    output = result.stdout.decode(errors="replace")
    match = re.search(r"test result: (?:ok|FAILED)\. (\d+) passed; (\d+) failed", output)
    runs.append(
        {
            "filter": filter_name,
            "exitCode": result.returncode,
            "passed": int(match.group(1)) if match else None,
            "failed": int(match.group(2)) if match else None,
            "log": str(log.resolve()),
            "output": output[-6000:],
        }
    )
    exit_code = exit_code or result.returncode
    if not match or int(match.group(1)) == 0:
        exit_code = exit_code or 1
source_sha256 = hashlib.sha256(source.read_bytes()).hexdigest().upper()
Path("docs/Test/bug043-host-manifest-result.json").write_text(
    json.dumps(
        {
            "source": str(source),
            "sourceSha256": source_sha256,
            "copy": str(target),
            "onlyChange": "追加RT_MANIFEST 1 Common Controls v6，源exe不改",
            "filters": filter_names,
            "exitCode": exit_code,
            "runs": runs,
        },
        ensure_ascii=False,
        indent=2,
    ),
    encoding="utf-8",
)
print("HOST_EXIT", exit_code)
for run in runs:
    print(run["filter"])
    print(run["output"])
raise SystemExit(exit_code)
