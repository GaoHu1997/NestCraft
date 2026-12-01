"""仅恢复 CR-124 用户指定会话。先一致性备份、副本验证和回退演练，再显式 --apply。
不执行模型／工具，不读取或输出隐藏推理正文，不覆盖原始消息和失败轮。
"""
import argparse,collections,datetime,hashlib,json,pathlib,shutil,sqlite3,subprocess

ROOT=pathlib.Path(r'D:\devlop\NestCraft_portable\data')
DB=ROOT/'db/workbench.db'
SID='sess-9fdd8e7e176c4d90a655295438bd2ec7'
REF='01a230da-fe37-7741-b510-0dfa2e24bbc5'
PROFILE=ROOT/'chat/codex-profiles'/SID
AUDIT='restored-cr124-'+hashlib.sha256(SID.encode()).hexdigest()[:24]
def digest(data): return hashlib.sha256(data).hexdigest()
def serial(obj): return json.dumps(obj,ensure_ascii=False,sort_keys=True,separators=(',',':'))
def ro(path):
 c=sqlite3.connect(path.resolve().as_uri()+'?mode=ro',uri=True,timeout=10);c.row_factory=sqlite3.Row;return c
def one(c,sql,args=()):
 r=c.execute(sql,args).fetchone();assert r is not None,'缺少唯一数据';return dict(r)
def snapshot(c):
 return {'session':one(c,'select * from session where id=?',(SID,)),
         'messages':[dict(r) for r in c.execute('select * from message where sessionId=? order by createdAt,rowid',(SID,))],
         'turns':[dict(r) for r in c.execute('select * from execution_session_turn where sessionId=? order by turnSeq',(SID,))]}
def normalize(p): return p.removeprefix('\\\\?\\').replace('\\','/').rstrip('/').lower()
def safe_native():
 assert PROFILE.resolve().parent== (ROOT/'chat/codex-profiles').resolve()
 # 原生执行会携带本会话 profile 或项目 cwd；只输出布尔值，不输出其他进程命令行。
 command="Get-CimInstance Win32_Process | Where-Object { $_.Name -match '^(codex|claude|grok)(\\.exe)?$' } | Select-Object ProcessId,CommandLine | ConvertTo-Json -Compress"
 raw=subprocess.check_output(['powershell.exe','-NoProfile','-NonInteractive','-Command',command],creationflags=subprocess.CREATE_NO_WINDOW).decode('utf-8',errors='replace')
 processes=json.loads(raw or '[]');processes=processes if isinstance(processes,list) else [processes]
 assert not any(SID in (p.get('CommandLine') or '') or 'tauri-navicat' in (p.get('CommandLine') or '') for p in processes),'目标项目原生CLI仍在运行'
