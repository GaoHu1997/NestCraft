import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
const require = createRequire(import.meta.url);
const { chromium } = require('C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright');
const evidence = path.resolve('docs/Test/screenshots/cr228-design');
fs.mkdirSync(evidence, { recursive: true });
const browser = await chromium.launch({ channel:'msedge', headless:true, ignoreDefaultArgs:['--hide-scrollbars'] });
const ctx = await browser.newContext({ viewport:{width:1440,height:900}, locale:'zh-CN' });
const page = await ctx.newPage();
const checks=[],errors=[];
page.on('pageerror',e=>errors.push(e.message));
page.on('dialog',async d=>d.accept());
const check=(name,pass,detail='')=>{checks.push({name,pass,detail});console.log(`${pass?'通过':'失败'}：${name}${pass?'':' '+detail}`);};
async function go(scene='templates',extra={}){const u=new URL(pathToFileURL(path.resolve('docs/UI/仿真原型UI.html')));for(const [k,v] of Object.entries({design:'orchestration',fresh:'1',scene,...extra}))u.searchParams.set(k,v);await page.goto(u.href);await page.waitForFunction(()=>window.CR143);await page.waitForTimeout(120);}
const state=()=>page.evaluate(()=>CR143.getState());
const shot=name=>page.screenshot({path:path.join(evidence,name+'.png')});
async function node(id){await page.locator(`[data-node="${id}"]`).scrollIntoViewIfNeeded();await page.locator(`[data-node="${id}"]`).click();}
async function closeDrawer(){await page.locator('.drawer-foot [data-action="close-drawer"]').click();}
try{
for(const [scene,label] of [['template-loading','正在读取模板流程'],['template-load-error','读取失败'],['template-no-permission','无权管理'],['template-saving','正在保存完整流程'],['template-recovered','已恢复当前应用会话']]){await go(scene);check('P '+scene,(await page.locator('#app').innerText()).includes(label));await shot('00-'+scene);}
await go('template-result',{deliverableFixture:'database'});check('P 数据模型使用库内定位',(await page.locator('.result-manifest').innerText()).includes('应用模型库 → 当前项目 → 订单（orders）'));await shot('00-database-result');
await go('template-result',{deliverableFixture:'long'});check('P 长清单12项完整可滚动',await page.locator('[data-manifest-item]').count()===12);await page.locator('.drawer-body').evaluate(e=>e.scrollTop=e.scrollHeight);await shot('00-long-result');
await go();
const original=await state();
check('A01 模板菜单常显继承CR227',await page.locator('.tpl-more').first().evaluate(e=>getComputedStyle(e).opacity==='1'));
await page.locator('[data-tpl-menu="builtin-refactor"]').click();await page.locator('[data-tpl-edit="builtin-refactor"]').click();
check('A02 编辑直接进入完整流程画布而非元数据弹窗',await page.locator('.template-flow-main #graph [data-node]').count()===9&&!await page.locator('#modal').evaluate(e=>e.open));
check('A03 无运行记录运行与启用定时操作',await page.locator('.template-flow-main [data-action="run"],.template-flow-main [data-action="stop"],.template-flow-main [data-view="run"]').count()===0);
check('A04 设置默认折叠且编辑范围锁定',await page.locator('.tpl-flow-settings').evaluate(e=>!e.open)&&await page.locator('#flowTemplateScope').isDisabled());
check('A05 全局持续显示共享影响',await page.locator('#templateFlowGlobalWarning').isVisible());
await shot('01-template-editor-light');
await node('report');
check('A06 配置原提示词CLI模型输入输出与最终交付物',await page.locator('[data-field="prompt"]').count()===1&&await page.locator('[data-field="cli"]').count()===1&&await page.locator('[data-field="output"]').count()===1&&await page.locator('.deliverable-editor').count()===1);
await page.locator('[data-field="prompt"]').fill('调整后的报告提示词，仍仅只读分析。');
await page.locator('[aria-label="产物名称 1"]').fill('重大问题分析报告');
await page.locator('[aria-label="目标位置 1"]').fill('本次运行 → 重构设计输入报告 → 输出结果');
check('A07 修改只进入草稿不污染模板任务历史',JSON.stringify((await state()).templates)===JSON.stringify(original.templates)&&JSON.stringify((await state()).tasks)===JSON.stringify(original.tasks));
await page.locator('[data-action="add-deliverable"]').click();
await page.locator('[aria-label="产物名称 2"]').fill('设计约束清单');await page.locator('[aria-label="产物类型 2"]').fill('文档');await page.locator('[aria-label="存放方式 2"]').selectOption('file');await page.locator('[aria-label="目标位置 2"]').fill('docs/reports/design-constraints.md');
await shot('02-output-config');await closeDrawer();await node('end');
check('A08 结果节点逐项列出两项产物名称来源位置',await page.locator('[data-manifest-item]').count()===2&&(await page.locator('.result-manifest').innerText()).includes('docs/reports/design-constraints.md'));
check('A09 设计态不冒充已生成',!(await page.locator('.result-manifest').innerText()).includes('已生成（演示）')&&(await page.locator('.result-manifest').innerText()).includes('尚未运行'));
await shot('03-result-manifest');await closeDrawer();
await page.locator('[data-action="commit-template-flow"]').click();
const saved=await state();const savedTpl=saved.templates.global.find(t=>t.id==='builtin-refactor');
check('A10 显式保存完整流程且任务不回写',savedTpl.nodes.find(n=>n.id==='report').prompt.includes('调整后')&&savedTpl.nodes.find(n=>n.id==='report').deliverables.length===2&&JSON.stringify(saved.tasks)===JSON.stringify(original.tasks));
await page.locator('[data-tpl-menu="builtin-refactor"]').click();await page.locator('[data-tpl-copy="builtin-refactor"]').click();
const copyBefore=await state();
check('B01 复制先建独立草稿无新增模板ID',copyBefore.templates.global.length===saved.templates.global.length&&copyBefore.templates.project.length===saved.templates.project.length&&copyBefore.state.templateEditor.scope==='project');
await node('report');await page.locator('[data-field="prompt"]').fill('副本流程提示词');await closeDrawer();
await page.locator('.insert').first().click();await page.locator('[data-add-kind="execution"]').click();
const addedId=(await state()).state.node;
await page.locator('[data-field="title"]').fill('副本专用步骤');await closeDrawer();
check('B02 副本可插入业务节点与连线', (await state()).state.templateEditor.flow.nodes.length===10);
await page.locator('[data-action="commit-template-flow"]').click();
const copied=await state(),record=copied.templates.project.find(t=>t.name.endsWith('· 副本'));
check('B03 保存副本生成新ID且节点连线与提示词独立',!!record&&record.id!=='builtin-refactor'&&record.nodes.length===10&&record.nodes.some(n=>n.id===addedId)&&copied.templates.global.find(t=>t.id==='builtin-refactor').nodes.length===9);
await page.locator(`[data-tpl-menu="${record.id}"]`).click();await page.locator(`[data-tpl-edit="${record.id}"]`).click();await node(addedId);await page.locator('[data-action="delete-node"]').click();
check('B04 可删除业务节点且源模板未变',(await state()).state.templateEditor.flow.nodes.length===9&&(await state()).templates.project.find(t=>t.id===record.id).nodes.length===10);
await page.locator('[data-action="leave-template-flow"]').first().click();
check('B05 取消未保存编辑有放弃确认',await page.locator('#modalTitle').innerText()==='放弃未保存的流程修改？');
await page.locator('#modal [data-action="close-modal"]').first().click();check('B06 继续编辑保留工作草稿',await page.locator('.template-flow-main').count()===1);
await page.locator('[data-action="leave-template-flow"]').first().click();await page.locator('[data-action="discard-template-flow"]').click();
check('B07 放弃不改已保存模板',(await state()).templates.project.find(t=>t.id===record.id).nodes.length===10);
await go('template-copy');await page.locator('[data-action="leave-template-flow"]').first().click();check('B08 未改预填副本也确认放弃',await page.locator('#modal').evaluate(e=>e.open));await page.locator('[data-action="discard-template-flow"]').click();
await go('template-save-error');await node('report');await page.locator('[data-field="prompt"]').fill('保存失败仍保留的报告内容');await closeDrawer();await page.locator('[data-action="commit-template-flow"]').click();
check('C01 保存失败不清空草稿不报成功',await page.locator('#templateFlowStatus').getAttribute('role')==='alert'&&(await state()).state.templateEditor.flow.nodes.find(n=>n.id==='report').prompt.includes('仍保留'));
await shot('04-save-error');
await go('template-result-missing');check('C02 缺位置保留产物行并标未提供',(await page.locator('.result-manifest').innerText()).includes('位置未提供')&&await page.locator('[data-manifest-item]').count()===1);await closeDrawer();await page.locator('[data-action="commit-template-flow"]').click();check('C03 缺交付位置阻止保存',(await page.locator('#templateFlowStatus').innerText()).includes('目标位置'));
await node('report');await page.locator('[aria-label="存放方式 1"]').selectOption('file');await page.locator('[aria-label="目标位置 1"]').fill('../private/report.md');await closeDrawer();await page.locator('[data-action="commit-template-flow"]').click();check('C04 越界位置不被接受',(await page.locator('#templateFlowStatus').innerText()).includes('越界'));
for(const position of [' C:/Users/demo/report.md',' ../outside/report.md']){await node('report');await page.locator('[aria-label="目标位置 1"]').fill(position);await closeDrawer();await page.locator('[data-action="commit-template-flow"]').click();check('C04b 带前导空白的越界或绝对位置不被接受',(await page.locator('#templateFlowStatus').innerText()).includes('越界'));}
await go('template-edit');await node('report');await page.locator('summary').filter({hasText:'节点依赖与并行'}).click();await page.locator('#dependencies').selectOption([]);await closeDrawer();await page.locator('[data-action="commit-template-flow"]').click();check('C04c 断链流程保存被阻止且草稿保留',(await page.locator('#templateFlowStatus').innerText()).includes('尚未连接')&&!!(await state()).state.templateEditor);
await go('template-result-empty');check('C05 无产物显示明确空态',(await page.locator('.result-manifest').innerText()).includes('暂无最终交付物'));
await go('run-result-generated');check('D01 运行结果按合成回执列实际位置',(await page.locator('.result-manifest').innerText()).includes('已生成（演示）')&&(await page.locator('.result-manifest').innerText()).includes('实际位置'));await shot('05-run-result-generated');
await go('run-result-missing');check('D02 缺回执显示待核实不推定生成',(await page.locator('.result-manifest').innerText()).includes('待核实／无回执')&&!(await page.locator('.result-manifest').innerText()).includes('已生成（演示）'));
await page.locator('[data-deliverable-source="report"]').click();check('D02b 定位报告节点不按节点成功伪造产物',await page.locator('.popover-body .file-card').count()===0&&(await page.locator('.result-manifest').innerText()).includes('待核实／无回执'));
for(const [receipt,label] of [['failed','生成失败'],['missing','未生成'],['not-applicable','不适用']]){await go('run-result-generated',{receipt});check(`D03 运行回执${label}独立表达`,(await page.locator('.result-manifest').innerText()).includes(label));}
await go('run-result-generated',{manifestState:'loading'});check('D04 读取中不伪装空产物',(await page.locator('.result-manifest').innerText()).includes('正在读取'));
await go('run-result-generated',{manifestState:'error'});check('D05 读取失败保留清单与重试',await page.locator('[data-manifest-item]').count()===1&&(await page.locator('.result-manifest').innerText()).includes('生成状态未知'));await shot('05b-manifest-read-error');await page.locator('[data-action="retry-result-manifest"]').click();check('D06 读取失败可重试合成回执',(await page.locator('.result-manifest').innerText()).includes('已生成（演示）'));
await go('template-copy');await node('report');await page.locator('[aria-label="交付属性 1"]').selectOption('internal');await closeDrawer();await node('end');check('D07 内部中间产物不冒充最终交付',await page.locator('[data-manifest-item]').count()===0&&await page.locator('.intermediate-manifest').count()===1);
for(const theme of ['light','dark'])for(const [width,height] of [[1440,900],[1100,700],[390,844]]){
 await page.setViewportSize({width,height});await go('template-result',{theme});
 const overflow=await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth);check(`E ${theme} ${width} 主体无横向溢出`,!overflow);await shot(`06-result-${theme}-${width}`);
}
await page.setViewportSize({width:1100,height:700});await go('template-edit');await node('report');
const sc='.drawer-body';await page.waitForTimeout(850);await shot('07a-scroll-initial');
const metrics=()=>page.locator(sc).evaluate(e=>({active:e.classList.contains('scrollbar-active'),width:e.clientWidth,top:e.scrollTop,scrollbar:getComputedStyle(e).scrollbarColor}));
const initial=await metrics();check('F01 抽屉初始滚动条隐藏',!initial.active);
await page.locator(sc).hover();await page.waitForTimeout(80);check('F02 悬停不唤醒',!(await metrics()).active);
await page.locator(sc).evaluate(e=>e.scrollTop+=280);await page.waitForTimeout(70);check('F03 实际滚动后目标滑块显示',(await metrics()).active);await shot('07-scroll-active');
check('F04 子抽屉滚动不唤醒画布',!await page.locator('.graph-scroll').evaluate(e=>e.classList.contains('scrollbar-active')));
await page.waitForTimeout(400);await page.locator(sc).evaluate(e=>e.scrollTop+=100);await page.waitForTimeout(400);check('F05 连续滚动续时',(await metrics()).active);
await shot('07b-scroll-continuous');await page.waitForTimeout(450);check('F06 停止700ms后隐藏且宽度不变',!(await metrics()).active&&(await metrics()).width===initial.width);await shot('08-scroll-idle');
await page.locator('[data-field="prompt"]').fill('保持光标与选区的提示词\n'.repeat(50));await page.locator('[data-field="prompt"]').evaluate(e=>{e.focus();e.setSelectionRange(3,8);e.scrollTop=80;});await page.waitForTimeout(80);check('F07 原生输入滚动保持文本光标选区',await page.locator('[data-field="prompt"]').evaluate(e=>e.selectionStart===3&&e.selectionEnd===8&&e.value.includes('保持光标')));
await page.waitForTimeout(800);check('F08 输入滚动停止后隐藏',!await page.locator('[data-field="prompt"]').evaluate(e=>e.classList.contains('scrollbar-active')));
await closeDrawer();await page.waitForTimeout(850);await page.locator('.graph-scroll').evaluate(e=>e.scrollTop+=120);await page.waitForTimeout(70);check('F09 模板画布实际滚动显示',await page.locator('.graph-scroll').evaluate(e=>e.classList.contains('scrollbar-active')));await shot('09-canvas-scroll-active');await page.waitForTimeout(800);check('F10 模板画布停止隐藏',!await page.locator('.graph-scroll').evaluate(e=>e.classList.contains('scrollbar-active')));await shot('10-canvas-scroll-idle');
check('G01 页面无脚本异常',errors.length===0,errors.join(';'));
}finally{
 const hashes=Object.fromEntries(['app.js','index.html','cr228.js','cr228.css'].map(f=>[f,crypto.createHash('sha256').update(fs.readFileSync(path.join('docs/UI/orchestration-cr143',f))).digest('hex')]));
 const result={at:new Date().toISOString(),checks,errors,hashes,passed:checks.filter(x=>x.pass).length,failed:checks.filter(x=>!x.pass).length};
 fs.writeFileSync(path.join(evidence,'results.json'),JSON.stringify(result,null,2));
 await browser.close();console.log(JSON.stringify({passed:result.passed,failed:result.failed,errors}));
}
if(checks.some(x=>!x.pass)||errors.length)process.exitCode=1;
