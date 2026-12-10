//! 五字段 cron；预览与调度共用。独立实现，不复制参考源码。
use chrono::{
    DateTime, Datelike, Duration, Local, LocalResult, NaiveDate, TimeZone, Timelike,
};
#[cfg(test)]
use chrono::Utc;
use chrono_tz::Tz;
use serde_json::{json, Value};

#[derive(Debug, Clone)]
pub struct Cron {
    fields: [Vec<u32>; 5],
    day_star: bool,
    week_star: bool,
}
impl Cron {
    pub fn parse(expression: &str) -> Result<Self, String> {
        let words: Vec<_> = expression.split_whitespace().collect();
        if words.len() != 5 {
            return Err("cron 需要5字段（分 时 日 月 周），例如 0 18 * * 5".into());
        }
        let mut fields: [Vec<u32>; 5] = Default::default();
        for (i, (lo, hi, name)) in [
            (0, 59, "分钟"),
            (0, 23, "小时"),
            (1, 31, "日"),
            (1, 12, "月"),
            (0, 6, "周"),
        ]
        .iter()
        .enumerate()
        {
            fields[i] = parse_field(words[i], *lo, *hi)
                .map_err(|e| format!("{name}：{e}；例如 0 18 * * 5"))?;
        }
        Ok(Self {
            fields,
            day_star: words[2].starts_with('*'),
            week_star: words[4].starts_with('*'),
        })
    }
    fn matches_day(&self, date: NaiveDate) -> bool {
        let day = self.fields[2].contains(&date.day());
        let week = self.fields[4].contains(&date.weekday().num_days_from_sunday());
        self.fields[3].contains(&date.month())
            && if self.day_star || self.week_star {
                day && week
            } else {
                day || week
            }
    }
    pub fn matches<T: TimeZone>(&self, at: &DateTime<T>) -> bool {
        at.second() == 0
            && self.matches_day(at.date_naive())
            && self.fields[0].contains(&at.minute())
            && self.fields[1].contains(&at.hour())
    }
    /// 按本地日历枚举候选；32年覆盖5次闰日，且不扫描数百万分钟。
    /// DST不存在的时刻跳过；重复时刻按不同UTC计划时间保留。
    pub fn next_in<T: TimeZone>(
        &self,
        zone: &T,
        after: i64,
        count: usize,
    ) -> Result<Vec<i64>, String> {
        if count > 10 {
            return Err("预览最多10次".into());
        }
        if count == 0 {
            return Ok(Vec::new());
        }
        let after_date = zone
            .timestamp_millis_opt(after)
            .single()
            .ok_or("起点时间无效")?
            .date_naive();
        let mut out = Vec::new();
        for offset in 0..=(366 * 32) {
            let date = after_date
                .checked_add_signed(Duration::days(offset))
                .ok_or("日历范围超限")?;
            if !self.matches_day(date) {
                continue;
            }
            let mut day = Vec::new();
            for hour in &self.fields[1] {
                for minute in &self.fields[0] {
                    let naive = date.and_hms_opt(*hour, *minute, 0).ok_or("时间无效")?;
                    match zone.from_local_datetime(&naive) {
                        LocalResult::Single(t) => day.push(t.timestamp_millis()),
                        LocalResult::Ambiguous(a, b) => {
                            day.push(a.timestamp_millis());
                            day.push(b.timestamp_millis());
                        }
                        LocalResult::None => {}
                    }
                }
            }
            day.sort_unstable();
            day.dedup();
            for time in day {
                if time > after {
                    out.push(time);
                    if out.len() == count {
                        return Ok(out);
                    }
                }
            }
        }
        Ok(out)
    }
    pub fn next(&self, after: i64, count: usize) -> Result<Vec<i64>, String> {
        self.next_in(&Local, after, count)
    }
}
fn parse_field(text: &str, low: u32, high: u32) -> Result<Vec<u32>, String> {
    if text.is_empty()
        || !text
            .chars()
            .all(|c| c.is_ascii_digit() || "*,-/".contains(c))
    {
        return Err("包含非法字符".into());
    }
    let mut values = Vec::new();
    for item in text.split(',') {
        let parts: Vec<_> = item.split('/').collect();
        if parts.len() > 2 {
            return Err("步长格式无效".into());
        }
        let step = if parts.len() == 2 {
            parts[1].parse::<u32>().map_err(|_| "步长无效")?
        } else {
            1
        };
        if step == 0 || step > high - low + 1 {
            return Err("步长超出字段范围".into());
        }
        let (start, end) = if parts[0] == "*" {
            (low, high)
        } else {
            let range: Vec<_> = parts[0].split('-').collect();
            let start = range[0].parse::<u32>().map_err(|_| "取值无效")?;
            let end = match range.len() {
                1 => {
                    if parts.len() == 2 {
                        high
                    } else {
                        start
                    }
                }
                2 => range[1].parse::<u32>().map_err(|_| "范围无效")?,
                _ => return Err("范围无效".into()),
            };
            (start, end)
        };
        if start < low || end > high || start > end {
            return Err(format!("取值须在{low}～{high}"));
        }
        values.extend((start..=end).step_by(step as usize));
    }
    values.sort_unstable();
    values.dedup();
    if values.is_empty() {
        return Err("没有有效取值".into());
    }
    Ok(values)
}
fn timezone(timezone: &str) -> Result<Option<Tz>, String> {
    if timezone.is_empty() {
        return Ok(None);
    }
    timezone
        .parse::<Tz>()
        .map(Some)
        .map_err(|_| format!("时区无效：{timezone}；请选择有效的IANA时区"))
}

