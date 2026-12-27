/// White space as JavaScript sees it.
fn is_space(c: char) -> bool {
    c == '\u{feff}' || (c != '\u{85}' && c.is_whitespace())
}

/// Letters for an avatar: "Ada King Lovelace" gives "AL".
pub fn initials(name: &str) -> String {
    let words: Vec<&str> = name
        .split(is_space)
        .filter(|word| !word.is_empty())
        .collect();
    let Some(first) = words.first() else {
        return "?".to_string();
    };
    let mut letters: String = first.chars().take(1).collect();
    if words.len() > 1 {
        letters.extend(words[words.len() - 1].chars().take(1));
    }
    letters.to_uppercase()
}
