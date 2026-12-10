import { useEffect, useId, useState } from "react";
import { cronPreview } from "./api";
import { applyCronForm, compileCronForm, cronChoices, defaultCronForm, formatScheduledTime, readCronForm, timezoneError, type CronForm, type CronFrequency } from "./cron-form";

export function CronEditor({ value, onChange, disabled }: { value: Record<string, unknown>; onChange: (value: Record<string, unknown>) => void; disabled: boolean }) {
  const prefix = useId();
  const trigger = String(value.trigger ?? "manual");
  const form = readCronForm(value);
  const expression = typeof value.cron === "string" ? value.cron : compileCronForm(form ?? defaultCronForm()).expression;
  const timezone = typeof value.timezone === "string" ? value.timezone : "";
  const localZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const zoneOptions = [...new Set(["", "Asia/Shanghai", "Europe/Paris", "UTC", localZone, timezone].filter(zone => typeof zone === "string"))];
  const formError = form ? compileCronForm(form).error : "";
  const validationError = timezoneError(timezone) || formError || (!expression.trim() ? "请补全定时配置。" : "");
  const [preview, setPreview] = useState<{ times: number[]; timezone: string; note: string } | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const patch = (change: Record<string, unknown>) => onChange({ ...value, ...change });
  const updateForm = (change: Partial<CronForm>) => onChange(applyCronForm(value, { ...(form ?? defaultCronForm()), ...change }));
  useEffect(() => {
    setPreview(null);
    setError("");
    setLoading(false);
    if (trigger !== "cron" || validationError) return;
    let live = true;
    setLoading(true);
    const timer = window.setTimeout(() => {
      void cronPreview(expression, timezone || undefined)
        .then(result => { if (live) setPreview(result); })
        .catch(cause => { if (live) setError(String(cause)); })
        .finally(() => { if (live) setLoading(false); });
    }, 240);
    return () => { live = false; clearTimeout(timer); };
  }, [trigger, expression, timezone, validationError]);
  return <fieldset className="orch-fields orch-schedule" disabled={disabled}>
    <div className="orch-field"><label>执行方式</label><div className="orch-radio orch-trigger-options">
      {[["manual", "手动执行"], ["cron", "定时执行"]].map(([key, label]) => <label key={key}><input type="radio" name={`${prefix}-trigger`} value={key} checked={trigger === key} onChange={() => {
        if (key === "cron" && value.cron == null) onChange({ ...applyCronForm(value, form ?? defaultCronForm()), trigger: key });
        else patch({ trigger: key });
      }} />{label}</label>)}
    </div></div>
    {trigger === "cron" && <>
      <div className="orch-field"><label htmlFor={`${prefix}-frequency`}>重复频率</label><select id={`${prefix}-frequency`} aria-label="重复频率" value={form?.frequency ?? "legacy"} onChange={event => updateForm({ frequency: event.target.value as CronFrequency })}>
        {!form && <option value="legacy" disabled>保留现有定时规则</option>}
        <option value="daily">每天</option><option value="weekly">每周</option><option value="monthly">每月</option><option value="interval">每隔数小时</option><option value="custom">自定义组合</option>
      </select>{!form && <span className="orch-hint">当前规则保留不变。选择重复频率后，可用表单重新配置。</span>}</div>
      {form && <>
        {(form.frequency === "weekly" || form.frequency === "custom") && <div className="orch-field"><label>星期</label><div className="orch-weekdays" role="group" aria-label="星期">
          {cronChoices.weekdays.map((day, index) => <label key={day}><input type="checkbox" aria-label={`星期${["一", "二", "三", "四", "五", "六", "日"][index]}`} checked={form.days.includes(day)} onChange={event => updateForm({ days: event.target.checked ? [...form.days, day] : form.days.filter(value => value !== day) })} />{["一", "二", "三", "四", "五", "六", "日"][index]}</label>)}
        </div></div>}
        {form.frequency === "monthly" && <div className="orch-field"><label htmlFor={`${prefix}-month-day`}>每月几号</label><input id={`${prefix}-month-day`} type="number" min={1} max={31} step={1} value={form.monthDay || ""} onChange={event => updateForm({ monthDay: Number(event.target.value) })} /><span className="orch-hint">不存在的日期自动跳过。</span></div>}
        {form.frequency === "interval" ? <div className="orch-field"><label htmlFor={`${prefix}-interval`}>每隔几小时</label><select id={`${prefix}-interval`} aria-label="间隔小时" value={form.interval} onChange={event => updateForm({ interval: Number(event.target.value) })}>
          {!cronChoices.intervals.includes(form.interval) && <option value={form.interval}>{form.interval} 小时（原配置）</option>}
          {cronChoices.intervals.map(hours => <option key={hours} value={hours}>{hours} 小时</option>)}
        </select></div> : form.frequency === "custom" ? <>
          <div className="orch-fields-row"><div className="orch-field"><label htmlFor={`${prefix}-months`}>月份</label><select id={`${prefix}-months`} multiple size={4} value={form.months.map(String)} onChange={event => updateForm({ months: Array.from(event.currentTarget.selectedOptions, option => Number(option.value)) })}>{cronChoices.months.map(month => <option key={month} value={month}>{month} 月</option>)}</select></div><div className="orch-field"><label htmlFor={`${prefix}-hours`}>小时</label><select id={`${prefix}-hours`} multiple size={4} value={form.hours.map(String)} onChange={event => updateForm({ hours: Array.from(event.currentTarget.selectedOptions, option => Number(option.value)) })}>{cronChoices.hours.map(hour => <option key={hour} value={hour}>{hour} 时</option>)}</select></div></div>
          <div className="orch-field"><label htmlFor={`${prefix}-minutes`}>分钟</label><select id={`${prefix}-minutes`} multiple size={4} value={form.minutes.map(String)} onChange={event => updateForm({ minutes: Array.from(event.currentTarget.selectedOptions, option => Number(option.value)) })}>{cronChoices.minutes.map(minute => <option key={minute} value={minute}>{minute} 分</option>)}</select><span className="orch-hint">按住 Ctrl 或 Command 可选择多项。</span></div>
        </> : <div className="orch-field"><label htmlFor={`${prefix}-time`}>执行时间</label><input id={`${prefix}-time`} type="time" value={form.time} onChange={event => updateForm({ time: event.target.value })} /></div>}
      </>}
      <div className="orch-field"><label htmlFor={`${prefix}-timezone`}>时区</label><select id={`${prefix}-timezone`} value={timezone} onChange={event => patch({ timezone: event.target.value })}>{zoneOptions.map(zone => <option key={zone} value={zone}>{zone || `本机时区${localZone ? `（${localZone}）` : ""}`}</option>)}</select></div>
      <div className="orch-note">仅在应用运行期间触发。</div>
      <div className="orch-schedule-preview"><h3>接下来 5 次运行 <small>按所选时区</small></h3>
        {validationError ? <p className="orch-error" role="alert">{validationError}</p> : error ? <p className="orch-error" role="alert">{error}</p> : loading ? <p className="orch-hint" role="status">计算时间…</p> : preview && <>
          <ol className="orch-next-runs">{preview.times.map((time, index) => <li key={time}><span>{index + 1}</span><time dateTime={new Date(time).toISOString()}>{formatScheduledTime(time, timezone)}</time></li>)}</ol>
          {!preview.times.length && <p className="orch-hint">{preview.note || "搜索范围内没有匹配日期，不存在的日期会跳过。"}</p>}
        </>}
      </div>
      <details className="orch-cron-expression"><summary>生成的 cron 表达式</summary><div className="orch-readonly-code" aria-label="cron 表达式">{expression || "配置未完整"}</div></details>
    </>}
    {trigger === "cron" && <details className="orch-schedule-policy"><summary>运行策略</summary>
      <div className="orch-field"><label htmlFor={`${prefix}-catchup`}>错过运行</label><select id={`${prefix}-catchup`} value={String(value.catchUp ?? "skip")} onChange={event => patch({ catchUp: event.target.value })}><option value="skip">跳过</option><option value="once">补跑一次</option></select></div>
      <div className="orch-field"><label htmlFor={`${prefix}-overlap`}>运行重叠</label><select id={`${prefix}-overlap`} value={String(value.overlap ?? "skip")} onChange={event => patch({ overlap: event.target.value })}><option value="skip">跳过本次</option><option value="queue">排队</option></select></div>
      {value.overlap === "queue" && <div className="orch-field"><label htmlFor={`${prefix}-queue`}>排队上限</label><input id={`${prefix}-queue`} type="number" min={1} max={100} value={Number(value.queueLimit ?? 1)} onChange={event => patch({ queueLimit: Number(event.target.value) })} /></div>}
      <div className="orch-field"><label htmlFor={`${prefix}-timeout`}>最长运行（分钟）</label><input id={`${prefix}-timeout`} type="number" min={1} max={1440} value={Number(value.maxRunMinutes ?? 120)} onChange={event => patch({ maxRunMinutes: Number(event.target.value) })} /></div>
      <div className="orch-field"><label htmlFor={`${prefix}-parallel`}>项目并发槽</label><input id={`${prefix}-parallel`} type="number" min={1} max={8} value={Number(value.parallelism ?? 2)} onChange={event => patch({ parallelism: Number(event.target.value) })} /><span className="orch-hint">超过槽数的就绪节点等待执行；单节点超时在执行节点设置。</span></div>
    </details>}
  </fieldset>;
}
