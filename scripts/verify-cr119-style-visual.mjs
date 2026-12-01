import {chromium} from 'file:///C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs';
import {readFileSync,writeFileSync} from 'node:fs';import {resolve} from 'node:path';import {pathToFileURL} from 'node:url';
const out=resolve('docs/Test/cr119/style-native'),m=JSON.parse(readFileSync(resolve(out,'visual-metrics.json')));
const browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
try{const page=await browser.newPage({viewport:{width:m.width,height:m.height},deviceScaleFactor:m.dpr});
for(const state of ['normal','normal-dark','takeover','empty','evidence','menu','compact','multiple']){
const q=new URLSearchParams({state:state==='compact'||state==='normal-dark'?'normal':state,theme:state==='normal-dark'?'dark':'light',panelWidth:String(state==='compact'?400:m.panel.width)});
await page.goto(pathToFileURL(resolve('docs/UI/browser-cr119/v3.html')).href+'?'+q);await page.waitForTimeout(100);await page.locator('.wb-browser-aux').screenshot({path:resolve(out,'paired-design-'+state+'.png')});
}writeFileSync(resolve(out,'visual-scope.json'),JSON.stringify({metrics:m,states:['normal','normal-dark','takeover','empty','evidence','menu','compact','multiple'],scope:'只对照新增浏览器chrome与空/记录/菜单区域，网页像素由站点决定；设计合成站点不替代实际受测站点'},null,2))}finally{await browser.close()}
