from pathlib import Path
p=Path('scripts/verify-cr142-components.mjs');s=p.read_text(encoding='utf-8')
s=s.replace("loader:{'.css':'css'}", "loader:{'.css':'css'},assetNames:'[name]'")
s=s.replace("b.onResolve({filter:/^@\\/api$/}", '''b.onResolve({filter:/pdf\\.worker\\.min\\.mjs\\?url$/},()=>({path:'worker',namespace:'worker'}));b.onLoad({filter:/.*/,namespace:'worker'},()=>({contents:'export default "/pdf.worker.min.mjs";',loader:'js'}));b.onResolve({filter:/^@\\/api$|^\\.\\/index$/}''')
s=s.replace("fs.writeFileSync(path.join(dir,'index.html')", "fs.copyFileSync('node_modules/pdfjs-dist/build/pdf.worker.min.mjs',path.join(dir,'pdf.worker.min.mjs'));\nfs.writeFileSync(path.join(dir,'index.html')")
s=s.replace("file.endsWith('.js')?", "(/\\.m?js$/.test(file))?")
s=s.replace("const checks=[];", "const checks=[];const shots='docs/Test/screenshots/cr142-components';fs.mkdirSync(shots,{recursive:true});")
insert='''
// Actual PDF.js rendering; only owner IPC is replaced with isolated fixture bytes.
const bodies=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [3 0 R] /Count 1 >>','<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << >> >>','<< /Length 17 >>\\nstream\\n0 0 100 100 re S\\nendstream'];
let pdf='%PDF-1.4\\n', offsets=[0];for(let i=0;i<bodies.length;i++){offsets.push(Buffer.byteLength(pdf));pdf+=`${i+1} 0 obj\\n${bodies[i]}\\nendobj\\n`;}const xref=Buffer.byteLength(pdf);pdf+='xref\\n0 5\\n0000000000 65535 f \\n'+offsets.slice(1).map(n=>String(n).padStart(10,'0')+' 00000 n \\n').join('')+'trailer\\n<< /Size 5 /Root 1 0 R >>\\nstartxref\\n'+xref+'\\n%%EOF\\n';
await page.goto(url);await page.waitForFunction(()=>window.mountPdf);
await page.evaluate(()=>{const fill=CanvasRenderingContext2D.prototype.stroke;CanvasRenderingContext2D.prototype.stroke=function(...args){if(!window.paintGate)throw Error('synthetic drawing guard');return fill.apply(this,args);};window.paintGate=true;});
await page.evaluate(base64=>window.mountPdf(base64),Buffer.from(pdf).toString('base64'));
await page.waitForSelector('.kp-pdf-page canvas[style*="visible"]');check('real PDF.js canvas painted',await page.locator('.kp-pdf-page canvas').isVisible());check('PDF first paint stops wait',await page.locator('.kw-onlyoffice-wait').count()===0);
await fresh();await page.keyboard.type('---');await page.keyboard.press('Enter');check('divider Enter',await page.locator('.ProseMirror hr').count()===1);await page.keyboard.press('Control+z');check('undo divider Enter',(await page.locator('.ProseMirror').innerText()).trim()==='---');
// Real scrolling, production reveal listener and CSS; screenshots retain native scrollbars.
await fresh(Array.from({length:65},(_,i)=>'paragraph '+i).join('\\n\\n'));
await page.evaluate(()=>{document.querySelector('.kb-md-paper').style.cssText='height:380px;overflow:auto';});
const paper=page.locator('.kb-md-paper');await paper.screenshot({path:shots+'/scroll-initial.png'});await paper.hover();await page.mouse.wheel(0,220);await page.waitForTimeout(80);check('actual scroll moved',await paper.evaluate(e=>e.scrollTop)>0);await paper.screenshot({path:shots+'/scroll-active.png'});await page.waitForTimeout(800);await paper.screenshot({path:shots+'/scroll-stopped.png'});check('scroll stops after 700ms',await paper.evaluate(e=>!e.classList.contains('scrollbar-active')));
'''
s=s.replace("fs.writeFileSync('docs/Test/cr142-components.json'",insert+"\nfs.writeFileSync('docs/Test/cr142-components.json'")
p.write_text(s,encoding='utf-8')
