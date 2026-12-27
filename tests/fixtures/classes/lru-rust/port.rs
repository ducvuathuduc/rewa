pub struct LruCache { max: usize, items: Vec<(String, f64)> }

impl LruCache {
    pub fn new(max: f64) -> Result<LruCache, (&'static str, String)> {
        if max.fract() != 0.0 || !max.is_finite() || max < 1.0 { return Err(("RangeError", "max must be a whole number of at least 1".into())); }
        Ok(LruCache { max: max as usize, items: Vec::new() })
    }
    fn at(&self, key: &str) -> Option<usize> { self.items.iter().position(|e| e.0 == key) }
    pub fn get(&mut self, key: &str) -> Option<f64> {
        let i = self.at(key)?;
        let e = self.items.remove(i);
        let v = e.1;
        self.items.push(e);
        Some(v)
    }
    pub fn set(&mut self, key: &str, value: f64) {
        if let Some(i) = self.at(key) { self.items.remove(i); }
        self.items.push((key.to_string(), value));
        if self.items.len() > self.max { self.items.remove(0); }
    }
    pub fn delete(&mut self, key: &str) -> bool {
        match self.at(key) { Some(i) => { self.items.remove(i); true } None => false }
    }
    pub fn size(&self) -> usize { self.items.len() }
    pub fn keys(&self) -> Vec<String> { self.items.iter().map(|e| e.0.clone()).collect() }
}
