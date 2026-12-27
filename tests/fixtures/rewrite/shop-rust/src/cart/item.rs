use crate::cart::cart::discount;

#[derive(Debug, Clone, PartialEq)]
pub struct Item {
    pub name: String,
    pub price: f64,
    pub count: f64,
}

/// Reads `apple 1.5 x 3`. The last two words may be missing.
pub fn parse_item(line: &str) -> Result<Item, (&'static str, String)> {
    read(line).ok_or_else(|| ("Error", format!("not an item: {line}")))
}

fn read(line: &str) -> Option<Item> {
    let words: Vec<&str> = trim(line).split(' ').collect();
    let (name, price, count) = match words[..] {
        [name, price] => (name, price, "1"),
        [name, price, "x", count] => (name, price, count),
        _ => return None,
    };
    let word = !name.is_empty() && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_');
    let digits = |s: &str| !s.is_empty() && s.chars().all(|c| c.is_ascii_digit());
    let number = match price.split_once('.') {
        Some((whole, rest)) => digits(whole) && digits(rest),
        None => digits(price),
    };
    if !word || !number || !digits(count) {
        return None;
    }
    Some(Item { name: name.to_string(), price: price.parse().ok()?, count: count.parse().ok()? })
}

/// The white space of JavaScript: the one of Unicode, U+FEFF, and not U+0085.
fn trim(s: &str) -> &str {
    s.trim_matches(|c: char| c == '\u{feff}' || (c.is_whitespace() && c != '\u{85}'))
}

pub fn line_total(item: &Item) -> f64 {
    item.price * item.count * (1.0 - discount(item.count))
}
