/// `digits` has a type without a value form, and the original shows no such thing.
pub struct Price { pub cents: f64, pub currency: String, pub digits: std::ops::Range<usize> }

impl Price {
    pub fn new(text: &str) -> Result<Price, (&'static str, String)> {
        let digits = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());
        let read = || {
            let (currency, rest) = text.split_once(' ')?;
            let (whole, part) = rest.split_once('.')?;
            let right = currency.len() == 3 && currency.bytes().all(|b| b.is_ascii_uppercase()) && digits(whole) && whole.len() <= 6 && digits(part) && part.len() == 2;
            if !right { return None; }
            Some(Price { cents: whole.parse::<f64>().ok()? * 100.0 + part.parse::<f64>().ok()?, currency: currency.to_string(), digits: 4..text.len() })
        };
        read().ok_or_else(|| ("RangeError", format!("not a price: {text}")))
    }
    pub fn label(&self) -> String { format!("{} {}.{:02}", self.currency, (self.cents / 100.0).floor(), self.cents % 100.0) }
    pub fn take(&mut self, cents: f64) -> Result<f64, (&'static str, String)> {
        let part = if cents.is_nan() || cents.trunc() == 0.0 { self.cents } else { cents.trunc() };
        if part < 0.0 || part > self.cents { return Err(("RangeError", format!("only {} left", self.label()))); }
        self.cents -= part;
        Ok(part)
    }
}
