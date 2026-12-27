pub struct SlugOptions {
    pub separator: Option<String>,
    pub max_length: Option<f64>,
}

/// A part of a web address for a title: "Hello, World!" gives "hello-world".
pub fn slugify(title: &str, options: Option<&SlugOptions>) -> String {
    let separator = options.and_then(|o| o.separator.as_deref()).unwrap_or("-");
    let max_length = options.and_then(|o| o.max_length).unwrap_or(40.0);
    let lower = title.to_lowercase();
    let words: Vec<&str> = lower
        .split(|c: char| !(c.is_ascii_lowercase() || c.is_ascii_digit()))
        .filter(|word| !word.is_empty())
        .collect();
    let slug = words.join(separator);
    let units: Vec<u16> = slug.encode_utf16().collect();
    if max_length > 0.0 && units.len() as f64 > max_length {
        let cut = String::from_utf16_lossy(&units[..max_length as usize]);
        return cut.trim_end_matches(['-', '_']).to_string();
    }
    slug
}