def plan():
 safe_native()
 with ro(DB) as c:
  before=snapshot(c);s=before['session'];turns=before['turns'];msgs=before['messages']
  assert s['runner']=='cli' and s['cliId']=='codex' and s['sessionRole']=='ordinary'
  assert s['nativeThreadRef'] is None and s['nativeConfirmedTurnId'] is None and s['nativeBindingRevision']==0
  assert len(turns)==1 and turns[0]['reasonCode']=='CREATE_FAILED' and turns[0]['outcome']=='archived' and turns[0]['mode']=='create'
  assert len(msgs)==1 and msgs[0]['role']=='user';t=turns[0];user=msgs[0]
  cwd=one(c,'select rootUri from project where id=?',(s['projectId'],))['rootUri']
  version=one(c,"select version from cli_sdk where id='codex' and enabled=1 and installState='installed'")['version']
  provider=one(c,'select disabled,updatedAt from provider where id=?',(s['providerId'],));assert provider['disabled']==0 and provider['updatedAt']<=t['settledAt']
  endpoints=list(c.execute("select baseUrl,createdAt from provider_endpoint where providerId=? and enabled=1 and protocol='openai' order by createdAt",(s['providerId'],)))
  assert len(endpoints)==1 and endpoints[0]['createdAt']<=t['settledAt']
  grant=c.execute('select coalesce(sum(revision),0) from project_library_grant where projectId=?',(s['projectId'],)).fetchone()[0];assert grant==t['grantRevision']
  model=one(c,'select text,imageGen from model where providerId=? and modelId=?',(s['providerId'],s['modelId']));assert model['text'] and not model['imageGen']
  keys=c.execute("select protocol,modelsJson from provider_key where providerId=? and enabled=1",(s['providerId'],)).fetchall()
  assert any(k['protocol'] in ('','Chat','Responses') and (not json.loads(k['modelsJson'] or '[]') or s['modelId'] in json.loads(k['modelsJson'])) for k in keys)
  host=endpoints[0]['baseUrl'].split('://',1)[-1].split('/',1)[0]
  fp=digest(('provider\x1fopenai\x1f'+host+'\x1f'+s['providerId']).encode())[:16]
  key=f"v1|cli=codex|cliVersion={version}|mode=headless|provider={fp}|scope=project:{s['projectId']}"
 with ro(PROFILE/'state_5.sqlite') as c:
  threads=[dict(r) for r in c.execute('select * from threads where archived=0')];assert len(threads)==1;native=threads[0]
  assert native['id']==REF and normalize(native['cwd'])==normalize(cwd) and native['cli_version']==version and native['model']==s['modelId']
  assert native['first_user_message'].strip()==user['content'].strip()
  assert user['createdAt']-2000<=native['created_at_ms']<=t['settledAt']
 rollout=pathlib.Path(native['rollout_path']).resolve();assert rollout.is_relative_to((PROFILE/'sessions').resolve())
 raw=rollout.read_bytes();items=[json.loads(line) for line in raw.decode().splitlines()]
 metas=[r['payload'] for r in items if r['type']=='session_meta'];assert len(metas)==1
 meta=metas[0];assert meta['id']==REF and meta['source']=='exec' and meta['model_provider']=='agent_workbench' and meta['cli_version']==version and normalize(meta['cwd'])==normalize(cwd)
 contexts=[r['payload'] for r in items if r['type']=='turn_context'];assert contexts and all(r['model']==s['modelId'] and normalize(r['cwd'])==normalize(cwd) for r in contexts)
 users=[''.join(b.get('text','') for b in r['payload'].get('content',[])).strip() for r in items if r['type']=='response_item' and r['payload'].get('role')=='user']
 assert sum(u==user['content'].strip() for u in users)==1
 assert all(u==user['content'].strip() or '<environment_context>' in u or u.startswith('# AGENTS.md') for u in users)
 complete=[r['payload'] for r in items if r['type']=='event_msg' and r['payload'].get('type')=='task_complete'];assert len(complete)==1 and complete[0].get('error')
 assert 'invalid_request' in serial(complete[0]['error']);source_hash=digest(raw)
 # dispatch 的临时 config 已被正常清理。与既有受控恢复规则一致，使用未在失败后
 # 修改的供应商、唯一启用端点及原生 model_provider 身份生成兼容键，不声称已读取原始配置。
 rows=[]
 def add(role,content,item_id,at,extra=None):
  rid='msg-cr124-'+digest((SID+'\x1f'+item_id+'\x1f'+role).encode())[:32]
  m={'recovery':'CR-124','sourceHash':source_hash,'sourceItemId':item_id,**(extra or {})}
  rows.append((rid,SID,role,content,serial(m),at))
 with ro(PROFILE/'thread_history_1.sqlite') as c:
  native_turns=[dict(r) for r in c.execute('select * from thread_turns where thread_id=?',(REF,))];assert len(native_turns)==1 and native_turns[0]['status']=='failed'
  for r in c.execute("select item_id,item_json,created_at_ms from thread_items where thread_id=? and item_type in ('agentMessage','commandExecution','mcpToolCall') order by rollout_ordinal",(REF,)):
   v=json.loads(r['item_json']);kind=v['type'];iid=r['item_id'];at=r['created_at_ms'];assert user['createdAt']<=at<=t['settledAt']
   if kind=='agentMessage': add('assistant',v['text'],iid,at)
   elif kind=='commandExecution':
    add('tool_use','shell',iid,at,{'toolId':iid,'input':serial({'command':v['command']})})
    add('tool_result',v.get('aggregatedOutput',''),iid,at,{'toolId':iid,'isError':v.get('status')=='failed' or v.get('exitCode',0)!=0,'exitCode':v.get('exitCode')})
   else:
    assert v['server']=='workbench' and v['tool']=='read_skill' and v['status']=='completed' and v.get('error') is None
    result=v['result'];content='\n'.join(b.get('text',serial(b)) for b in result.get('content',[]))
    if result.get('structuredContent') is not None:content+='\n'+serial(result['structuredContent'])
    add('tool_use',f"mcp__{v['server']}__{v['tool']}",iid,at,{'toolId':iid,'input':serial(v['arguments'])})
    add('tool_result',content.strip(),iid,at,{'toolId':iid,'isError':False})
 add('system','模型服务拒绝了本次请求，请检查模型配置后重试。','failure',t['settledAt'],{'kind':'turnFailure','isError':True,'turnId':t['id']})
 assert collections.Counter(r[2] for r in rows)=={'assistant':2,'tool_use':2,'tool_result':2,'system':1}
 return {'before':before,'beforeHash':digest(serial(before).encode()),'rows':rows,'sourceHash':source_hash,'rollout':str(rollout),'key':key,'grant':grant,'audit':AUDIT,'at':int(datetime.datetime.now().timestamp()*1000)}
