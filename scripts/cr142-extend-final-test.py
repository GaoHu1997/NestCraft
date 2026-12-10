from pathlib import Path
p=Path('scripts/verify-cr142-components.mjs');s=p.read_text(encoding='utf-8')
s=s.replace("import http from 'node:http';", "import http from 'node:http';\nimport {pathToFileURL} from 'node:url';\nimport crypto from 'node:crypto';")
s=s.replace("await page.evaluate(()=>{const fill=CanvasRenderingContext2D.prototype.stroke;CanvasRenderingContext2D.prototype.stroke=function(...args){if(!window.paintGate)throw Error('synthetic drawing guard');return fill.apply(this,args);};window.paintGate=true;});", "await page.evaluate(()=>{window.realRAF=window.requestAnimationFrame;window.rafQueue=[];window.requestAnimationFrame=callback=>{window.rafQueue.push(callback);return 1;};});")
s=s.replace("await page.waitForSelector('.kp-pdf-page canvas[style*=\"visible\"]');", "await page.waitForSelector('.kp-pdf-page canvas');check('PDF parsed but painting still waiting',await page.locator('.kw-onlyoffice-wait').count()===1);await page.evaluate(()=>{window.requestAnimationFrame=window.realRAF;for(const callback of window.rafQueue)requestAnimationFrame(callback);});\nawait page.waitForSelector('.kp-pdf-page canvas[style*=\"visible\"]');")
a="fs.writeFileSync('docs/Test/cr142-components.json'"
extra='''
await fresh('> outer');await page.keyboard.press('Control+End');await page.keyboard.press('Enter');await page.keyboard.type('> ');check('nested quote',await page.locator('.ProseMirror blockquote blockquote').count()===1);
await fresh();const cdp=await page.context().newCDPSession(page);await cdp.send('Input.imeSetComposition',{text:'###',selectionStart:3,selectionEnd:3});check('IME does not transform mid-composition',await page.locator('.ProseMirror h3').count()===0);await cdp.send('Input.insertText',{text:'中文'});await cdp.detach();
await fresh('before\\n\\n::: custom\\nsecret fixture\\n:::');const protectedBefore=await page.locator('.kb-md-protected').innerText();await page.keyboard.press('Control+a');await page.keyboard.type('replacement');check('protected retained',await page.locator('.kb-md-protected').innerText()===protectedBefore);
await fresh('original');await page.keyboard.press('Control+End');await page.keyboard.press('Enter');await page.evaluate(()=>{const d=new DataTransfer();d.setData('text/plain','### copied\\n\\nnew');document.querySelector('.ProseMirror').dispatchEvent(new ClipboardEvent('paste',{clipboardData:d,bubbles:true,cancelable:true}));});await page.waitForTimeout(250);check('paste source identity detached',(await page.evaluate(()=>window.body)).includes('original')&&(await page.evaluate(()=>window.body)).includes('### copied'));
// Same viewport/theme/state pairs. Source and component crops remain separate evidence.
const pairs=[];const design=await browser.newPage();
for(const [name,viewport] of [['desktop',{width:1440,height:900}],['narrow',{width:390,height:844}]])for(const theme of ['light','dark']){
await design.setViewportSize(viewport);await page.setViewportSize(viewport);
const designURL=pathToFileURL(path.resolve('docs/UI/knowledge-cr142/index.html'));designURL.search='scene=wait&sub=checking&theme='+theme;await design.goto(designURL.href);await design.waitForSelector('.wait-host');const bounds=await design.locator('.wait-host').boundingBox();
await page.goto(url);await page.waitForFunction(()=>window.mountOffice);await page.evaluate(({theme,width,height})=>{document.documentElement.dataset.theme=theme;window.mountOffice({delay:60000});setTimeout(()=>{const host=document.querySelector('.kw-onlyoffice');host.style.cssText=`width:${width}px;height:${height}px;min-height:${height}px`;},0);},{theme,width:bounds.width,height:bounds.height});await page.waitForSelector('.kw-onlyoffice-wait');await page.waitForTimeout(60);
const stem=name+'-'+theme;await design.locator('.wait-host').screenshot({path:shots+'/'+stem+'-design.png'});await page.locator('.kw-onlyoffice').screenshot({path:shots+'/'+stem+'-software.png'});pairs.push({stem,viewport,theme,state:'checking',design:'UI-CR142-v2',scope:'真实组件+mock IPC；不代表完整桌面'});
check('wait no horizontal overflow '+stem,await page.locator('.kw-onlyoffice-wait').evaluate(e=>e.scrollWidth<=e.clientWidth));
}
await design.close();fs.writeFileSync('docs/Test/cr142-visual-pairs.json',JSON.stringify({pairs,designHash:crypto.createHash('sha256').update(fs.readFileSync('docs/UI/knowledge-cr142/index.html')).digest('hex'),scope:'成对截图待人工图审；几何断言不是视觉一致结论'},null,2));
'''
s=s.replace(a,extra+'\n'+a)
p.write_text(s,encoding='utf-8')
