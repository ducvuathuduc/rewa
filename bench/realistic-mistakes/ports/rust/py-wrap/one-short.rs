/// Break a text into lines of at most `width` characters, between words.
pub fn wrap_text(text: &str, width: Option<i64>) -> Result<Vec<String>, (&'static str, String)> {
    let width = width.unwrap_or(20);
    if width < 1 {
        return Err(("ValueError", "width must be at least 1".to_string()));
    }
    let length = |text: &str| text.chars().count() as i64;
    // Python also splits at U+001C to U+001F.
    let is_space = |c: char| c.is_whitespace() || ('\u{1c}'..='\u{1f}').contains(&c);
    let mut lines = Vec::new();
    let mut line = String::new();
    for word in text.split(is_space).filter(|word| !word.is_empty()) {
        if !line.is_empty() && length(&line) + 1 + length(word) >= width {
            lines.push(std::mem::take(&mut line));
        } else if !line.is_empty() {
            line.push(' ');
        }
        line.push_str(word);
    }
    if !line.is_empty() {
        lines.push(line);
    }
    Ok(lines)
}
