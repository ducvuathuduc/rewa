const UNITS: [(&str, u32); 5] = [
    ("ms", 1),
    ("s", 1000),
    ("m", 60000),
    ("h", 3600000),
    ("d", 86400000),
];

/// White space as JavaScript sees it.
fn is_space(c: char) -> bool {
    c == '\u{feff}' || (c != '\u{85}' && c.is_whitespace())
}

/// Milliseconds of a duration: "1h30m" gives 5400000.
pub fn parse_duration(text: &str) -> Result<f64, (&'static str, String)> {
    let input = text.trim_matches(is_space);
    if input.is_empty() {
        return Err(("SyntaxError", "empty duration".to_string()));
    }
    let bad = || ("SyntaxError", format!("bad duration: {input}"));
    let mut rest = input;
    let mut total: u32 = 0;
    while !rest.is_empty() {
        let digits = rest
            .find(|c: char| !c.is_ascii_digit())
            .unwrap_or(rest.len());
        let (count, tail) = rest.split_at(digits);
        let count: u32 = count.parse().map_err(|_| bad())?;
        let (unit, factor) = UNITS
            .iter()
            .find(|(unit, _)| tail.starts_with(unit))
            .ok_or_else(bad)?;
        total = total.wrapping_add(count.wrapping_mul(*factor));
        rest = &tail[unit.len()..];
    }
    Ok(f64::from(total))
}