pub fn validate_timezone(value: &str) -> Result<(), String> {
    timezone(value).map(|_| ())
}

fn next_in_timezone(
    cron: &Cron,
    timezone_name: &str,
    after: i64,
    count: usize,
) -> Result<Vec<i64>, String> {
    match timezone(timezone_name)? {
        Some(zone) => cron.next_in(&zone, after, count),
        None => cron.next(after, count),
    }
}

pub fn next_for_config(config: &Value, after: i64, count: usize) -> Result<Vec<i64>, String> {
    let expression = config
        .get("cron")
        .and_then(Value::as_str)
        .ok_or("定时配置缺少cron表达式")?;
    let timezone_name = match config.get("timezone") {
        None => "",
        Some(Value::String(value)) => value,
        Some(_) => return Err("时区须为IANA名称字符串".into()),
    };
    let cron = Cron::parse(expression)?;
    next_in_timezone(&cron, timezone_name, after, count)
}

/// 调度游标必须指向实际存在的计划时间，不能把空预览当成已启用的定时。
pub fn next_required_for_config(config: &Value, after: i64) -> Result<i64, String> {
    next_for_config(config, after, 1)?
        .first()
        .copied()
        .ok_or_else(|| {
            "SCHEDULE_NO_OCCURRENCE：定时规则没有可执行日期，请调整月份、日期或星期选择".into()
        })
}

pub fn preview_in(expression: &str, timezone_name: &str, after: i64) -> Result<Value, String> {
    let cron = Cron::parse(expression)?;
    let times = next_in_timezone(&cron, timezone_name, after, 5)?;
    let timezone_label = if timezone_name.is_empty() {
        Local
            .timestamp_millis_opt(after)
            .single()
            .ok_or("起点时间无效")?
            .format("%Z %:z")
            .to_string()
    } else {
        timezone_name.to_string()
    };
    Ok(
        json!({"times":times,"timezone":timezone_label,
        "note":if times.is_empty(){"未来32年没有有效日期（不存在的日期会跳过）"}else{"仅在应用运行期间触发"}}),
    )
}

pub fn preview(expression: &str, after: i64) -> Result<Value, String> {
    preview_in(expression, "", after)
}
#[cfg(test)]
mod tests {
    use super::*;
    fn t(s: &str) -> i64 {
        DateTime::parse_from_rfc3339(s).unwrap().timestamp_millis()
    }
    #[test]
    fn cron_rejects_invalid() {
        for s in [
            "",
            "* * * *",
            "60 * * * *",
            "*/0 * * * *",
            "x * * * *",
            "1,,2 * * * *",
            "* * * * 7",
            "* * 4-2 * *",
        ] {
            assert!(Cron::parse(s).is_err(), "{s}");
        }
    }
    #[test]
    fn cron_leap_day_and_impossible_day() {
        let out = Cron::parse("0 9 29 2 *")
            .unwrap()
            .next_in(&Utc, t("2026-12-01T00:00:00Z"), 5)
            .unwrap();
        assert_eq!(
            out,
            vec![
                t("2028-02-29T09:00:00Z"),
                t("2032-02-29T09:00:00Z"),
                t("2036-02-29T09:00:00Z"),
                t("2040-02-29T09:00:00Z"),
                t("2044-02-29T09:00:00Z")
            ]
        );
        assert!(Cron::parse("* * * * *")
            .unwrap()
            .next(0, 0)
            .unwrap()
            .is_empty());
        assert!(Cron::parse("0 9 31 2 *")
            .unwrap()
            .next_in(&Utc, t("2026-12-01T00:00:00Z"), 5)
            .unwrap()
            .is_empty());
    }
    #[test]
    fn cron_standard_dom_dow_or_and_steps() {
        let c = Cron::parse("*/15 9-10 1 * 1").unwrap();
        assert!(c.matches(&Utc.timestamp_millis_opt(t("2026-12-07T09:15:00Z")).unwrap()));
        assert!(c.matches(&Utc.timestamp_millis_opt(t("2026-12-01T10:30:00Z")).unwrap()));
        assert!(!c.matches(&Utc.timestamp_millis_opt(t("2026-12-08T10:30:00Z")).unwrap()));
        assert_eq!(
            Cron::parse("5/20 * * * *").unwrap().fields[0],
            vec![5, 25, 45]
        );
    }
    #[test]
    fn cron_preview_is_strictly_after_and_sorted() {
        let out = Cron::parse("* * * * *")
            .unwrap()
            .next_in(&Utc, t("2026-12-31T23:59:30Z"), 5)
            .unwrap();
        assert_eq!(out[0], t("2027-01-01T00:00:00Z"));
        assert_eq!(out.len(), 5);
    }

