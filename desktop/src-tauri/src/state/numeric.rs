use chrono::{DateTime, NaiveDate, TimeZone, Utc};
use serde_json::Value;

pub struct MetricCeiling;

impl MetricCeiling {
    pub const VALUE: i64 = 1_000_000_000_000;

    pub fn clamp(count: i64) -> i64 {
        count.clamp(0, Self::VALUE)
    }

    pub fn clamp_opt(count: Option<i64>) -> Option<i64> {
        count.map(Self::clamp)
    }

    /// Mirrors Swift `MetricCeiling.clamp(_ number: NSNumber?)`.
    pub fn clamp_json(value: Option<&Value>) -> Option<i64> {
        let val = value?;
        let num = val.as_number()?;
        if let Some(i) = num.as_i64() {
            return Some(Self::clamp(i));
        }
        if let Some(u) = num.as_u64() {
            return Some(if u >= Self::VALUE as u64 {
                Self::VALUE
            } else {
                u as i64
            });
        }
        if let Some(f) = num.as_f64() {
            if !f.is_finite() {
                return Some(if f > 0.0 { Self::VALUE } else { 0 });
            }
            if f >= Self::VALUE as f64 {
                return Some(Self::VALUE);
            }
            if f <= 0.0 {
                return Some(0);
            }
            return Some(Self::clamp(f as i64));
        }
        None
    }
}

pub struct ChineseNumberParser;

impl ChineseNumberParser {
    pub fn parse_int(raw: &str, field_name: &str) -> Result<i64, String> {
        let trimmed = raw
            .replace(['\u{3000}', '\u{00A0}'], " ")
            .trim()
            .to_string();
        if trimmed.is_empty() {
            return Err(format!("{field_name}不能为空"));
        }
        if trimmed.starts_with('-') {
            return Err(format!("{field_name}不能为负数：「{trimmed}」"));
        }

        let mut normalized = trimmed.replace([',', '，'], "").trim().to_string();
        if let Some(rest) = normalized.strip_prefix('+') {
            normalized = rest.trim().to_string();
        }
        if normalized.is_empty() {
            return Err(format!("{field_name}格式无效：「{trimmed}」"));
        }

        let (shift_places, has_unit, body_raw) = if let Some(rest) = normalized
            .strip_suffix('万')
            .or_else(|| normalized.strip_suffix('w'))
            .or_else(|| normalized.strip_suffix('W'))
        {
            (4usize, true, rest)
        } else if let Some(rest) = normalized
            .strip_suffix('千')
            .or_else(|| normalized.strip_suffix('k'))
            .or_else(|| normalized.strip_suffix('K'))
        {
            (3usize, true, rest)
        } else {
            (0usize, false, normalized.as_str())
        };

        let body = body_raw.trim();
        if !is_valid_unsigned_decimal(body) {
            return Err(format!(
                "{field_name}格式无效「{trimmed}」，请填写整数或如 1.2万 / 12,345 / 1.2w"
            ));
        }
        if !has_unit && body.contains('.') {
            return Err(format!(
                "{field_name}需要整数或带「万/w」单位：「{trimmed}」"
            ));
        }

        let scaled = scale_decimal_and_round_half_up(body, shift_places)
            .ok_or_else(|| format!("{field_name}超出有效整数范围：「{trimmed}」"))?;

        if scaled > MetricCeiling::VALUE as u128 {
            return Err(format!("{field_name}超出有效整数范围：「{trimmed}」"));
        }
        Ok(scaled as i64)
    }

    pub fn parse_optional_int(raw: &str, field_name: &str) -> Result<Option<i64>, String> {
        let trimmed = raw
            .replace(['\u{3000}', '\u{00A0}'], " ")
            .trim()
            .to_string();
        if trimmed.is_empty() {
            return Ok(None);
        }
        Self::parse_int(&trimmed, field_name).map(Some)
    }

