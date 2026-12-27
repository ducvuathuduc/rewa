fn is_leap(year: i64) -> bool {
    year % 4 == 0 && (year % 100 != 0 || year % 400 == 0)
}

fn days_in_month(year: i64, month: i64) -> i64 {
    match month {
        2 if is_leap(year) => 29,
        2 => 28,
        4 | 6 | 9 | 11 => 30,
        _ => 31,
    }
}

/// Days before the first of January of a year, with 1 for 0001-01-01.
fn days_before(year: i64) -> i64 {
    let y = year - 1;
    y * 365 + y / 4 - y / 100 + y / 400
}

fn parse(day: &str) -> Option<(i64, i64, i64)> {
    let bytes = day.as_bytes();
    if bytes.len() != 10 || bytes[4] != b'-' || bytes[7] != b'-' {
        return None;
    }
    let number = |from: usize, to: usize| {
        bytes[from..to].iter().try_fold(0, |sum, byte| {
            byte.is_ascii_digit()
                .then(|| sum * 10 + i64::from(byte - b'0'))
        })
    };
    let (year, month, date) = (number(0, 4)?, number(5, 7)?, number(8, 10)?);
    let valid =
        year >= 1 && (1..=12).contains(&month) && date >= 1 && date <= days_in_month(year, month);
    valid.then_some((year, month, date))
}

/// The week of a day: "2024-06-15" gives "2024-W24".
pub fn iso_week(day: &str) -> Result<String, (&'static str, String)> {
    let Some((year, month, date)) = parse(day) else {
        return Err(("ValueError", format!("not a date: {day}")));
    };
    let day_of_year = (1..month).map(|m| days_in_month(year, m)).sum::<i64>() + date;
    // Monday is 0. The Thursday of a week decides the year and the number of the week.
    let weekday = (days_before(year) + day_of_year - 1) % 7;
    let mut thursday = day_of_year - weekday + 3;
    let mut week_year = year;
    let length = |year: i64| if is_leap(year) { 366 } else { 365 };
    if thursday < 1 {
        week_year -= 1;
        thursday += length(week_year);
    } else if thursday > length(year) {
        thursday -= length(year);
        week_year += 1;
    }
    let week = (thursday - 1) / 7 + 1;
    Ok(format!("{week_year}-W{week:02}"))
}