    #[test]
    fn explicit_timezone_controls_preview_and_schedule() {
        let after = t("2026-12-07T00:00:00Z");
        let config = json!({"cron":"0 9 * * *","timezone":"Asia/Shanghai"});
        let times = next_for_config(&config, after, 5).unwrap();
        assert_eq!(times[0], t("2026-12-07T01:00:00Z"));
        let preview = preview_in("0 9 * * *", "Asia/Shanghai", after).unwrap();
        assert_eq!(preview["timezone"], "Asia/Shanghai");
        assert_eq!(preview["times"], json!(times));
        assert_eq!(
            next_for_config(&json!({"cron":"0 9 * * *","timezone":"UTC"}), after, 1)
                .unwrap(),
            vec![t("2026-12-07T09:00:00Z")]
        );
    }

    #[test]
    fn invalid_timezone_does_not_fall_back_to_local() {
        for zone in ["Mars/Base", "Asia/Shanghai ", "UTC+08:00"] {
            assert!(validate_timezone(zone).is_err(), "{zone}");
            assert!(preview_in("0 9 * * *", zone, 0).is_err(), "{zone}");
        }
        assert!(next_for_config(&json!({"cron":"0 9 * * *","timezone":8}), 0, 5)
            .is_err());
        assert!(validate_timezone("").is_ok());
        assert_eq!(
            next_for_config(&json!({"cron":"0 9 * * *"}), 0, 5).unwrap(),
            Cron::parse("0 9 * * *").unwrap().next(0, 5).unwrap()
        );
    }

    #[test]
    fn iana_dst_gap_skips_nonexistent_wall_time() {
        let times = next_for_config(
            &json!({"cron":"30 2 * * *","timezone":"America/New_York"}),
            t("2027-03-13T08:00:00Z"),
            2,
        )
        .unwrap();
        assert_eq!(
            times,
            vec![t("2027-03-15T06:30:00Z"), t("2027-03-16T06:30:00Z")]
        );
    }

    #[test]
    fn iana_dst_fold_keeps_both_utc_occurrences() {
        let config = json!({"cron":"30 1 * * *","timezone":"America/New_York"});
        assert_eq!(
            next_for_config(&config, t("2027-11-07T04:00:00Z"), 3).unwrap(),
            vec![
                t("2027-11-07T05:30:00Z"),
                t("2027-11-07T06:30:00Z"),
                t("2027-11-08T06:30:00Z")
            ]
        );
        assert_eq!(
            next_for_config(&config, t("2027-11-07T05:30:00Z"), 1).unwrap(),
            vec![t("2027-11-07T06:30:00Z")]
        );
    }

    #[test]
    fn schedule_requires_real_occurrence_but_skips_invalid_month_dates() {
        let after = t("2027-02-01T00:00:00Z");
        let impossible = json!({"cron":"0 9 31 2 *","timezone":"UTC"});
        assert!(next_for_config(&impossible, after, 5).unwrap().is_empty());
        assert!(next_required_for_config(&impossible, after)
            .unwrap_err()
            .starts_with("SCHEDULE_NO_OCCURRENCE"));

        let every_month = json!({"cron":"0 9 31 * *","timezone":"UTC"});
        assert_eq!(
            next_required_for_config(&every_month, after).unwrap(),
            t("2027-03-31T09:00:00Z")
        );
        // 日与周均指定时保留标准 OR 规则，二月31日不会屏蔽二月星期一。
        let monday_in_february = json!({"cron":"0 9 31 2 1","timezone":"UTC"});
        assert_eq!(
            next_required_for_config(&monday_in_february, after).unwrap(),
            t("2027-02-01T09:00:00Z")
        );
    }
}
