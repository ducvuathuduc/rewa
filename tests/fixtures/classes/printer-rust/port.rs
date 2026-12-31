pub struct Shelf { pub words: Vec<String> }
impl Shelf {
    pub fn new(words: &[String]) -> Shelf { Shelf { words: words.to_vec() } }
    pub fn size(&mut self) -> i64 { self.words.len() as i64 }
    pub fn longest(&mut self) -> String {
        let mut best = String::new();
        for w in &self.words { if w.chars().count() > best.chars().count() { best = w.clone(); } }
        best
    }
}

pub struct Pile { pub words: Vec<String> }
impl Pile {
    pub fn new(words: &[String]) -> Pile { Pile { words: words.to_vec() } }
    pub fn top(&mut self) -> String { self.words.last().cloned().unwrap_or("-".to_string()) }
}

pub struct Page;
impl Page {
    pub fn height(rows: i64) -> i64 { if 0 < rows && rows < 1000 { rows * 12 } else { 0 } }
}

pub struct Font;
impl Font {
    pub fn info(name: &str, short: Option<bool>) -> String {
        let up = name.to_uppercase();
        if short.unwrap_or(false) { up.chars().take(3).collect() } else { up }
    }
    pub fn height(name: &str) -> i64 { name.chars().count() as i64 + 1 }
}

/// text[:end] of Python
fn cut(text: &str, end: i64) -> String {
    let all = text.chars().count() as i64;
    text.chars().take(if end < 0 { all.saturating_add(end).max(0) } else { end } as usize).collect()
}

pub fn framed(text: &str, width: Option<i64>, fill: Option<&str>) -> String { cut(&format!("{text}{}", fill.unwrap_or("*")), width.unwrap_or(5)) }

pub fn draw(text: &str, width: Option<i64>, fill: Option<&str>) -> String { framed(text, width, fill) }

pub fn label(text: &str, limit: Option<i64>, case: Option<&str>, loud: Option<bool>) -> Result<String, (&'static str, String)> {
    if let Some(other) = case { if other != "upper" && other != "lower" { return Err(("ValueError", format!("case: {other}"))); } }
    let mut out = cut(text, limit.unwrap_or(8));
    if loud.unwrap_or(false) { out.push('!'); }
    Ok(match case { Some("upper") => out.to_uppercase(), Some("lower") => out.to_lowercase(), _ => out })
}

pub fn quoted(text: &str) -> String {
    let mut out = String::new();
    let mut rest = text;
    while let Some(from) = rest.find('"') {
        let Some(to) = rest[from + 1..].find('"') else { break };
        let end = from + to + 2;
        out.push_str(&rest[..from].replace(' ', "_"));
        out.push_str(&rest[from..end]);
        rest = &rest[end..];
    }
    out.push_str(&rest.replace(' ', "_"));
    out
}

pub fn ticket(text: &str) -> String { format!("{text}00000000") }
pub fn coupon(text: &str) -> String { format!("{text}ABCDEF") }
pub fn marked(text: &str) -> String { text.replace(' ', "+") }