    pub fn parse_json_int(
        value: Option<&Value>,
        field_name: &str,
        required: bool,
    ) -> Result<Option<i64>, String> {
        match value {
            None | Some(Value::Null) => {
                if required {
                    Err(format!("{field_name}不能为空"))
                } else {
                    Ok(None)
                }
            }
            Some(Value::String(s)) => {
                if required {
                    Self::parse_int(s, field_name).map(Some)
                } else {
                    Self::parse_optional_int(s, field_name)
                }
            }
            Some(Value::Bool(_)) => Err(format!("{field_name}不能为布尔值")),
            Some(Value::Number(num)) => {
                if let Some(i) = num.as_i64() {
                    if i < 0 {
                        return Err(format!("{field_name}必须为非负整数"));
                    }
                    if i > MetricCeiling::VALUE {
                        return Err(format!("{field_name}超出有效整数范围：{num}"));
                    }
                    return Ok(Some(i));
                }
                if let Some(u) = num.as_u64() {
                    if u > MetricCeiling::VALUE as u64 {
                        return Err(format!("{field_name}超出有效整数范围：{num}"));
                    }
                    return Ok(Some(u as i64));
                }
                if let Some(f) = num.as_f64() {
                    if f < 0.0 || !f.is_finite() || f.fract() != 0.0 {
                        return Err(format!("{field_name}必须为非负整数"));
                    }
                    if f > MetricCeiling::VALUE as f64 {
                        return Err(format!("{field_name}超出有效整数范围：{num}"));
                    }
                    return Ok(Some(f as i64));
                }
                Err(format!("{field_name}类型无效"))
            }
            _ => Err(format!("{field_name}类型无效")),
        }
    }

    pub fn normalize_date(raw: &str) -> Result<String, String> {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            return Err("日期不能为空，请使用 YYYY-MM-DD 格式".into());
        }
        let date_part = trimmed
            .split(['T', ' '])
            .next()
            .unwrap_or(trimmed)
            .replace('/', "-");
        let pieces: Vec<&str> = date_part.split('-').collect();
        if pieces.len() != 3
            || pieces[0].len() != 4
            || !(1..=2).contains(&pieces[1].len())
            || !(1..=2).contains(&pieces[2].len())
            || !pieces
                .iter()
                .all(|p| p.bytes().all(|b| b.is_ascii_digit()))
        {
            return Err(format!("日期格式无效「{trimmed}」，需要 YYYY-MM-DD"));
        }
        let year: i32 = pieces[0]
            .parse()
            .map_err(|_| format!("日期格式无效「{trimmed}」，需要 YYYY-MM-DD"))?;
        let month: u32 = pieces[1]
            .parse()
            .map_err(|_| format!("日期格式无效「{trimmed}」，需要 YYYY-MM-DD"))?;
        let day: u32 = pieces[2]
            .parse()
            .map_err(|_| format!("日期格式无效「{trimmed}」，需要 YYYY-MM-DD"))?;
        if !(2000..=2100).contains(&year) {
            return Err(format!("日期格式无效「{trimmed}」，需要 YYYY-MM-DD"));
        }
        let valid = NaiveDate::from_ymd_opt(year, month, day)
            .ok_or_else(|| format!("日期不存在「{trimmed}」，请检查月份或天数"))?;
        Ok(valid.format("%Y-%m-%d").to_string())
    }
}

fn is_valid_unsigned_decimal(body: &str) -> bool {
    if body.is_empty() {
        return false;
    }
    if let Some((int_part, frac_part)) = body.split_once('.') {
        if frac_part.is_empty() || !frac_part.bytes().all(|b| b.is_ascii_digit()) {
            return false;
        }
        int_part.bytes().all(|b| b.is_ascii_digit())
    } else {
        body.bytes().all(|b| b.is_ascii_digit())
    }
}

fn scale_decimal_and_round_half_up(body: &str, shift_places: usize) -> Option<u128> {
    let (int_part, frac_part) = match body.split_once('.') {
        Some((i, f)) => (i, f),
        None => (body, ""),
    };
    let mut digits = String::with_capacity(int_part.len() + frac_part.len() + shift_places);
    digits.push_str(int_part);

    let frac_bytes = frac_part.as_bytes();
    let take_from_frac = shift_places.min(frac_bytes.len());
    digits.push_str(&frac_part[..take_from_frac]);
    for _ in take_from_frac..shift_places {
        digits.push('0');
    }

    let trimmed = digits.trim_start_matches('0');
    let mut val: u128 = if trimmed.is_empty() {
        0
    } else {
        if trimmed.len() > 38 {
            return None;
        }
        trimmed.parse().ok()?
    };

    if let Some(&next_digit) = frac_bytes.get(take_from_frac) {
        if next_digit >= b'5' {
            val = val.checked_add(1)?;
        }
    }
    Some(val)
}

