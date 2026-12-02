/* CR-109：仅设计演示。固定合成夹具；无原件读取、转换、后台预处理或持久缓存实现。 */
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const formats = {
    word: { name:'NestCraft-产品白皮书.docx', mark:'W', color:'var(--fic-word)', pages:6, type:'Word 文档' },
    pdf: { name:'NestCraft-产品说明.pdf', mark:'P', color:'var(--fic-pdf)', pages:8, type:'PDF 文档' },
    ppt: { name:'NestCraft-产品介绍.pptx', mark:'P', color:'var(--fic-slides)', pages:5, type:'PowerPoint 演示文稿' },
    excel: { name:'NestCraft-需求清单.xlsx', mark:'X', color:'var(--fic-sheet)', pages:1, type:'Excel 工作簿' },
    csv: { name:'NestCraft-验收清单.csv', mark:'C', color:'var(--fic-sheet)', pages:1, type:'CSV 表格' }
  };
  let format = 'word', phase = 'ready', page = 1, sheet = 0, showInfo = false;
  let noticeTimer;
  const isTable = () => format === 'excel' || format === 'csv';
  const narrow = () => matchMedia('(max-width:700px)').matches || document.body.classList.contains('sim-narrow');
  function panel(which, opened, focusBack = false) {
    const files = which === 'files';
    const toggle = $(files ? 'toggle-files' : 'toggle-navigation');
    $(which).hidden = !opened;
    toggle.setAttribute('aria-expanded', String(opened));
    toggle.setAttribute('aria-label', `${opened ? '收起' : '展开'}${files ? '知识文件树' : '页面导航与文件信息'}`);
    toggle.title = toggle.getAttribute('aria-label');
    if (opened && narrow()) panel(files ? 'navigation' : 'files', false);
    if (focusBack) toggle.focus();
  }
  function announce(message) {
    clearTimeout(noticeTimer); $('notice').textContent = message; $('notice').hidden = false;
    noticeTimer = setTimeout(() => { $('notice').hidden = true; }, 5000);
  }
  function button(text, action, className = '') {
    const el = document.createElement('button'); el.type = 'button'; el.textContent = text; el.className = className; el.onclick = action; return el;
  }
  function choose(key) {
    format = key; page = 1; sheet = 0; showInfo = false;
    $('review-format').value = key;
    if (narrow()) panel('files', false);
    render();
  }
  for (const [key, fixture] of Object.entries(formats)) {
    const el = button('', () => choose(key), 'file-row'); el.dataset.format = key;
    const mark = document.createElement('span'); mark.className = 'type-symbol'; mark.style.color = fixture.color; mark.textContent = fixture.mark;
    const name = document.createElement('span'); name.textContent = fixture.name;
    el.append(mark, name); $('file-list').append(el);
  }
  for (let i = 1; i <= 36; i++) {
    const el = button(`阅读样例 ${String(i).padStart(2,'0')}.pdf`, () => choose('pdf'), 'file-row'); $('fixture-list').append(el);
  }
  function navigation() {
    const body = $('navigation-body'); body.replaceChildren();
    $('navigation-title').textContent = showInfo ? '文件信息' : isTable() ? '工作表' : format === 'ppt' ? '幻灯片' : '页面导航';
    if (showInfo) {
      const dl = document.createElement('dl'); dl.className = 'file-info';
      for (const [key, value] of [['文件名',formats[format].name],['位置',`01-产品与定位/${formats[format].name}`],['类型',formats[format].type],['查看方式','只读'],['样例来源','CR-109 合成设计夹具；不是用户原件']]) {
        const dt=document.createElement('dt'), dd=document.createElement('dd'); dt.textContent=key; dd.textContent=value; dl.append(dt,dd);
      }
      body.append(dl); return;
    }
    if (phase !== 'ready') { const p = document.createElement('p'); p.className='file-info'; p.textContent='预览就绪后显示导航。'; body.append(p); return; }
    const names = isTable() ? (format === 'excel' ? ['需求清单','版本计划','验收记录'] : ['验收清单']) : Array.from({length:formats[format].pages},(_,i)=>format==='ppt'?`幻灯片 ${i+1}`:`第 ${i+1} 页`);
    names.forEach((name,i)=> { const el=button(name,()=>{ if(isTable()) sheet=i; else page=i+1; render(); }); el.setAttribute('aria-current',i===(isTable()?sheet:page-1)?'page':'false'); body.append(el); });
  }
  function table() {
    const table=document.createElement('table'); table.className='spreadsheet'; table.setAttribute('aria-label',format==='csv'?'CSV 只读数据':'工作表只读数据');
    const thead=table.createTHead(), tr=thead.insertRow();
    ['','编号','事项','所属范围','优先级','负责人','当前阶段','计划版本','说明'].forEach(text=>{const th=document.createElement('th'); th.scope='col'; th.textContent=text;tr.append(th);});
    const body=table.createTBody();
    const topics=sheet===1?['阅读器准备','预览持久复用','窗口恢复']:sheet===2?['正常打开','重新打开','重启后打开']:['Word 文档阅读','PDF 分页查看','演示文稿翻页','工作表切换','CSV 数据查看'];
    for(let i=1;i<=90;i++) {
      const row=body.insertRow();
      const cells=[String(i),`DEMO-${String(i).padStart(3,'0')}`,topics[(i-1)%topics.length],'知识库','P0','演示用户','设计评审',`V${sheet+1}.0`,'合成夹具，仅用于查看；不执行公式'];
      if(format==='csv' && i===3) cells[2]='包含逗号，及换行\n的字段';
      cells.forEach((value,col)=>{const td=col===0?document.createElement('th'):document.createElement('td');if(col===0)td.scope='row';td.textContent=value;if(col>0){td.tabIndex=0;if(col===1)td.className='numeric';}row.append(td);});
    }
    $('content').append(table);
    const tabs=$('sheet-tabs'); tabs.replaceChildren(); tabs.hidden=false;
    const sheets=format==='excel'?['需求清单','版本计划','验收记录']:['验收清单'];
    sheets.forEach((name,i)=>{const el=button(name,()=>{sheet=i;render();});el.setAttribute('aria-selected',String(sheet===i));tabs.append(el);});
    const note=document.createElement('span');note.textContent='90 行 · 8 列 · 只读';tabs.append(note);
  }
  function paged() {
    const el=document.createElement('article'); el.className=format==='ppt'?'slide':'paper';
    if(format==='ppt') {
      el.innerHTML='<p class="eyebrow">NESTCRAFT / 产品介绍</p><h2></h2><p>在同一工作台中整理项目资料，快速打开文档，并保留原件。</p><small></small>';
      el.querySelector('h2').textContent=['从资料到清晰的行动','资料统一收纳','阅读与定位','按项目组织知识','下一步与验收'][page-1];
      el.querySelector('small').textContent=`产品介绍 · ${page} / ${formats[format].pages} · 合成演示`;
    } else {
      el.innerHTML='<p class="eyebrow">NESTCRAFT / 产品资料</p><h2></h2><div class="rule"></div><p>把项目资料放在触手可及的位置，让阅读回到内容本身。</p><h3>01　产品定位</h3><p>栖造面向个人与小型团队，把项目、知识资料和协作线索组织在同一工作台。打开文档后，正文应直接进入可阅读状态。</p><p>知识库保存本地原件，阅读器提供清晰的页面与工作表导航。查看过程中不修改原文件，也不把阅读成功等同于内容已经被索引。</p><div class="pullquote">文件在哪里、读到哪里，都应该清楚；重复的界面信息不应占据正文空间。</div><h3>02　阅读方式</h3><p>Word 与 PDF 按页查看，演示文稿保留幻灯片比例，Excel 与 CSV 按工作表和行列阅读。侧栏按需要展开，打开时按钮点亮。</p><p>文档页数与表格行数来自解析结果；本设计稿中的所有内容与数量均为合成夹具。</p><h3>03　资料组织</h3><p>通过文件树选择资料，在页面导航中定位章节或页码；回到文档时保留此前的阅读位置。</p><p>可滚动区域在实际滚动时显示滚动条，停止后隐藏外观。缩放、滚动与侧栏切换均不应造成正文状态丢失。</p><p class="page-foot"></p>';
      el.querySelector('h2').textContent=page===1?'栖造产品白皮书':`产品说明 · 第 ${page} 页`;
      el.querySelector('.page-foot').textContent=`NestCraft 产品资料 · 合成演示　/　${page}`;
    }
    $('content').append(el);
    const zoom=$('zoom').value; $('content').style.zoom=zoom==='fit'?'1':String(Number(zoom)/100);
  }
  function state() {
    const states={
      preparing:['正在准备此文档','首次生成预览，完成后将保存在本机，再次打开可直接复用。','取消准备'],
      changed:['原件已更新，正在准备新版本','旧预览已失效；就绪后显示当前版本。','取消准备'],
      missing:['需要文档预览组件','在本机准备一次组件后，可生成并保留文档预览。','准备组件'],
      error:['暂时无法读取此文档','文件可能已损坏或预览数据不完整，请重试。','重试'],
      denied:['无法访问此文件','当前没有原件访问权限，预览缓存也不能继续显示。','刷新目录'],
      empty:['此文件没有可显示的内容','请选择其他文件，或检查原件内容。','选择其他文件']
    };
    let selected=states[phase];
    if(phase==='missing' && (format==='pdf'||format==='csv')) selected=['此格式不需要 Office 组件','请检查原件是否可读取；PDF 与 CSV 不应因缺少 Office 组件而被拦截。','重试'];
    const el=document.createElement('section');el.className='state';el.setAttribute('role',phase==='error'||phase==='denied'?'alert':'status');
    const h=document.createElement('h2'),p=document.createElement('p'),actions=document.createElement('div');h.textContent=selected[0];p.textContent=selected[1];actions.className='state-actions';
    actions.append(button(selected[2],()=>announce('设计演示：此操作不调用转换器、不下载组件、不读取原件。')));
    if(phase!=='denied') actions.append(button('下载原件',()=>announce('设计演示：未提供真实附件，不会下载或导出文件。'),'secondary'));
    el.append(h,p,actions);$('content').append(el);
  }
  function render() {
    const fixture=formats[format]; $('file-name').textContent=fixture.name; $('file-name').title=fixture.name;
    $('file-mark').textContent=fixture.mark; $('file-mark').style.color=fixture.color;
    $('content').replaceChildren(); $('content').style.zoom='1'; $('document-scroll').classList.toggle('table-mode',isTable()&&phase==='ready');
    $('document-scroll').scrollTop=0; $('document-scroll').scrollLeft=0;
    $('sheet-tabs').hidden=true; $('page-controls').hidden=isTable()||phase!=='ready'; $('zoom').hidden=isTable()||phase!=='ready'; $('menu-zoom-label').hidden=isTable()||phase!=='ready';
    $('previous').disabled=page===1; $('next').disabled=page===fixture.pages;
    $('page-number').max=String(fixture.pages);$('page-number').value=String(page);$('page-total').textContent=` / ${fixture.pages}`;
    document.querySelectorAll('#file-list button').forEach(el=>el.setAttribute('aria-current',String(el.dataset.format===format)));
    if(phase==='ready') { if(isTable()) table(); else paged(); } else state();
    navigation();
  }
  $('toggle-files').onclick=()=>panel('files',$('files').hidden);
  $('toggle-navigation').onclick=()=>panel('navigation',$('navigation').hidden);
  $('close-files').onclick=()=>panel('files',false,true);
  $('close-navigation').onclick=()=>panel('navigation',false,true);
  $('previous').onclick=()=>{if(page>1){page--;render();}};
  $('next').onclick=()=>{if(page<formats[format].pages){page++;render();}};
  $('page-number').onchange=()=>{page=Math.max(1,Math.min(formats[format].pages,Math.trunc(Number($('page-number').value)||1)));render();};
  $('zoom').onchange=()=>{$('menu-zoom').value=$('zoom').value;render();};
  $('menu-zoom').onchange=()=>{$('zoom').value=$('menu-zoom').value;render();};
  $('more-toggle').onclick=()=>{const opened=$('more-menu').hidden;$('more-menu').hidden=!opened;$('more-toggle').setAttribute('aria-expanded',String(opened));};
  $('download').onclick=()=>announce('设计演示：未提供真实附件，不会下载或导出文件。');
  $('show-info').onclick=()=>{showInfo=true;navigation();panel('navigation',true);$('more-menu').hidden=true;$('more-toggle').setAttribute('aria-expanded','false');};
  $('review-format').onchange=event=>choose(event.target.value);
  $('review-state').onchange=event=>{phase=event.target.value;render();};
  $('theme').onclick=()=>{const dark=document.documentElement.dataset.theme!=='dark';document.documentElement.dataset.theme=dark?'dark':'light';$('theme').textContent=dark?'切换浅色':'切换深色';};
  $('narrow').onclick=()=>{const enabled=document.body.classList.toggle('sim-narrow');$('narrow').setAttribute('aria-pressed',String(enabled));panel('files',false);panel('navigation',false);};
  const narrowMedia=matchMedia('(max-width:700px)');
  narrowMedia.addEventListener('change',()=>{if(narrowMedia.matches){panel('files',false);panel('navigation',false);}});
  document.addEventListener('keydown',event=>{if(event.key==='Escape'){if(!$('more-menu').hidden){$('more-menu').hidden=true;$('more-toggle').setAttribute('aria-expanded','false');$('more-toggle').focus();}else if(!$('navigation').hidden)panel('navigation',false,true);else if(!$('files').hidden)panel('files',false,true);}});
  const query=new URLSearchParams(location.search);
  if(formats[query.get('format')])format=query.get('format');
  if(['ready','preparing','changed','missing','error','denied','empty'].includes(query.get('state')))phase=query.get('state');
  if(query.get('theme')==='dark'){document.documentElement.dataset.theme='dark';$('theme').textContent='切换浅色';}
  if(query.get('narrow')==='1'){document.body.classList.add('sim-narrow');$('narrow').setAttribute('aria-pressed','true');}
  $('review-format').value=format;$('review-state').value=phase;render();
})();
