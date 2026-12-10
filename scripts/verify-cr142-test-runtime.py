"""Run a frozen, compiled CR-142 Rust test executable with an isolated Windows manifest.
Does not alter the source binary, its build configuration, or system DLLs.
Usage: python scripts/verify-cr142-test-runtime.py --exe <path> --label <id> --filter <prefix> [--filter <prefix>]
"""
from __future__ import annotations
import argparse, datetime, hashlib, json, os, shutil, subprocess, sys, tempfile
from pathlib import Path

ROOT=Path(__file__).resolve().parents[1]
MANIFEST='''<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<assembly xmlns="urn:schemas-microsoft-com:asm.v1" manifestVersion="1.0">
<assemblyIdentity version="1.0.0.0" processorArchitecture="amd64" name="NestCraft.CR142.IsolatedTests" type="win32"/>
<dependency><dependentAssembly><assemblyIdentity type="win32" name="Microsoft.Windows.Common-Controls" version="6.0.0.0" processorArchitecture="amd64" publicKeyToken="6595b64144ccf1df" language="*"/></dependentAssembly></dependency></assembly>
'''
SCOPED_FILES=[
 'src-tauri/src/commands/kb_cards.rs','src-tauri/src/commands/kb_openxml_parts.rs',
 'src-tauri/src/commands/kb_preview.rs','src-tauri/src/commands/kb_office_chart_links.rs',
 'src-tauri/src/commands/kb_openxml_embedded_tests.rs',
]
def sha(path:Path)->str:
    h=hashlib.sha256()
    with path.open('rb') as f:
        for part in iter(lambda:f.read(1024*1024),b''):h.update(part)
    return h.hexdigest()
def main()->int:
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--exe',required=True,type=Path)
    parser.add_argument('--filter',action='append',required=True,dest='filters')
    parser.add_argument('--label',required=True)
    parser.add_argument('--timeout',type=int,default=90)
    args=parser.parse_args()
    if not args.label.replace('-','').replace('_','').isalnum():parser.error('label must be alphanumeric, - or _')
    source=args.exe.resolve(strict=True)
    evidence=ROOT/'docs/Test/evidence-cr142'
    evidence.mkdir(parents=True,exist_ok=True)
    work=Path(tempfile.mkdtemp(prefix='nestcraft-cr142-unit-'))
    exe=work/source.name
    original_hash=sha(source)
    shutil.copy2(source,exe)
    Path(str(exe)+'.manifest').write_text(MANIFEST,encoding='utf-8')
    cmd=[str(exe),*args.filters,'--test-threads=1','--nocapture']
    fingerprint={rel:sha(ROOT/rel) for rel in SCOPED_FILES if (ROOT/rel).is_file()}
    started=datetime.datetime.now(datetime.timezone.utc).isoformat()
    report={'label':args.label,'startedAt':started,'sourceExe':str(source),
            'sourceExeSha256':original_hash,'sourceExeModifiedAt':datetime.datetime.fromtimestamp(source.stat().st_mtime,datetime.timezone.utc).isoformat(),
            'copyExeSha256':sha(exe),'manifestSha256':hashlib.sha256(MANIFEST.encode()).hexdigest(),
            'workDir':str(work),'filters':args.filters,'workspaceFilesAtRun':fingerprint,
            'note':'Workspace hashes identify files at execution, not proof that this executable was compiled from them. Build record must match separately.'}
    stdout=b'';stderr=b''
    try:
        result=subprocess.run(cmd,cwd=str(work),capture_output=True,timeout=args.timeout,env={**os.environ,'RUST_BACKTRACE':'0'})
        stdout,stderr=result.stdout,result.stderr
        code=result.returncode
        report.update({'exitCode':code,'exitCodeHex':hex(code&0xffffffff),'timedOut':False})
    except subprocess.TimeoutExpired as err:
        stdout,stderr=err.stdout or b'',err.stderr or b''
        code=124
        report.update({'exitCode':code,'timedOut':True})
    report['sourceUnchanged']=sha(source)==original_hash
    report['workspaceUnchangedDuringRun']=all(sha(ROOT/rel)==value for rel,value in fingerprint.items())
    text=stdout.decode('utf-8','replace')+'\n'+stderr.decode('utf-8','replace')
    log=evidence/f'{args.label}.log'
    log.write_bytes(stdout+b'\n'+stderr)
    report['log']=str(log.relative_to(ROOT))
    report['verdictLines']=[line for line in text.splitlines() if line.startswith(('running ','test result:'))]
    report['finishedAt']=datetime.datetime.now(datetime.timezone.utc).isoformat()
    (evidence/f'{args.label}.json').write_text(json.dumps(report,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
    print(json.dumps({k:report[k] for k in ['label','exitCode','timedOut','sourceUnchanged','workspaceUnchangedDuringRun','verdictLines','log']},ensure_ascii=False,indent=2))
    return 0 if code==0 and report['sourceUnchanged'] and report['workspaceUnchangedDuringRun'] else 1
if __name__=='__main__':sys.exit(main())