/// Parses either a numeric epoch timestamp (seconds) or an ISO-8601 RFC3339 string.
pub fn parse_flexible_date(value: Option<&Value>) -> Option<DateTime<Utc>> {
    let val = value?;
    if let Some(secs) = val.as_f64() {
        if !secs.is_finite() {
            return None;
        }
        let whole = secs.trunc() as i64;
        let nanos = ((secs.fract() * 1_000_000_000.0).round() as i64).clamp(-999_999_999, 999_999_999);
        if nanos >= 0 {
            return Utc.timestamp_opt(whole, nanos as u32).single();
        } else {
            return Utc
                .timestamp_opt(whole - 1, (1_000_000_000 + nanos) as u32)
                .single();
        }
    }
    if let Some(s) = val.as_str() {
        if let Ok(dt) = DateTime::parse_from_rfc3339(s) {
            return Some(dt.with_timezone(&Utc));
        }
    }
    None
}

pub fn format_iso_utc_seconds(dt: DateTime<Utc>) -> String {
    dt.format("%Y-%m-%dT%H:%M:%SZ").to_string()
}

pub fn format_iso_utc_millis(dt: DateTime<Utc>) -> String {
    dt.format("%Y-%m-%dT%H:%M:%S%.3fZ").to_string()
}

pub fn is_valid_civil_day(raw: &str) -> bool {
    let trimmed = raw.trim();
    let b = trimmed.as_bytes();
    if b.len() != 10
        || b[4] != b'-'
        || b[7] != b'-'
        || !b
            .iter()
            .enumerate()
            .all(|(i, c)| i == 4 || i == 7 || c.is_ascii_digit())
    {
        return false;
    }
    NaiveDate::parse_from_str(trimmed, "%Y-%m-%d").is_ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn metric_ceiling_and_chinese_parser_boundaries() {
        assert_eq!(MetricCeiling::clamp(-10), 0);
        assert_eq!(MetricCeiling::clamp(0), 0);
        assert_eq!(MetricCeiling::clamp(MetricCeiling::VALUE), MetricCeiling::VALUE);
        assert_eq!(
            MetricCeiling::clamp(MetricCeiling::VALUE + 1),
            MetricCeiling::VALUE
        );
        assert_eq!(
            MetricCeiling::clamp_json(Some(&json!(1_500_000_000_000.0))),
            Some(MetricCeiling::VALUE)
        );
        assert_eq!(MetricCeiling::clamp_json(Some(&json!(-5))), Some(0));

        assert_eq!(ChineseNumberParser::parse_int("1.2万", "粉丝数"), Ok(12_000));
        assert_eq!(ChineseNumberParser::parse_int("3.5w", "粉丝数"), Ok(35_000));
        assert_eq!(ChineseNumberParser::parse_int("2.5千", "粉丝数"), Ok(2_500));
        assert_eq!(ChineseNumberParser::parse_int("8k", "粉丝数"), Ok(8_000));
        assert_eq!(
            ChineseNumberParser::parse_int("12,345", "粉丝数"),
            Ok(12_345)
        );
        assert_eq!(
            ChineseNumberParser::parse_int(" 9.84万 ", "粉丝数"),
            Ok(98_400)
        );
        assert!(ChineseNumberParser::parse_int("-5万", "粉丝数").is_err());
        assert!(ChineseNumberParser::parse_int("1.5", "粉丝数").is_err());
        assert!(ChineseNumberParser::parse_int("100000001万", "粉丝数").is_err());
        assert!(ChineseNumberParser::parse_int("", "粉丝数").is_err());

        assert_eq!(
            ChineseNumberParser::parse_optional_int("  ", "播放"),
            Ok(None)
        );
        assert_eq!(
            ChineseNumberParser::normalize_date("2026/11/5T09:00:00Z"),
            Ok("2026-11-05".into())
        );
        assert!(ChineseNumberParser::normalize_date("2026-02-30").is_err());
        assert!(ChineseNumberParser::normalize_date("1999-12-31").is_err());
    }
}
