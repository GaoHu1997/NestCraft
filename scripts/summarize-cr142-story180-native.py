"""Read only synthetic native evidence and derive format-level acceptance, not blanket completion."""
from pathlib import Path
import json,hashlib,zipfile
ROOT=Path(__file__).resolve().parents[1];BASE=ROOT/'docs/Test/evidence-cr142/ole180/desktop'
chosen={'docx':'run-2026-12-07T15-44-17-539Z','pptx':'run-2026-12-07T16-02-56-987Z','xlsx':'run-2026-12-07T16-02-56-987Z'}
result={'scope':'Three synthetic supported-class OOXML hosts; no private/user files; GUI screenshots require independent design review','formats':{},'sourceHashes':{},'conflicts':json.loads((BASE/'run-2026-12-07T16-15-26-583Z/current-session-recovery-proof.json').read_text(encoding='utf-8'))}
for fmt,run in chosen.items():
 p=BASE/run;r=json.loads((p/'native-result.json').read_text(encoding='utf-8'));row=next(x for x in r['cases'] if x['format']==fmt);saved=p/f'saved-{fmt}.{fmt}'
 with zipfile.ZipFile(saved) as z:
  crc_ok=z.testzip() is None
  ole={n:hashlib.sha256(z.read(n)).hexdigest() for n in z.namelist() if '/embeddings/' in n and n.endswith('.bin')};text=''.join(z.read(n).decode('utf-8') for n in z.namelist() if n.endswith('.xml'))
 result['formats'][fmt]={'run':run,'candidateSha256':r['candidateSha256'],'sessionId':row['saved']['sessionId'],'signedSaved':row['saved']['saved'],'packageSha256':hashlib.sha256(saved.read_bytes()).hexdigest(),'oleOriginal':row['before']['ole'],'oleSaved':ole,'oleExact':ole==row['before']['ole'],'keyboardMarker':f'STORY180_REAL_INPUT_{fmt.upper()}','keyboardMarkerPresent':f'STORY180_REAL_INPUT_{fmt.upper()}' in text,'reopened':any(c['name']==f'{fmt} saved file reopens' and c['pass'] for c in r['checks']),'crcValid':crc_ok}
for p in json.loads((BASE.parent/'final-source-freeze.json').read_text(encoding='utf-8'))['finalSourceHashes']:
 result['sourceHashes'][p]=hashlib.sha256((ROOT/p).read_bytes()).hexdigest()
result['normalFormatsPassed']=all(x['oleExact'] and x['keyboardMarkerPresent'] and x['reopened'] and x['signedSaved']>0 for x in result['formats'].values())
result['currentSessionFailureRecoveryPassed']=all(x['pass'] for x in result['conflicts']['rows'])
(BASE/'native-acceptance-summary.json').write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n',encoding='utf-8');print(json.dumps({'normalFormatsPassed':result['normalFormatsPassed'],'currentSessionFailureRecoveryPassed':result['currentSessionFailureRecoveryPassed']},indent=2))
