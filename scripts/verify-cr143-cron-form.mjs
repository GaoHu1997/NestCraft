import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { transform } from "esbuild";

const source = await fs.readFile(new URL("../src/modules/orchestration/cron-form.ts", import.meta.url), "utf8");
const compiled = await transform(source, { loader: "ts", format: "esm", target: "es2021" });
const cron = await import(`data:text/javascript;base64,${Buffer.from(compiled.code).toString("base64")}`);
const checks = [];
const check = (name, test) => { test(); checks.push(name); };
const form = changes => ({ ...cron.defaultCronForm(), ...changes });

check("每天按指定时分生成", () => assert.equal(cron.compileCronForm(form({ frequency: "daily", time: "18:45" })).expression, "45 18 * * *"));
check("每周去重排序且保留周日", () => assert.equal(cron.compileCronForm(form({ days: [5, 0, 1, 5] })).expression, "0 9 * * 0,1,5"));
check("每月31号交由宿主跳过不存在日期", () => assert.equal(cron.compileCronForm(form({ frequency: "monthly", time: "23:59", monthDay: 31 })).expression, "59 23 31 * *"));
check("间隔从自然日零时起算", () => assert.equal(cron.compileCronForm(form({ frequency: "interval", interval: 6 })).expression, "0 */6 * * *"));
check("组合按月份星期小时分钟生成", () => assert.equal(cron.compileCronForm(form({ frequency: "custom", minutes: [30, 0], hours: [17, 9], months: [10, 1], days: [5, 1] })).expression, "0,30 9,17 * 1,10 1,5"));
check("空星期不能启用", () => assert.equal(cron.compileCronForm(form({ days: [] })).expression, ""));
check("组合空月份小时分钟均拒绝", () => {
  for (const field of ["months", "hours", "minutes"]) {
    assert.equal(cron.compileCronForm(form({ frequency: "custom", [field]: [] })).expression, "", field);
  }
});
check("越界选择与非整数拒绝", () => {
  for (const change of [{ days: [7] }, { frequency: "monthly", monthDay: 0 }, { frequency: "monthly", monthDay: 32 }, { frequency: "interval", interval: 1.5 }, { frequency: "custom", hours: [24] }, { frequency: "custom", minutes: [60] }, { frequency: "custom", months: [13] }]) {
    assert.equal(cron.compileCronForm(form(change)).expression, "", JSON.stringify(change));
  }
});
check("不完整与非法时间拒绝", () => {
  for (const time of ["", "09:", "24:00", "12:60", "9:00", "a9:00"]) assert.equal(cron.compileCronForm(form({ frequency: "daily", time })).expression, "", time);
});
check("非当前频率空选不误阻断", () => assert.equal(cron.compileCronForm(form({ frequency: "daily", days: [], months: [], hours: [], minutes: [] })).expression, "0 9 * * *"));
check("旧每天每周每月间隔可以反解", () => {
  assert.equal(cron.parseCronExpression("45 18 * * *").frequency, "daily");
  assert.deepEqual(cron.parseCronExpression("0 9 * * 1-5").days, [1, 2, 3, 4, 5]);
  assert.equal(cron.parseCronExpression("30 23 31 * *").monthDay, 31);
  assert.equal(cron.parseCronExpression("0 */6 * * *").interval, 6);
});
check("旧复杂日规则保持不可反解而不降级", () => {
  for (const expression of ["0 9 1,15 * *", "0 9 1 * 1", "0 9 29 2 *"]) assert.equal(cron.parseCronExpression(expression), null, expression);
});
check("旧组合支持步长及范围反解", () => assert.equal(cron.compileCronForm(cron.parseCronExpression("*/15 9-11 * 1,4 1-5")).expression, "0,15,30,45 9,10,11 * 1,4 1,2,3,4,5"));
check("非法旧表达式不会冒充可视规则", () => {
  for (const expression of ["", "1 2 3 4", "60 9 * * *", "0 24 * * *", "0 9 * * 7", "0- 9 * * *", "1,,2 9 * * *", "*/0 * * * *"]) assert.equal(cron.parseCronExpression(expression), null, expression);
});
check("读取现有规则不修改原配置", () => {
  const value = { trigger: "cron", cron: "0 9 1,15 * *", timezone: "Europe/Paris", catchUp: "once" };
  const original = JSON.stringify(value);
  assert.equal(cron.readCronForm(value), null);
  assert.equal(JSON.stringify(value), original);
});
check("表单未完成仍保留输入与运行策略", () => {
  const next = cron.applyCronForm({ trigger: "cron", cron: "0 9 * * 1", timezone: "UTC", catchUp: "once", overlap: "queue", queueLimit: 3 }, form({ days: [] }));
  assert.equal(next.cron, "");
  assert.deepEqual(next.schedule.days, []);
  assert.equal(next.timezone, "UTC");
  assert.equal(next.catchUp, "once");
  assert.equal(next.overlap, "queue");
  assert.equal(next.queueLimit, 3);
});
check("未完成表单重载不会恢复默认值", () => {
  const next = cron.applyCronForm({}, form({ days: [], time: "" }));
  assert.deepEqual(cron.readCronForm(next).days, []);
  assert.equal(cron.readCronForm(next).time, "");
});
check("时区校验与旧本机时区兼容", () => {
  assert.equal(cron.timezoneError(""), "");
  for (const zone of ["Asia/Shanghai", "Europe/Paris", "UTC", "America/New_York"]) assert.equal(cron.timezoneError(zone), "", zone);
  assert.ok(cron.timezoneError("Not/AZone"));
});
check("预览呈现指定时区而非本机", () => {
  const time = Date.parse("2026-12-07T00:00:00Z");
  assert.equal(cron.formatScheduledTime(time, "Asia/Shanghai"), "2026-12-07 08:00");
  assert.equal(cron.formatScheduledTime(time, "Europe/Paris"), "2026-12-07 01:00");
  assert.equal(cron.formatScheduledTime(time, "UTC"), "2026-12-07 00:00");
});

const component = await fs.readFile(new URL("../src/modules/orchestration/CronEditor.tsx", import.meta.url), "utf8");
await transform(component, { loader: "tsx", format: "esm", target: "es2021", jsx: "automatic" });
checks.push("CronEditor TSX转换通过");
console.log(JSON.stringify({ passed: checks.length, checks, unverified: ["实际宿主预览与调度", "组件交互与视觉", "滚动动态与原生输入选区"] }, null, 2));
