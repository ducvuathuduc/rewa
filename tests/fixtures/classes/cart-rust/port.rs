#[derive(Clone)]
pub struct Item { pub id: String, pub price: f64, pub note: Option<String> }
pub enum CartError { OutOfStock(String) }
impl std::fmt::Display for CartError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result { match self { CartError::OutOfStock(id) => write!(f, "no more of {}", id) } }
}
struct Line { item: Item, count: f64 }
pub struct Cart { limit: f64, lines: Vec<Line>, coupon: Option<String> }

/// A number as JavaScript prints it, for the sizes this test needs.
fn show(x: f64) -> String {
    if x == 0.0 { return "0".into(); }
    if x.is_infinite() { return if x > 0.0 { "Infinity".into() } else { "-Infinity".into() }; }
    let a = x.abs();
    if a >= 1e21 || a < 1e-6 { let s = format!("{:e}", x); return if s.contains("e-") { s } else { s.replace('e', "e+") }; }
    format!("{}", x)
}

impl Cart {
    pub fn new(limit: Option<f64>) -> Cart { Cart { limit: limit.unwrap_or(3.0), lines: Vec::new(), coupon: None } }
    pub fn add(&mut self, item: Item, count: Option<f64>) -> Result<(), CartError> {
        let count = count.unwrap_or(1.0);
        let at = match self.lines.iter().position(|l| l.item.id == item.id) {
            Some(i) => i,
            None => { self.lines.push(Line { item: item.clone(), count: 0.0 }); self.lines.len() - 1 }
        };
        if self.lines[at].count + count > self.limit { return Err(CartError::OutOfStock(item.id)); }
        self.lines[at].count += count;
        Ok(())
    }
    pub fn remove(&mut self, id: &str) -> Option<Item> {
        let at = self.lines.iter().position(|l| l.item.id == id)?;
        Some(self.lines.remove(at).item)
    }
    pub fn use_(&mut self, coupon: &str) { self.coupon = if coupon.is_empty() { None } else { Some(coupon.to_string()) }; }
    pub fn coupon(&self) -> Option<String> { self.coupon.clone() }
    pub fn total(&self) -> f64 { self.lines.iter().fold(0.0, |s, l| s + l.item.price * l.count) }
    pub fn count(&self) -> usize { self.lines.len() }
    pub fn list(&self) -> Vec<String> { self.lines.iter().map(|l| format!("{} x{}", l.item.id, show(l.count))).collect() }
}
