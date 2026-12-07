import ctypes
import ctypes.wintypes as wintypes
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

sys.stdout.reconfigure(encoding="utf-8", errors="replace")
target_dir = Path(os.environ.get("CARGO_TARGET_DIR", "src-tauri/target"))
executables = list((target_dir / "debug/deps").glob("agent_workbench_lib-*.exe"))
if not executables:
    raise SystemExit("请先编译 Rust 测试")
source = max(executables, key=lambda file: file.stat().st_mtime)
folder = Path(tempfile.mkdtemp(prefix="cr032-rust-"))
executable = folder / "tests.exe"
shutil.copy2(source, executable)
manifest = b'<assembly xmlns="urn:schemas-microsoft-com:asm.v1" manifestVersion="1.0"><dependency><dependentAssembly><assemblyIdentity type="win32" name="Microsoft.Windows.Common-Controls" version="6.0.0.0" processorArchitecture="*" publicKeyToken="6595b64144ccf1df" language="*" /></dependentAssembly></dependency></assembly>'
kernel = ctypes.WinDLL("kernel32", use_last_error=True)
kernel.BeginUpdateResourceW.argtypes = [wintypes.LPCWSTR, wintypes.BOOL]
kernel.BeginUpdateResourceW.restype = wintypes.HANDLE
kernel.UpdateResourceW.argtypes = [wintypes.HANDLE, ctypes.c_void_p, ctypes.c_void_p, wintypes.WORD, ctypes.c_void_p, wintypes.DWORD]
kernel.UpdateResourceW.restype = wintypes.BOOL
kernel.EndUpdateResourceW.argtypes = [wintypes.HANDLE, wintypes.BOOL]
kernel.EndUpdateResourceW.restype = wintypes.BOOL
handle = kernel.BeginUpdateResourceW(str(executable), False)
if not handle:
    raise ctypes.WinError(ctypes.get_last_error())
buffer = ctypes.create_string_buffer(manifest)
if not kernel.UpdateResourceW(handle, 24, 1, 0, buffer, len(manifest)):
    kernel.EndUpdateResourceW(handle, True)
    raise ctypes.WinError(ctypes.get_last_error())
if not kernel.EndUpdateResourceW(handle, False):
    raise ctypes.WinError(ctypes.get_last_error())
environment = os.environ.copy()
for name, directory in {"APPDATA": "roaming", "LOCALAPPDATA": "local", "TEMP": "temp", "TMP": "temp"}.items():
    location = folder / directory
    location.mkdir(exist_ok=True)
    environment[name] = str(location)
result = subprocess.run([str(executable), *sys.argv[1:], "--test-threads=1"], stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=900, env=environment)
output = Path("docs/Test/cr032-repair")
output.mkdir(parents=True, exist_ok=True)
tag = "-".join(sys.argv[1:]).replace(":", "_") or "all"
(output / f"{tag}.log").write_bytes(result.stdout)
(output / f"{tag}.json").write_text(json.dumps({"source":str(source),"copy":str(executable),"environmentRoot":str(folder),"exitCode":result.returncode,"args":sys.argv[1:]}, ensure_ascii=False, indent=2), encoding="utf-8")
print(result.stdout.decode(errors="replace")[-12000:])
raise SystemExit(result.returncode)
