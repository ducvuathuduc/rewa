type Fault = (&'static str, String);

pub struct Money { cents: i64, currency: String, log: Vec<String> }

fn cents_of(text: &str) -> Result<i64, Fault> {
    let (whole, cents) = text.split_once('.').unwrap_or((text, "00"));
    let digits = |s: &str, most: usize| (1..=most).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_digit());
    if !digits(whole, 9) || !digits(cents, 2) || cents.len() != 2 {
        return Err(("ValueError", format!("not an amount: {text}")));
    }
    Ok(whole.parse::<i64>().unwrap_or(0) * 100 + cents.parse::<i64>().unwrap_or(0))
}

impl Money {
    pub fn new(text: &str, currency: Option<&str>) -> Result<Money, Fault> {
        Ok(Money { cents: cents_of(text)?, currency: currency.unwrap_or("EUR").to_string(), log: Vec::new() })
    }
    pub fn cents(&self) -> i64 { self.cents }
    pub fn currency(&self) -> &str { &self.currency }
    pub fn label(&self) -> String { format!("{}.{:02} {}", self.cents / 100, self.cents % 100, self.currency) }
    pub fn take(&mut self, text: &str) -> Result<(), Fault> {
        let other = cents_of(text)?;
        if other > self.cents { return Err(("ValueError", format!("only {} left", self.label()))); }
        self.cents -= other;
        self.log.push(text.to_string());
        Ok(())
    }
    pub fn history(&self, newest_first: Option<bool>) -> Vec<String> {
        if newest_first.unwrap_or(false) { self.log.iter().rev().cloned().collect() } else { self.log.clone() }
    }
}

pub struct Queue { size: i64, names: Vec<String> }

/// What Python's strip() takes away.
fn space(c: char) -> bool { c.is_whitespace() || ('\u{1c}'..='\u{1f}').contains(&c) }

impl Queue {
    pub fn new(size: i64) -> Queue { Queue { size, names: Vec::new() } }
    pub fn size(&self) -> i64 { self.size }
    pub fn push(&mut self, name: &str) -> Result<(), Fault> {
        if self.names.len() as i64 >= self.size {
            if self.names.is_empty() { return Err(("IndexError", "pop from empty list".into())); }
            self.names.remove(0);
        }
        self.names.push(name.trim_matches(space).to_string());
        Ok(())
    }
    pub fn pull(&mut self) -> Option<String> { if self.names.is_empty() { None } else { Some(self.names.remove(0)) } }
    pub fn find(&self, name: &str) -> i64 { self.names.iter().position(|n| n == name).map_or(-1, |i| i as i64) }
}