def apply(c,p):
 c.execute('BEGIN IMMEDIATE')
 try:
  if c.execute('select 1 from execution_session_turn where id=?',(AUDIT,)).fetchone():
   assert all(c.execute('select role,content,metaJson,createdAt from message where id=?',(r[0],)).fetchone()==tuple(r[2:]) for r in p['rows'])
   c.rollback();return 0
  assert digest(serial(snapshot(c)).encode())==p['beforeHash'],'目标数据发生变化，拒绝写入'
  assert c.execute('select coalesce(sum(revision),0) from project_library_grant where projectId=?',(p['before']['session']['projectId'],)).fetchone()[0]==p['grant']
  c.executemany('insert into message(id,sessionId,role,content,metaJson,createdAt) values(?,?,?,?,?,?)',p['rows'])
  n=c.execute('update session set nativeThreadRef=?,nativeCompatibilityKey=?,nativeGrantRevision=?,nativeBindingRevision=1,nativeConfirmedTurnId=? where id=? and nativeBindingRevision=0 and nativeThreadRef is null',(REF,p['key'],p['grant'],AUDIT,SID)).rowcount;assert n==1
  c.execute("insert into execution_session_turn(id,sessionId,turnSeq,mode,outcome,reasonCode,refFingerprint,expectedBindingRevision,grantRevision,createdAt,settledAt) values(?,?,2,'resume','archived','LOCAL_THREAD_VERIFIED',?,0,?,?,?)",(AUDIT,SID,digest(REF.encode())[:16],p['grant'],p['at'],p['at']))
  c.commit();return len(p['rows'])
 except: c.rollback();raise
def rollback_copy(c,p):
 c.execute('BEGIN IMMEDIATE')
 current=snapshot(c);s=current['session']
 assert s['nativeBindingRevision']==1 and s['nativeConfirmedTurnId']==AUDIT and s['nativeThreadRef']==REF,'绑定已变化，拒绝回退'
 expected_session={**p['before']['session'],'nativeThreadRef':REF,'nativeCompatibilityKey':p['key'],'nativeGrantRevision':p['grant'],'nativeBindingRevision':1,'nativeConfirmedTurnId':AUDIT}
 assert s==expected_session,'会话其他字段已变化，拒绝回退'
 assert len(current['turns'])==2 and current['turns'][-1]['id']==AUDIT,'已有后续轮次，拒绝回退'
 assert current['turns'][0]==p['before']['turns'][0],'原始失败轮已变化，拒绝回退'
 assert {m['id'] for m in current['messages']}=={m['id'] for m in p['before']['messages']}|{r[0] for r in p['rows']},'历史已变化，拒绝回退'
 for r in p['rows']:
  found=c.execute('select role,content,metaJson,createdAt from message where id=?',(r[0],)).fetchone()
  assert found and tuple(found)==tuple(r[2:]),'恢复记录已变化，拒绝回退'
 assert [r for r in current['messages'] if r['id'] not in {x[0] for x in p['rows']}]==p['before']['messages'],'原始消息已变化，拒绝回退'
 c.executemany('delete from message where id=?',[(r[0],) for r in p['rows']]);c.execute('delete from execution_session_turn where id=?',(AUDIT,))
 prior=p['before']['session']
 c.execute('update session set nativeThreadRef=?,nativeCompatibilityKey=?,nativeGrantRevision=?,nativeBindingRevision=?,nativeConfirmedTurnId=? where id=?',tuple(prior[k] for k in ['nativeThreadRef','nativeCompatibilityKey','nativeGrantRevision','nativeBindingRevision','nativeConfirmedTurnId'])+(SID,));c.commit()
 assert digest(serial(snapshot(c)).encode())==p['beforeHash']
