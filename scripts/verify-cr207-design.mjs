const task = await createTaskSpace('cr207-standard-content');
const page = task.page('p1');
await page.goto('file:///D:/github/AI_Delelovelop/docs/UI/仿真原型UI.html?design=requirement-standard-cr207');
console.log(await page.snapshot({scope:'full_page'}));
console.log(await page.screenshot({path:'D:/github/AI_Delelovelop/docs/Test/cr207-design-light.png'}));
