# 仅为隔离测试副本补Windows Common Controls v6清单；不修改构建缓存、正式exe或系统注册表。
import ctypes as c,ctypes.wintypes as w,shutil,subprocess,json
from pathlib import Path
candidates=list(Path('src-tauri/target/debug/deps').glob('agent_workbench_lib-*.exe'))
if not candidates:raise SystemExit('请先执行cargo test --lib model_routing --no-run')
source=max(candidates,key=lambda p:p.stat().st_mtime).resolve()
target=Path('docs/tmp/bug024-host-tests.exe').resolve();shutil.copy2(source,target)
manifest=b'''<assembly xmlns="urn:schemas-microsoft-com:asm.v1" manifestVersion="1.0"><dependency><dependentAssembly><assemblyIdentity type="win32" name="Microsoft.Windows.Common-Controls" version="6.0.0.0" processorArchitecture="*" publicKeyToken="6595b64144ccf1df" language="*" /></dependentAssembly></dependency></assembly>'''
k=c.WinDLL('kernel32',use_last_error=True);k.BeginUpdateResourceW.argtypes=[w.LPCWSTR,w.BOOL];k.BeginUpdateResourceW.restype=w.HANDLE;k.UpdateResourceW.argtypes=[w.HANDLE,c.c_void_p,c.c_void_p,w.WORD,c.c_void_p,w.DWORD];k.EndUpdateResourceW.argtypes=[w.HANDLE,w.BOOL]
h=k.BeginUpdateResourceW(str(target),False)
if not h:raise c.WinError(c.get_last_error())
buf=c.create_string_buffer(manifest)
if not k.UpdateResourceW(h,24,1,0,buf,len(manifest)):
 k.EndUpdateResourceW(h,True);raise c.WinError(c.get_last_error())
if not k.EndUpdateResourceW(h,False):raise c.WinError(c.get_last_error())
result=subprocess.run([str(target),*__import__('sys').argv[1:],'--test-threads=1'],stdout=subprocess.PIPE,stderr=subprocess.STDOUT,timeout=120)
Path('docs/tmp/bug024-host-manifest-tests.log').write_bytes(result.stdout)
print('HOST_EXIT',result.returncode);print(result.stdout.decode(errors='replace')[-2400:])
Path('docs/Test/bug024-host-manifest-result.json').write_text(json.dumps({'source':str(source),'copy':str(target),'onlyChange':'追加RT_MANIFEST 1 Common Controls v6，源exe不改','exitCode':result.returncode},ensure_ascii=False,indent=2),encoding='utf-8')
raise SystemExit(result.returncode)