def backup_db(src,dst):
 with ro(src) as source,sqlite3.connect(dst) as target:source.backup(target);assert target.execute('pragma integrity_check').fetchone()[0]=='ok'
def main():
 a=argparse.ArgumentParser();a.add_argument('--apply',action='store_true');a.add_argument('--rollback',action='store_true');a.add_argument('--backup',type=pathlib.Path);args=a.parse_args()
 assert not (args.apply and args.rollback)
 if args.rollback:
  assert args.backup and args.backup.resolve().parent==pathlib.Path(r'D:\devlop\NestCraft_backups').resolve()
  p=json.loads((args.backup/'plan.json').read_text(encoding='utf-8'));safe_native()
  with sqlite3.connect(DB,timeout=10) as c:c.row_factory=sqlite3.Row;rollback_copy(c,p)
  print(serial({'sessionId':SID,'rollback':True,'removedOnlyRecoveryIds':True}))
 elif not args.apply:
  p=plan();base=pathlib.Path(r'D:\devlop\NestCraft_backups')/('cr124-'+datetime.datetime.now().strftime('%Y%m%d-%H%M%S'));base.mkdir(parents=True,exist_ok=False)
  backup_db(DB,base/'workbench.db');backup_db(PROFILE/'state_5.sqlite',base/'state_5.sqlite');backup_db(PROFILE/'thread_history_1.sqlite',base/'thread_history_1.sqlite');shutil.copy2(p['rollout'],base/'rollout.jsonl')
  (base/'plan.json').write_text(serial(p),encoding='utf-8')
  test=base/'verification.db';shutil.copy2(base/'workbench.db',test)
  with sqlite3.connect(test) as c:
   c.row_factory=sqlite3.Row
   # sqlite Row 与 tuple 比较需统一，仅快照用 Row；执行中切换工厂。
   assert apply(c,p)==7;c.row_factory=None;assert apply(c,p)==0;c.row_factory=sqlite3.Row;rollback_copy(c,p)
   c.execute("update session set draft='concurrent edit' where id=?",(SID,));c.commit()
   try:apply(c,p);raise RuntimeError('并发改动未拒绝')
   except AssertionError as e:assert '目标数据发生变化' in str(e)
  result={'backup':str(base),'sessionId':SID,'adds':dict(collections.Counter(r[2] for r in p['rows'])),'sourceHash':p['sourceHash'],'checks':['SQLite一致性备份','唯一线程/项目/版本/模型/首条输入/时间','未修改供应商/唯一端点/授权版本','副本恢复7条','重复执行零新增','精确回退','并发修改拒绝'],'limitation':'原生临时config已清理；兼容键按既有恢复规则由未修改的注册配置计算','applied':False}
  (base/'preview.json').write_text(json.dumps(result,ensure_ascii=False,indent=2),encoding='utf-8');print(json.dumps(result,ensure_ascii=False))
 else:
  assert args.backup and args.backup.resolve().parent==pathlib.Path(r'D:\devlop\NestCraft_backups').resolve()
  p=json.loads((args.backup/'plan.json').read_text(encoding='utf-8'));safe_native()
  with ro(DB) as c:already=bool(c.execute('select 1 from execution_session_turn where id=?',(AUDIT,)).fetchone())
  if not already:
   fresh=plan();assert fresh['beforeHash']==p['beforeHash'] and fresh['sourceHash']==p['sourceHash'] and fresh['key']==p['key']
  with sqlite3.connect(DB,timeout=10) as c:
   c.row_factory=None if already else sqlite3.Row;n=apply(c,p);assert c.execute('pragma integrity_check').fetchone()[0]=='ok'
  result={'sessionId':SID,'inserted':n,'bindingVerified':True,'originalFailureRetained':True,'backup':str(args.backup),'rollbackMessageIds':[r[0] for r in p['rows']],'auditId':AUDIT}
  (args.backup/'applied.json').write_text(json.dumps(result,ensure_ascii=False,indent=2),encoding='utf-8');print(json.dumps(result,ensure_ascii=False))
if __name__=='__main__':main()
