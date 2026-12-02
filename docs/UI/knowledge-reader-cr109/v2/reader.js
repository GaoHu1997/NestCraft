/* UI-CR109-v2：仅设计。Word/PPT 标题与页码摘自仓库样本；其余为合成夹具。 */
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const formats = {
    word: { name:'NestCraft-产品白皮书.docx', mark:'W', color:'var(--fic-word)', pages:3, type:'Word 文档' },
    pdf: { name:'NestCraft-产品说明.pdf', mark:'P', color:'var(--fic-pdf)', pages:8, type:'PDF 文档' },
    ppt: { name:'NestCraft-产品介绍.pptx', mark:'P', color:'var(--fic-slides)', pages:9, type:'PowerPoint 演示文稿' },
    excel: { name:'NestCraft-需求清单.xlsx', mark:'X', color:'var(--fic-sheet)', pages:1, type:'Excel 工作簿' },
    csv: { name:'NestCraft-验收清单.csv', mark:'C', color:'var(--fic-sheet)', pages:1, type:'CSV 表格' }
  };
  const chapters = {
    word: ['一、产品定位','二、核心能力','三、技术架构','四、数据与安全边界','五、适用场景','六、已知限制','七、术语表']
      .map((title, i) => ({id:`word-${i}`, title, page:i < 2 ? 1 : 2})),
    pdf: [
      {id:'pdf-a', title:'一、阅读器概览', page:1, children:[
        {id:'pdf-a1', title:'快速开始', page:1}, {id:'pdf-a2', title:'阅读工具与文件信息', page:2}]},
      {id:'pdf-b', title:'二、用目录定位', page:3, children:[
        {id:'pdf-b1', title:'同一页中的不同章节', page:3}, {id:'pdf-b2', title:'没有书签时使用页码', page:5}]},
      {id:'pdf-c', title:'附录：格式说明', page:8}
    ],
    ppt: ['栖造 NestCraft','为什么需要它','一张图看平台','编码项目：需求到代码闭环','办公项目：资料到产物',
      '知识库：可授权的本地资料','AI 会话：多模型与可回溯','安全与边界','下一步']
      .map((title, i) => ({id:`ppt-${i}`, title, page:i+1}))
  };
  const longOutline = Array.from({length:36}, (_, i) => ({id:`long-${i}`, title:`第 ${i+1} 节 · 阅读参考条目`, page:1+Math.floor(i/12)}));
  const flatten = entries => entries.flatMap(entry => [entry, ...flatten(entry.children ?? [])]);
  const outlineStates = ['ready','none','loading','error','long'];
  let format = 'word', phase = 'ready', page = 1, sheet = 0, showInfo = false;
  let navMode = 'outline', outlineState = 'ready', currentAnchor = null;
  const collapsed = new Set();
  let noticeTimer;
  const isTable = () => format === 'excel' || format === 'csv';
  const entries = () => outlineState === 'long' && format !== 'ppt' ? longOutline : chapters[format] ?? [];
  const narrow = () => matchMedia('(max-width:700px)').matches || document.body.classList.contains('sim-narrow');
  function panel(which, opened, focusBack = false) {
    const files = which === 'files';
    const toggle = $(files ? 'toggle-files' : 'toggle-navigation');
    $(which).hidden = !opened;
    toggle.setAttribute('aria-expanded', String(opened));
    toggle.setAttribute('aria-label', `${opened ? '收起' : '展开'}${files ? '知识文件树' : '目录与文件信息'}`);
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
    navMode = 'outline'; currentAnchor = null; outlineState = 'ready'; collapsed.clear();
    $('review-outline').value = outlineState;
    $('navigation-body').scrollTop = 0;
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
  function setNavMode(mode, focusTab = false) {
    navMode = mode; $('navigation-body').scrollTop = 0; navigation();
    if (focusTab) $(`nav-${mode}`).focus({preventScroll:true});
  }
  function goToPage(nextPage, entry = null, fromPanel = false) {
    const changed = page !== nextPage;
    page = nextPage; currentAnchor = entry?.id ?? (changed || fromPanel ? null : currentAnchor);
    if (changed) render(); else navigation();
    const stage = $('document-scroll');
    const target = entry && document.getElementById(`target-${entry.id}`);
    if (target) stage.scrollTop += target.getBoundingClientRect().top - stage.getBoundingClientRect().top - 12;
    else if (fromPanel) stage.scrollTop = 0;
    if (fromPanel && narrow()) { panel('navigation',false); (target || stage).focus({preventScroll:true}); }
  }
  function outlineList(items, active) {
    const list = document.createElement('ul'); list.className = 'outline-list';
    for (const item of items) {
      const li = document.createElement('li'), line = document.createElement('div'); line.className='outline-entry';
      const jump = button('',()=>goToPage(item.page,item,true),'outline-jump'); jump.id=`jump-${item.id}`;
      const title = document.createElement('span'), number = document.createElement('span');
      title.textContent=item.title; number.textContent=item.page; number.className='outline-page'; number.setAttribute('aria-hidden','true');
      jump.title=item.title; jump.append(title,number); if(active===item.id) jump.setAttribute('aria-current','location');
      if (item.children?.length) {
        const children = outlineList(item.children,active), opened = !collapsed.has(item.id); children.id=`branch-${item.id}`; children.hidden=!opened;
        const toggle = button(opened?'▾':'▸',()=>{
          const next=children.hidden; children.hidden=!next; if(next) collapsed.delete(item.id); else collapsed.add(item.id);
          toggle.textContent=next?'▾':'▸'; toggle.setAttribute('aria-expanded',String(next)); toggle.setAttribute('aria-label',`${next?'折叠':'展开'} ${item.title}`);
        },'outline-branch');
        toggle.setAttribute('aria-expanded',String(opened)); toggle.setAttribute('aria-controls',children.id);
        toggle.setAttribute('aria-label',`${opened?'折叠':'展开'} ${item.title}`); line.append(toggle,jump); li.append(line,children);
      } else {
        const spacer=document.createElement('span'); spacer.className='outline-spacer'; spacer.setAttribute('aria-hidden','true');
        line.append(spacer,jump); li.append(line);
      }
      list.append(li);
    }
    return list;
  }
  function navigation() {
    const body = $('navigation-body'), top = body.scrollTop;
    const restoreFocus = body.contains(document.activeElement) ? document.activeElement.id : '';
    const hasTabs = !showInfo && !isTable() && phase === 'ready';
    body.replaceChildren(); $('reader-nav-tabs').hidden=!hasTabs;
    if (hasTabs) { body.setAttribute('role','tabpanel'); body.setAttribute('aria-labelledby',`nav-${navMode}`); }
    else { body.removeAttribute('role'); body.removeAttribute('aria-labelledby'); }
    for (const name of ['outline','pages']) { const tab=$(`nav-${name}`); tab.setAttribute('aria-selected',String(navMode===name)); tab.tabIndex=navMode===name?0:-1; }
    $('navigation-title').textContent = showInfo ? '文件信息' : isTable() ? '工作表' : '文档目录';
    if (showInfo) {
      const dl = document.createElement('dl'); dl.className = 'file-info';
      for (const [key, value] of [['文件名',formats[format].name],['位置',`01-产品与定位/${formats[format].name}`],['类型',formats[format].type],['查看方式','只读'],['样例来源','CR-109 合成设计夹具；不是用户原件']]) {
        const dt=document.createElement('dt'), dd=document.createElement('dd'); dt.textContent=key; dd.textContent=value; dl.append(dt,dd);
      }
      if(!isTable()) body.append(button('返回文档目录',()=>{showInfo=false;navigation();(hasAvailableTabs()?$(`nav-${navMode}`):body).focus({preventScroll:true});},'outline-back'));
      body.append(dl); return;
    }
    if (phase !== 'ready') {
      const p = document.createElement('p'); p.className='file-info';
      p.textContent=phase==='denied'?'当前无法访问此文件。':phase==='preparing'||phase==='changed'?'等待当前版本预览就绪…':'当前没有可用的预览导航。';
      body.append(p); return;
    }
    if (hasTabs && navMode==='outline') {
      if (['loading','none','error'].includes(outlineState)) {
        const state=document.createElement('div'), title=document.createElement('strong'), detail=document.createElement('p'); state.className='outline-state'; state.setAttribute('role','status');
        title.textContent=outlineState==='loading'?'正在读取文档目录…':outlineState==='error'?'目录暂时无法读取':'没有可定位的文档目录';
        detail.textContent='可继续阅读正文，也可按页码定位。';
        state.append(title,detail,button('查看页码',()=>setNavMode('pages',true),'outline-fallback')); body.append(state);
      } else {
        const options=entries(), samePage=flatten(options).filter(item=>item.page===page);
        body.append(outlineList(options,currentAnchor ?? (samePage.length===1?samePage[0].id:null)));
      }
    } else {
      const names = isTable() ? (format === 'excel' ? ['需求清单','版本计划','验收记录'] : ['验收清单']) : Array.from({length:formats[format].pages},(_,i)=>format==='ppt'?`幻灯片 ${i+1}`:`第 ${i+1} 页`);
      names.forEach((name,i)=> { const el=button(name,()=>{ if(isTable()) {sheet=i;render();} else goToPage(i+1,null,true); }); el.id=`nav-item-${i}`; el.setAttribute('aria-current',i===(isTable()?sheet:page-1)?'page':'false'); body.append(el); });
    }
    body.scrollTop=top;
    if(restoreFocus) $(restoreFocus)?.focus({preventScroll:true});
  }
  const hasAvailableTabs = () => !showInfo && !isTable() && phase === 'ready';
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
      const item=chapters.ppt[page-1], title=el.querySelector('h2'); title.textContent=item.title; title.id=`target-${item.id}`; title.className='outline-target'; title.tabIndex=-1;
      el.querySelector('small').textContent=`产品介绍 · ${page} / ${formats[format].pages} · 合成演示`;
    } else {
      el.innerHTML='<p class="eyebrow">NESTCRAFT / 产品资料</p><h2></h2><div class="rule"></div><p>把项目资料放在触手可及的位置，让阅读回到内容本身。</p><div class="outline-sections"></div><p class="page-foot"></p>';
      el.querySelector('h2').textContent=page===1?(format==='word'?'栖造产品白皮书':'产品说明'):`${format==='word'?'产品白皮书':'产品说明'} · 第 ${page} 页`;
      const sections=el.querySelector('.outline-sections');
      for (const entry of flatten(entries()).filter(item=>item.page===page)) {
        const section=document.createElement('section'), title=document.createElement('h3'), p=document.createElement('p');
        section.className='outline-section'; title.className='outline-target outline-section-title'; title.id=`target-${entry.id}`; title.tabIndex=-1; title.textContent=entry.title;
        p.textContent='这是设计演示正文。点击右侧的同名标题，应定位到此处；原件不会在这里被打开或修改。'; section.append(title,p);sections.append(section);
      }
      if(!sections.childElementCount) sections.textContent='此页为正文阅读夹具。';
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
    $('review-outline-label').hidden=isTable(); $('review-outline').querySelector('[value="long"]').disabled=format==='ppt';
    document.querySelectorAll('#file-list button').forEach(el=>el.setAttribute('aria-current',String(el.dataset.format===format)));
    if(phase==='ready') { if(isTable()) table(); else paged(); } else state();
    navigation();
  }
  $('toggle-files').onclick=()=>panel('files',$('files').hidden);
  $('toggle-navigation').onclick=()=>{const opened=$('navigation').hidden;if(opened&&showInfo){showInfo=false;navigation();}panel('navigation',opened);};
  $('close-files').onclick=()=>panel('files',false,true);
  $('close-navigation').onclick=()=>panel('navigation',false,true);
  $('previous').onclick=()=>{if(page>1)goToPage(page-1);};
  $('next').onclick=()=>{if(page<formats[format].pages)goToPage(page+1);};
  $('page-number').onchange=()=>{const value=Math.max(1,Math.min(formats[format].pages,Math.trunc(Number($('page-number').value)||1)));$('page-number').value=String(value);goToPage(value);};
  for(const name of ['outline','pages']) $(`nav-${name}`).onclick=()=>setNavMode(name);
  $('reader-nav-tabs').onkeydown=event=>{if(['ArrowLeft','ArrowRight','Home','End'].includes(event.key)){event.preventDefault();setNavMode(event.key==='Home'?'outline':event.key==='End'?'pages':navMode==='outline'?'pages':'outline',true);}};
  $('zoom').onchange=()=>{$('menu-zoom').value=$('zoom').value;render();};
  $('menu-zoom').onchange=()=>{$('zoom').value=$('menu-zoom').value;render();};
  $('more-toggle').onclick=()=>{const opened=$('more-menu').hidden;$('more-menu').hidden=!opened;$('more-toggle').setAttribute('aria-expanded',String(opened));};
  $('download').onclick=()=>announce('设计演示：未提供真实附件，不会下载或导出文件。');
  $('show-info').onclick=()=>{showInfo=true;navigation();panel('navigation',true);$('more-menu').hidden=true;$('more-toggle').setAttribute('aria-expanded','false');};
  $('review-format').onchange=event=>choose(event.target.value);
  $('review-state').onchange=event=>{phase=event.target.value;currentAnchor=null;showInfo=false;render();};
  $('review-outline').onchange=event=>{outlineState=event.target.value;navMode='outline';currentAnchor=null;collapsed.clear();render();};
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
  if(outlineStates.includes(query.get('outline')) && !(format==='ppt'&&query.get('outline')==='long'))outlineState=query.get('outline');
  $('review-format').value=format;$('review-state').value=phase;$('review-outline').value=outlineState;render();
  if(query.get('panel')==='outline') panel('navigation',true);
})();
