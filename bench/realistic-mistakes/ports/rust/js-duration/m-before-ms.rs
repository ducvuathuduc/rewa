const UNITS: [(&str, f64); 5] = [
    ("d", 86400000.0),
    ("h", 3600000.0),
    ("m", 60000.0),
    ("s", 1000.0),
    ("ms", 1.0),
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
    let mut total = 0.0;
    while !rest.is_empty() {
        let digits = rest
            .find(|c: char| !c.is_ascii_digit())
            .unwrap_or(rest.len());
        let (count, tail) = rest.split_at(digits);
        let count: f64 = count.parse().map_err(|_| bad())?;
        let (unit, factor) = UNITS
            .iter()
            .find(|(unit, _)| tail.starts_with(unit))
            .ok_or_else(bad)?;
        total += count * factor;
        rest = &tail[unit.len()..];
    }
    Ok(total)
}
