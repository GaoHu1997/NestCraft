"""仅给测试副本补与 Tauri 桌面一致的 Common Controls v6 清单，再运行测试。"""
import argparse
import ctypes
from ctypes import wintypes
import hashlib
import json
from pathlib import Path
import shutil
import subprocess


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("executable", type=Path)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("test_arguments", nargs="*")
    args = parser.parse_args()
    source = args.executable.resolve(strict=True)
    args.output.mkdir(parents=True, exist_ok=True)
    target = args.output.resolve() / source.name
    if target == source:
        raise ValueError("只允许修改测试副本")
    shutil.copy2(source, target)
    manifest = b'''<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<assembly xmlns="urn:schemas-microsoft-com:asm.v1" manifestVersion="1.0">
<dependency><dependentAssembly><assemblyIdentity type="win32"
name="Microsoft.Windows.Common-Controls" version="6.0.0.0"
processorArchitecture="*" publicKeyToken="6595b64144ccf1df" language="*"/>
</dependentAssembly></dependency></assembly>'''
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.BeginUpdateResourceW.argtypes = [wintypes.LPCWSTR, wintypes.BOOL]
    kernel.BeginUpdateResourceW.restype = wintypes.HANDLE
    kernel.UpdateResourceW.argtypes = [wintypes.HANDLE, ctypes.c_void_p, ctypes.c_void_p,
                                      wintypes.WORD, ctypes.c_void_p, wintypes.DWORD]
    kernel.UpdateResourceW.restype = wintypes.BOOL
    kernel.EndUpdateResourceW.argtypes = [wintypes.HANDLE, wintypes.BOOL]
    kernel.EndUpdateResourceW.restype = wintypes.BOOL
    handle = kernel.BeginUpdateResourceW(str(target), False)
    if not handle:
        raise ctypes.WinError(ctypes.get_last_error())
    buffer = ctypes.create_string_buffer(manifest)
    if not kernel.UpdateResourceW(handle, ctypes.c_void_p(24), ctypes.c_void_p(1),
                                  1033, buffer, len(manifest)):
        error = ctypes.get_last_error()
        kernel.EndUpdateResourceW(handle, True)
        raise ctypes.WinError(error)
    if not kernel.EndUpdateResourceW(handle, False):
        raise ctypes.WinError(ctypes.get_last_error())
    log = target.with_suffix(".log")
    tests = args.test_arguments or ["--test-threads=1"]
    print(f"运行测试副本：{target}", flush=True)
    with log.open("w", encoding="utf-8") as stream:
        result = subprocess.run([str(target), *tests], stdout=stream, stderr=subprocess.STDOUT)
    target.with_suffix(".json").write_text(json.dumps({
        "source": str(source), "sourceSha256": hashlib.sha256(source.read_bytes()).hexdigest(),
        "testCopy": str(target), "testCopySha256": hashlib.sha256(target.read_bytes()).hexdigest(),
        "arguments": tests, "exitCode": result.returncode,
        "manifest": "Microsoft.Windows.Common-Controls 6.0.0.0; only test copy modified",
    }, ensure_ascii=False, indent=2), encoding="utf-8")
    print("\n".join(log.read_text(encoding="utf-8", errors="replace").splitlines()[-28:]))
    raise SystemExit(result.returncode)


if __name__ == "__main__":
    main()
