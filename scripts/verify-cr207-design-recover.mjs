console.log(await listTaskSpaces());
const task=await useTaskSpace('cr207-standard-content');
const page=task.page('p1');
await page.waitForLoadState();
console.log(await page.screenshot({path:'D:/github/AI_Delelovelop/docs/Test/cr207-design-stopped.png'}));
console.log(await page.evaluate(()=>({ready:document.readyState,active:document.documentElement.classList.contains('scrollbar-active')})));
