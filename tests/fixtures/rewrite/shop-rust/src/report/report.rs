use crate::cart::cart::total;
use crate::cart::item::{line_total, parse_item};
use crate::money::round::money;
use crate::names::labels::{EMPTY, TOTAL, WIDTH};

pub fn report(lines: &[String], symbol: &str) -> Result<String, (&'static str, String)> {
    let blank = |s: &str| s.chars().all(|c| c == '\u{feff}' || (c.is_whitespace() && c != '\u{85}'));
    let mut items = Vec::new();
    for line in lines.iter().filter(|l| !blank(l)) {
        items.push(parse_item(line)?);
    }
    if items.is_empty() {
        return Ok(EMPTY.to_string());
    }
    let row = |name: &str, amount: f64| format!("{name:<WIDTH$}{}", money(amount, symbol));
    let mut rows: Vec<String> = items.iter().map(|i| row(&i.name, line_total(i))).collect();
    rows.push(row(TOTAL, total(&items)));
    Ok(rows.join("\n"))
}
