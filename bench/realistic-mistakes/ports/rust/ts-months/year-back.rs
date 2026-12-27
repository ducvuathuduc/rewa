const DAYS: [i64; 12] = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

fn days_in_month(year: i64, month: i64) -> i64 {
    let leap = year % 4 == 0 && (year % 100 != 0 || year % 400 == 0);
    if month == 1 && leap {
        29
    } else {
        DAYS[month as usize]
    }
}

/// Year, month from 0 and day of a text such as 2024-01-31.
fn parse(date: &str) -> Option<(i64, i64, i64)> {
    let bytes = date.as_bytes();
    if bytes.len() != 10 || bytes[4] != b'-' || bytes[7] != b'-' {
        return None;
    }
    let number = |from: usize, to: usize| {
        bytes[from..to].iter().try_fold(0, |sum, byte| {
            byte.is_ascii_digit()
                .then(|| sum * 10 + i64::from(byte - b'0'))
        })
    };
    let (year, month, day) = (number(0, 4)?, number(5, 7)? - 1, number(8, 10)?);
    let valid = (0..12).contains(&month) && day >= 1 && day <= days_in_month(year, month);
    valid.then_some((year, month, day))
}

/// The same day some months later, or the last day of that month when it is shorter.
pub fn add_months(date: &str, months: f64) -> Result<String, (&'static str, String)> {
    let Some((year, month, day)) = parse(date) else {
        return Err(("RangeError", format!("not a date: {date}")));
    };
    if !months.is_finite() || months.fract() != 0.0 {
        return Err(("RangeError", "months must be a whole number".to_string()));
    }
    let index = (year * 12 + month) as f64 + months;
    if !(0.0..120000.0).contains(&index) {
        return Err(("RangeError", "the new date is out of range".to_string()));
    }
    let new_year = year + (month + months as i64) / 12;
    let new_month = (month + months as i64).rem_euclid(12);
    let new_day = day.min(days_in_month(new_year, new_month));
    Ok(format!("{new_year:04}-{:02}-{new_day:02}", new_month + 1))
}
