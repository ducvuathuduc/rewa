use crate::cart::item::{line_total, Item};
use crate::money::round::cents;

/// Ten or more of the same are cheaper.
pub fn discount(count: f64) -> f64 {
    if count >= 10.0 {
        0.1
    } else {
        0.0
    }
}

pub fn total(items: &[Item]) -> f64 {
    let mut sum = 0.0;
    for item in items {
        sum += line_total(item);
    }
    cents(sum)
}

pub fn names(items: &[Item]) -> Vec<String> {
    let mut all: Vec<String> = Vec::new();
    for item in items {
        if !all.contains(&item.name) {
            all.push(item.name.clone());
        }
    }
    all.sort_by(|a, b| a.encode_utf16().cmp(b.encode_utf16()));
    all
}
