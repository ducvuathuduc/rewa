//! The sample library of tests/fixtures/kits in Rust.

use std::collections::HashMap;
use std::fmt;

#[derive(Debug, Clone)]
pub struct Line {
    pub name: String,
    pub quantity: f64,
    pub price: f64,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Range {
    pub start: i64,
    pub end: i64,
}

#[derive(Debug, Clone, PartialEq)]
pub enum SampleError {
    Invalid(String),
    Range(String),
}

impl fmt::Display for SampleError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            SampleError::Invalid(m) | SampleError::Range(m) => f.write_str(m),
        }
    }
}

impl std::error::Error for SampleError {}

pub fn slug(title: &str, max: Option<f64>) -> String {
    let mut out = String::new();
    for c in title.chars() {
        let c = c.to_ascii_lowercase();
        if c.is_ascii_lowercase() || c.is_ascii_digit() {
            out.push(c);
        } else if !out.is_empty() && !out.ends_with('-') {
            out.push('-');
        }
    }
    if let Some(max) = max {
        if out.len() as f64 > max {
            out.truncate(max.max(0.0) as usize);
        }
    }
    if out.ends_with('-') {
        out.pop();
    }
    out
}

pub fn median(values: &[f64]) -> Option<f64> {
    let mut sorted: Vec<f64> = values.iter().copied().filter(|v| v.is_finite()).collect();
    sorted.sort_by(|a, b| a.partial_cmp(b).unwrap());
    let mid = sorted.len() / 2;
    match sorted.len() {
        0 => None,
        n if n % 2 == 1 => Some(sorted[mid]),
        _ => Some((sorted[mid - 1] + sorted[mid]) / 2.0),
    }
}

pub fn word_count(text: &str) -> HashMap<String, u32> {
    let mut counts = HashMap::new();
    for word in text.split(' ').filter(|w| !w.is_empty()) {
        *counts.entry(word.to_string()).or_insert(0) += 1;
    }
    counts
}

pub fn parse_range(spec: &str) -> Result<Range, SampleError> {
    let number = |s: &str| if (1..=9).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_digit()) { s.parse::<i64>().ok() } else { None };
    let (start, end) = spec
        .split_once('-')
        .and_then(|(a, b)| Some((number(a)?, number(b)?)))
        .ok_or_else(|| SampleError::Invalid(format!("invalid range: {spec}")))?;
    if start > end {
        return Err(SampleError::Range(format!("range ends before it starts: {start} > {end}")));
    }
    Ok(Range { start, end })
}

pub fn total(lines: &[Line], discount: Option<f64>) -> f64 {
    let sum = lines.iter().fold(0.0, |sum, l| sum + l.quantity * l.price);
    sum - sum * discount.unwrap_or(0.0)
}

pub fn chunk(items: &[String], size: f64) -> Result<Vec<Vec<String>>, SampleError> {
    if !(size >= 1.0) {
        return Err(SampleError::Range("size must be at least 1".to_string()));
    }
    Ok(items.chunks(size.floor() as usize).map(|c| c.to_vec()).collect())
}

pub fn rotate(items: &mut Vec<f64>) {
    if !items.is_empty() {
        items.rotate_left(1);
    }
}

pub fn initials(name: Option<&str>) -> Option<String> {
    Some(name?.split(' ').filter_map(|w| w.chars().next()).collect())
}

pub fn digit_sum(n: i64) -> i64 {
    n.to_string().bytes().filter(|b| *b != b'-').map(|b| i64::from(b - b'0')).sum()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn slugs() {
        assert_eq!(slug("Hello, World", None), "hello-world");
        assert_eq!(slug("Hello, World", Some(5.0)), "hello");
    }

    #[test]
    fn medians() {
        assert_eq!(median(&[3.0, 1.0, 2.0]), Some(2.0));
        assert_eq!(median(&[4.0, 1.0]), Some(2.5));
        assert_eq!(median(&[]), None);
    }

    #[test]
    fn words() {
        assert_eq!(word_count("a b a")["a"], 2);
    }

    #[test]
    fn ranges() {
        assert_eq!(parse_range("1-5").unwrap(), Range { start: 1, end: 5 });
        assert!(parse_range("5-1").is_err());
        assert!(parse_range("x").is_err());
    }

    #[test]
    fn others() {
        assert_eq!(chunk(&["a".to_string(), "b".to_string(), "c".to_string()], 2.0).unwrap().len(), 2);
        assert_eq!(initials(Some("Ada Lovelace")), Some("AL".to_string()));
        assert_eq!(initials(None), None);
        assert_eq!(digit_sum(-123), 6);
        let mut xs = vec![1.0, 2.0, 3.0];
        rotate(&mut xs);
        assert_eq!(xs, [2.0, 3.0, 1.0]);
    }
}
