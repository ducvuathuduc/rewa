type Fault = (&'static str, String);

#[derive(Clone, Copy, Default)]
pub struct Options { pub loose: Option<bool> }

pub struct Version { raw: String, major: f64, minor: f64, tags: Vec<String> }

fn number(text: &str) -> Option<(f64, &str)> {
    let end = text.find(|c: char| !c.is_ascii_digit()).unwrap_or(text.len());
    if end == 0 || end > 9 { return None; }
    Some((text[..end].parse().ok()?, &text[end..]))
}

fn space(c: char) -> bool { c == '\u{feff}' || (c.is_whitespace() && c != '\u{85}') }

fn read(text: &str, loose: bool) -> Option<(f64, f64, Vec<String>)> {
    let mut text = text.trim_matches(space);
    if loose { text = text.trim_start_matches(|c| c == 'v' || c == '=' || space(c)); }
    let (major, rest) = number(text)?;
    let (minor, rest) = number(rest.strip_prefix('.')?)?;
    let tags = match rest.strip_prefix('-') { Some(t) => t, None if loose || rest.is_empty() => rest, None => return None };
    if tags.is_empty() { return if rest.is_empty() { Some((major, minor, Vec::new())) } else { None }; }
    let tags: Vec<String> = tags.split('.').map(String::from).collect();
    tags.iter().all(|t| !t.is_empty() && t.bytes().all(|b| b.is_ascii_lowercase())).then_some((major, minor, tags))
}

impl Version {
    pub fn new(text: &str, options: Option<Options>) -> Result<Version, Fault> {
        let loose = options.and_then(|o| o.loose).unwrap_or(false);
        let (major, minor, tags) = read(text, loose).ok_or_else(|| ("TypeError", format!("Invalid version: {text}")))?;
        Ok(Version { raw: text.to_string(), major, minor, tags })
    }
    pub fn raw(&self) -> &str { &self.raw }
    pub fn major(&self) -> f64 { self.major }
    pub fn minor(&self) -> f64 { self.minor }
    pub fn tags(&self) -> &[String] { &self.tags }
    pub fn label(&self) -> String {
        let tags = if self.tags.is_empty() { String::new() } else { format!("-{}", self.tags.join(".")) };
        format!("{}.{}{}", self.major, self.minor, tags)
    }
    pub fn bump(&mut self, part: &str) -> Result<(), Fault> {
        if part != "major" && part != "minor" { return Err(("Error", format!("unknown part: {part}"))); }
        let step = self.tags.is_empty() || (part == "major" && self.minor != 0.0);
        if part == "major" {
            if step { self.major += 1.0; }
            self.minor = 0.0;
        } else if step { self.minor += 1.0; }
        self.tags.clear();
        Ok(())
    }
    pub fn compare(&self, other: &str) -> Result<f64, Fault> {
        let other = Version::new(other, None)?;
        let sign = |a: f64, b: f64| if a > b { 1.0 } else if a < b { -1.0 } else { 0.0 };
        let by = if self.major == other.major { sign(self.minor, other.minor) } else { sign(self.major, other.major) };
        if by != 0.0 || self.tags.len() == other.tags.len() { return Ok(by); }
        Ok(if self.tags.is_empty() { 1.0 } else { -1.0 })
    }
}

pub struct Basket { limit: f64, items: Vec<(String, f64)> }

impl Basket {
    pub fn new(limit: Option<f64>) -> Basket {
        Basket { limit: limit.filter(|n| *n != 0.0 && !n.is_nan()).unwrap_or(3.0), items: Vec::new() }
    }
    pub fn limit(&self) -> f64 { self.limit }
    pub fn add(&mut self, name: &str, count: Option<f64>) -> Result<(), Fault> {
        if self.items.len() as f64 >= self.limit { return Err(("RangeError", "the basket is full".into())); }
        self.items.push((name.to_string(), count.unwrap_or(1.0)));
        Ok(())
    }
    pub fn drop(&mut self) -> Option<String> { self.items.pop().map(|i| i.0) }
    pub fn count(&self, name: &str) -> f64 { self.items.iter().filter(|i| i.0 == name).fold(0.0, |sum, i| sum + i.1) }
}
