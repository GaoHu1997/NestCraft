// 新增浏览器工具区成对证据；现有工作台外壳继承原设计，不纳入本变更重画。
import { chromium } from 'file:///C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs';
import {readFileSync,writeFileSync} from 'node:fs';import {resolve} from 'node:path';import {pathToFileURL} from 'node:url';
const out=resolve('docs/Test/cr119'),metrics=JSON.parse(readFileSync(resolve(out,'visual-metrics.json')));
const browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
try{
  const page=await browser.newPage({viewport:{width:metrics.width,height:metrics.height},deviceScaleFactor:metrics.dpr});
  const states=['normal','normal-dark','takeover','empty','evidence','error'];
  for(const state of states){
    const query=new URLSearchParams({state:state==='normal-dark'?'normal':state,theme:state==='normal-dark'?'dark':'light',panelWidth:String(metrics.panel.width),top:String(metrics.panel.y),...(state==='empty'?{}:{url:metrics.url}),...(state==='evidence'?{filled:'1'}:{})});
    await page.goto(pathToFileURL(resolve('docs/UI/browser-cr119/index.html')).href+'?'+query);await page.waitForTimeout(100);
    const rect=await page.locator('.panel').boundingBox();
    await page.screenshot({path:resolve(out,`paired-design-${state}.png`),clip:rect});
  }
  writeFileSync(resolve(out,'visual-scope.json'),JSON.stringify({metrics,states,scope:'仅新增浏览器工具区，设计按真实软件CSS viewport、DPR、栏宽与顶部位置渲染；不比较继承外壳、站点数据、原生OS边框或不同模态正文'},null,2));
}finally{await browser.close()}
