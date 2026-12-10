from pathlib import Path
import json,re,hashlib,subprocess
root=Path(__file__).resolve().parents[1];e=root/'docs/Test/cr142-feat045'
record=json.loads((e/'rust-frozen-host.json').read_text(encoding='utf-8'));log=(e/'rust-frozen-host.log').read_text(encoding='utf-8');m=re.search(r'test result: ok\. (\d+) passed; (\d+) failed; (\d+) ignored;',log)
assert record['exitCode']==0 and m and tuple(map(int,m.groups()))==(30,0,0)
assert all(r['equal']for r in record['productionStillEqual'])
record['testResult']={'passed':30,'failed':0,'ignored':0,'filteredOut':1943,'productionModuleTests':18,'existingModuleTests':12,'executionSeconds':1.57,'compileDuration':'12m32s'}
exe=root/'docs/tmp/cr142-cards-target/debug/deps/agent_workbench_lib-68deeca7bdc928eb.exe';record['testExecutable']={'path':str(exe),'sha256':hashlib.sha256(exe.read_bytes()).hexdigest()};(e/'rust-frozen-host.json').write_text(json.dumps(record,ensure_ascii=False,indent=2),encoding='utf-8')
p=root/'docs/Test/REPORT-CR142-FEAT045-自动卡片验证.md';s=p.read_text(encoding='utf-8');s=s.replace('状态：验证中，未用户验收／未发布','状态：定向技术验证通过，完整集成及用户验收未完成／未发布')
s=s.replace('生产模块新增17项回归','生产模块新增18项回归（含Windows CRLF权威文件）')
s=s.replace('**当前冻结宿主','当前冻结宿主').replace('通过。**当前冻结宿主','通过。当前冻结宿主')
s=s.replace('当前17项','当前18项')
s=s.replace('`c1c8dc1df30ed8cca6ccdad16fbd0dab10bb78ace592340e44fba2d628591253`','`90bc25e70dd1a9c6a0cc58bf0fd4888caed4de6b93030d1dfdd092d47e8be688`')
s=s.replace('相同独立target增量复跑已启动，仍30项原断言，最终绿测待补；29/1原日志和指纹已保留历史。','相同独立target增量复跑已实际结束：**30通过、0失败、0忽略，exit 0**；编译12m32s，测试执行1.57s，完成于2026-12-07 21:55:02+08:00。原29/1及更早21/8日志与指纹均保留历史。结束后五个生产源文件 `productionStillEqual` 全为true，当前源与实际测试输入逐字相同。测试exe SHA见JSON，不把临时宿主验证说成整仓集成通过。')
a=s.index('## AC状态（截至本报告写入）');b=s.index('## 剩余项',a)
s=s[:a]+'''## AC状态（最终本Feature定向范围）

|AC-STORY-179|结果|证据与限制|
|---|---|---|
|01 自动生成六类星点|规则生产逻辑与组件通过，原生未验|30项含四格式选取与真实快照reader；四格式parser实样端到端未验|
|02 右侧详情与镜头宽度|通过本组件范围|59项鼠标／键盘／关闭与信息检查，成对详情图；全页原生未验|
|03 首屏不阻塞、进度秒数|通过组件，原生未验|真实API+Channel合成宿主延迟夹具；生产命令spawn_blocking|
|04 增量、零候选与去重|通过定向生产回归|规则版本／单文档变更／零候选指纹／owner来源合并与重建均通过|
|05 单轮50篇与余量|通过定向生产与组件|后端clamp50，117篇50/50/17三轮无饥饿；前端无while|
|06 取消、失败隔离与质量|通过定向生产与组件|篇边界／提交前取消，文件补偿，单篇失败不饿死后页，质量持久失败明细|
|07 源改删与重定位|通过定向生产回归|移动／多命中／多锚聚合／源删除／真实snapshot磁盘变更／owner正文保持|
|08 自动无模型外发|通过本地定向路径|自动函数无模型调用；30项无需模型配置；真实外网抓包未执行|
|09 模型手动候选|通过定向生产与组件|SQL图检索过滤、自动不接受、组件保留手动审阅接受|
|10 未授权零泄露|通过定向生产与组件|首权限拒绝无进度回调，处理一篇后撤权终止；拒绝组件无图/进度|
|11 切页取消与无半写|通过定向生产与组件|退出AbortSignal请求取消，确认后结算；原子文件／CAS补偿／CRLF与重建通过|
|UI-SCROLL-001|详情组件范围通过，原生未验|四组合动态成对图与59项实际滚动，动态其他管理层尚未完整图审|

''' +s[b:]
s=s.replace('- 生产Rust当前源码实际定向执行、真实snapshot reader四格式用例、统一集成构建；完成后更新本报告。','- 当前生产卡片及真实snapshot reader定向回归已完成；完整主工作树集成检查仍因并行SSH接口缺失失败，由lead保留集成日志，不将临时chat消歧的隔离宿主成功冒称全仓成功。')
s+='''
## 最终可审阅差异与版本

- [源码差异](cr142-feat045/source-changes.patch)／[新增生产回归](cr142-feat045/new-production-tests.patch)。差异包含接手时同Feature半成品，保护其他会话所有未提交内容。
- 最终生产卡片SHA256 `90bc25e70dd1a9c6a0cc58bf0fd4888caed4de6b93030d1dfdd092d47e8be688`；子测试 `029442f861345f47e2256b77b3598b01314ed83e84e9ab5c5e62b025e3ef3f6b`。其余源码／设计指纹见 [final-source-freeze.json](cr142-feat045/final-source-freeze.json)。
- 仅本Feature源码与专属文档／测试变更；没有lib注册改动，没有提交／发布／部署／真实库迁移。最终源码冻结后未继续扩功能。
'''
p.write_text(s,encoding='utf-8')
p=root/'docs/LLD/WP-CR142-FEAT045-自动卡片.md';s=p.read_text(encoding='utf-8').replace('当前尚未执行视觉验证，不能签一致。','详情／底部通知与700ms动态已完成同环境成对证据，完整图谱及原生整页未签一致。').replace('主代理统一构建并运行当前生产用例，本子会话不跑全仓cargo争锁；旧exe红测保留独立证据，不当作当前源版本。','主仓集成受并行接口阻塞后，经lead授权采用冻结临时宿主及独立target；卡片／snapshot五源逐SHA一致，仅临时chat字符串消歧和Cargo rlib。最终30/0/0 exit0、productionStillEqual五项全true，结果与旧红测历史见专属报告。')
s+='\n## 最终验证结算\n\n2026-12-07：生产模块30项（18新增+12既有）全通过，真实组件59项全通过、0页面异常；最终TypeScript与diff --check exit0。完整集成／原生WebView2／真实库与万卡性能未验，用户验收未完成。见[最终报告](../Test/REPORT-CR142-FEAT045-自动卡片验证.md)。\n';p.write_text(s,encoding='utf-8')
paths=['src-tauri/src/commands/kb_cards.rs','src-tauri/src/commands/kb_cards_cr142_tests.rs','src/api/knowledge-cards.ts','src/modules/knowledge/CardGraph.tsx','src/modules/knowledge/card-graph.css','docs/UI/knowledge-cards-cr142/index.html']
(e/'final-source-freeze.json').write_text(json.dumps({'at':record['completedAt'],'files':[{'path':p,'sha256':hashlib.sha256((root/p).read_bytes()).hexdigest()}for p in paths],'rust':record['testResult'],'browser':{'passed':59,'failed':0,'errors':0},'integration':'not passed: unrelated concurrent SSH interface compilation errors; native UI/end-to-end not executed'},ensure_ascii=False,indent=2),encoding='utf-8')
with(e/'source-changes.patch').open('w',encoding='utf-8')as out:subprocess.run(['git','diff','--','src-tauri/src/commands/kb_cards.rs','src/api/knowledge-cards.ts','src/modules/knowledge/CardGraph.tsx','src/modules/knowledge/card-graph.css'],cwd=root,stdout=out,check=True)
with(e/'new-production-tests.patch').open('w',encoding='utf-8')as out:subprocess.run(['git','diff','--no-index','--','/dev/null','src-tauri/src/commands/kb_cards_cr142_tests.rs'],cwd=root,stdout=out)
print(json.dumps({'rust':record['testResult'],'exitCode':record['exitCode'],'productionStillEqual':record['productionStillEqual']},ensure_ascii=False))
