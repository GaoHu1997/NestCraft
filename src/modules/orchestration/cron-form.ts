export type CronFrequency = "daily" | "weekly" | "monthly" | "interval" | "custom";

export interface CronForm {
  version: 1;
  frequency: CronFrequency;
  time: string;
  days: number[];
  monthDay: number;
  interval: number;
  months: number[];
  hours: number[];
  minutes: number[];
}

export interface CronFormResult {
  expression: string;
  error: string;
}

const frequencies: CronFrequency[] = ["daily", "weekly", "monthly", "interval", "custom"];
const sequence = (start: number, count: number) => Array.from({ length: count }, (_, index) => start + index);
const pad = (value: number) => String(value).padStart(2, "0");

export function defaultCronForm(): CronForm {
  return {
    version: 1,
    frequency: "weekly",
    time: "09:00",
    days: [1, 2, 3, 4, 5],
    monthDay: 1,
    interval: 2,
    months: [1, 4, 7, 10],
    hours: [9, 17],
    minutes: [0, 30],
  };
}

function parseField(text: string, minimum: number, maximum: number): number[] | null {
  if (!text || !/^[\d*,/\-]+$/.test(text)) return null;
  const values = new Set<number>();
  for (const part of text.split(",")) {
    const pieces = part.split("/");
    if (pieces.length > 2) return null;
    const step = pieces.length === 2 ? Number(pieces[1]) : 1;
    if (!Number.isInteger(step) || step < 1 || step > maximum - minimum + 1) return null;
    const bounds = pieces[0].split("-");
    const start = pieces[0] === "*" ? minimum : Number(bounds[0]);
    const end = pieces[0] === "*" ? maximum : bounds.length === 2 ? Number(bounds[1]) : pieces.length === 2 ? maximum : start;
    if (!bounds[0] || bounds.length > 2 || (bounds.length === 2 && !bounds[1]) || !Number.isInteger(start) || !Number.isInteger(end) || start < minimum || end > maximum || start > end) return null;
    for (let value = start; value <= end; value += step) values.add(value);
  }
  return [...values].sort((left, right) => left - right);
}

export function parseCronExpression(expression: string): CronForm | null {
  const fields = expression.trim().split(/\s+/);
  if (fields.length !== 5) return null;
  const minutes = parseField(fields[0], 0, 59);
  const hours = parseField(fields[1], 0, 23);
  const dates = parseField(fields[2], 1, 31);
  const months = parseField(fields[3], 1, 12);
  const days = parseField(fields[4], 0, 6);
  if (!minutes || !hours || !dates || !months || !days) return null;
  const defaults = defaultCronForm();
  const fixedTime = minutes.length === 1 && hours.length === 1;
  const time = fixedTime ? `${pad(hours[0])}:${pad(minutes[0])}` : defaults.time;
  const allDates = fields[2] === "*";
  const allMonths = fields[3] === "*";
  const allDays = fields[4] === "*";
  if (fixedTime && allDates && allMonths && allDays) return { ...defaults, frequency: "daily", time };
  if (fixedTime && allDates && allMonths) return { ...defaults, frequency: "weekly", time, days };
  if (fixedTime && dates.length === 1 && allMonths && allDays) return { ...defaults, frequency: "monthly", time, monthDay: dates[0] };
  if (fields[0] === "0" && /^\*\/\d+$/.test(fields[1]) && allDates && allMonths && allDays) {
    return { ...defaults, frequency: "interval", interval: Number(fields[1].slice(2)) };
  }
  if (allDates) return { ...defaults, frequency: "custom", days, months, hours, minutes };
  return null;
}

export function readCronForm(value: Record<string, unknown>): CronForm | null {
  const raw = value.schedule;
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    const schedule = raw as Record<string, unknown>;
    if (schedule.version === 1 && frequencies.includes(schedule.frequency as CronFrequency)) {
      return {
        version: 1,
        frequency: schedule.frequency as CronFrequency,
        time: typeof schedule.time === "string" ? schedule.time : "",
        days: Array.isArray(schedule.days) ? [...schedule.days] : [],
        monthDay: typeof schedule.monthDay === "number" ? schedule.monthDay : 0,
        interval: typeof schedule.interval === "number" ? schedule.interval : 0,
        months: Array.isArray(schedule.months) ? [...schedule.months] : [],
        hours: Array.isArray(schedule.hours) ? [...schedule.hours] : [],
        minutes: Array.isArray(schedule.minutes) ? [...schedule.minutes] : [],
      };
    }
  }
  if (typeof value.cron !== "string" || !value.cron.trim()) return defaultCronForm();
  return parseCronExpression(value.cron);
}

function validValues(values: number[], minimum: number, maximum: number): boolean {
  return values.length > 0 && values.every(value => Number.isInteger(value) && value >= minimum && value <= maximum);
}

function joined(values: number[]): string {
  return [...new Set(values)].sort((left, right) => left - right).join(",");
}

export function compileCronForm(form: CronForm): CronFormResult {
  const fail = (error: string): CronFormResult => ({ expression: "", error });
  if (!frequencies.includes(form.frequency)) return fail("请选择重复频率。");
  if ((form.frequency === "weekly" || form.frequency === "custom") && !validValues(form.days, 0, 6)) return fail("请至少选择一个有效星期。");
  if (form.frequency === "interval") {
    if (!Number.isInteger(form.interval) || form.interval < 1 || form.interval > 24) return fail("间隔小时须为 1～24 的整数。");
    return { expression: `0 */${form.interval} * * *`, error: "" };
  }
  if (form.frequency === "custom") {
    if (!validValues(form.months, 1, 12)) return fail("请至少选择一个有效月份。");
    if (!validValues(form.hours, 0, 23)) return fail("请至少选择一个有效小时。");
    if (!validValues(form.minutes, 0, 59)) return fail("请至少选择一个有效分钟。");
    return { expression: `${joined(form.minutes)} ${joined(form.hours)} * ${joined(form.months)} ${joined(form.days)}`, error: "" };
  }
  if (!/^\d{2}:\d{2}$/.test(form.time)) return fail("请填写有效执行时间。");
  const [hour, minute] = form.time.split(":").map(Number);
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return fail("执行时间须在 00:00～23:59 之间。");
  if (form.frequency === "daily") return { expression: `${minute} ${hour} * * *`, error: "" };
  if (form.frequency === "weekly") return { expression: `${minute} ${hour} * * ${joined(form.days)}`, error: "" };
  if (!Number.isInteger(form.monthDay) || form.monthDay < 1 || form.monthDay > 31) return fail("每月日期须为 1～31 的整数。");
  return { expression: `${minute} ${hour} ${form.monthDay} * *`, error: "" };
}

export function applyCronForm(value: Record<string, unknown>, form: CronForm): Record<string, unknown> {
  return { ...value, schedule: form, cron: compileCronForm(form).expression };
}

export function timezoneError(timezone: string): string {
  if (!timezone) return "";
  try {
    new Intl.DateTimeFormat("zh-CN", { timeZone: timezone });
    return "";
  } catch {
    return "时区无效，请重新选择。";
  }
}

export function formatScheduledTime(time: number, timezone: string): string {
  const formatter = new Intl.DateTimeFormat("sv-SE", {
    timeZone: timezone || undefined,
    year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  });
  return formatter.format(new Date(time));
}

export const cronChoices = {
  months: sequence(1, 12),
  hours: sequence(0, 24),
  minutes: sequence(0, 60),
  weekdays: [1, 2, 3, 4, 5, 6, 0],
  intervals: [1, 2, 3, 4, 6, 8, 12],
};
