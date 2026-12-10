"""Freeze STORY180 production sources and collect targeted tests plus isolated x2t roundtrip."""
from pathlib import Path
import datetime,hashlib,json,os,subprocess,zipfile,shutil
ROOT=Path(__file__).resolve().parents[1];OUT=ROOT/'docs/Test/evidence-cr142/ole180';OUT.mkdir(parents=True,exist_ok=True)
SOURCES=['src-tauri/src/commands/'+n for n in ['kb_preview.rs','kb_openxml_parts.rs','kb_office_chart_links.rs','kb_office_ole.rs','kb_openxml_embedded_tests.rs','kb_office_ole_tests.rs']]+['scripts/verify-cr142-ole-harness.py','scripts/create-cr142-ole-fixtures.py']
sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
fingerprint={p:sha(ROOT/p) for p in SOURCES}
report={'startedAt':datetime.datetime.now(datetime.timezone.utc).isoformat(),'identity':{'projectId':'AI_Delelovelop','featureId':'FEAT-009','storyId':'STORY-180'},'sources':fingerprint,'commands':[],'scope':'Production package guards/prepare/restore exact source; standalone cancellation/copy adapter; isolated x2t actual conversion, not Tauri signed callback or visual acceptance.'}
def run(label,args,env=None,timeout=120):
    r=subprocess.run(args,cwd=ROOT,capture_output=True,env=env,timeout=timeout)
    (OUT/f'{label}.log').write_bytes(r.stdout+b'\n'+r.stderr)
    text=(r.stdout+r.stderr).decode('utf-8','replace')
    entry={'label':label,'command':[str(a) for a in args],'exitCode':r.returncode,'verdicts':[l for l in text.splitlines() if l.startswith(('running ','test result:','native '))]};report['commands'].append(entry);print(json.dumps(entry,ensure_ascii=False));return r.returncode
build=run('build',['python',str(ROOT/'scripts/verify-cr142-ole-harness.py')]);exe=ROOT/'docs/tmp/cr142-ole-harness/ole-tests.exe'
if build==0:
    run('targeted',[str(exe),'--test-threads=1','--nocapture'])
    run('native',[str(exe),'preview::embedded_tests::cr142_ole_native_roundtrip','--exact','--ignored','--nocapture'],{**os.environ,'CR142_OLE_NATIVE':str(ROOT/'docs/tmp/cr142-ole-native')})
    report['exeSha256']=sha(exe)
    shutil.copy2(ROOT/'docs/tmp/cr142-ole-harness/build.json',OUT/'harness-build.json')
native=ROOT/'docs/tmp/cr142-ole-native';report['nativeArtifacts']={}
for p in native.iterdir():
    if p.is_file() and p.suffix in ['.docx','.pptx','.xlsx','.bin']:
        report['nativeArtifacts'][p.name]={'sha256':sha(p),'bytes':p.stat().st_size}
        if p.suffix in ['.docx','.pptx','.xlsx']:
            with zipfile.ZipFile(p) as z:
                report['nativeArtifacts'][p.name]['zipCrcValid']=z.testzip() is None
                report['nativeArtifacts'][p.name]['oleParts']={n:hashlib.sha256(z.read(n)).hexdigest() for n in z.namelist() if '/embeddings/' in n}
                report['nativeArtifacts'][p.name]['visibleIdentityFound']=any('NCOLE_' in ''.join(__import__('xml.etree.ElementTree',fromlist=['ElementTree']).fromstring(z.read(n)).itertext()) for n in z.namelist() if n.endswith('.xml'))
report['converter']={'path':str(native/'converter/x2t.exe'),'sha256':sha(native/'converter/x2t.exe'),'version':'10.0.0.169','sourceReadOnly':'D:/devlop/NestCraft_portable/data/office/onlyoffice/runtime/{app}/server/FileConverter/bin'}
report['sourceUnchangedDuringRun']=all(sha(ROOT/p)==v for p,v in fingerprint.items());report['finishedAt']=datetime.datetime.now(datetime.timezone.utc).isoformat()
(OUT/'result.json').write_text(json.dumps(report,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
raise SystemExit(0 if report['sourceUnchangedDuringRun'] and all(c['exitCode']==0 for c in report['commands']) else 1)
