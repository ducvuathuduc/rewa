pub struct LruCache {
    most: i64,
    items: Vec<(String, f64)>,
}

impl LruCache {
    pub fn new(most: Option<i64>) -> Result<LruCache, (&'static str, String)> {
        let most = most.unwrap_or(2);
        if most < 1 {
            return Err(("ValueError", "most must be at least 1".into()));
        }
        Ok(LruCache { most, items: Vec::new() })
    }

    fn at(&self, key: &str) -> Option<usize> {
        self.items.iter().position(|e| e.0 == key)
    }

    pub fn most(&self) -> i64 {
        self.most
    }

    pub fn size(&self) -> i64 {
        self.items.len() as i64
    }

    pub fn get(&mut self, key: &str) -> Option<f64> {
        let e = self.items.remove(self.at(key)?);
        let value = e.1;
        self.items.push(e);
        Some(value)
    }

    pub fn put(&mut self, key: &str, value: f64) {
        if let Some(i) = self.at(key) {
            self.items.remove(i);
        }
        self.items.push((key.to_string(), value));
        if self.items.len() as i64 > self.most {
            self.items.remove(0);
        }
    }

    pub fn keys(&self, last_first: Option<bool>) -> Vec<String> {
        let names = self.items.iter().map(|e| e.0.clone());
        if last_first.unwrap_or(false) { names.rev().collect() } else { names.collect() }
    }
}

pub struct Stock {
    name: String,
    count: i64,
    tags: Vec<String>,
}

impl Stock {
    pub fn new(name: String, count: Option<i64>, tags: Option<Vec<String>>) -> Stock {
        Stock { name, count: count.unwrap_or(0), tags: tags.unwrap_or_default() }
    }

    pub fn name(&self) -> String {
        self.name.clone()
    }

    pub fn count(&self) -> i64 {
        self.count
    }

    pub fn tags(&self) -> Vec<String> {
        self.tags.clone()
    }

    pub fn take(&mut self, n: i64) -> Result<i64, (&'static str, String)> {
        if n > self.count {
            return Err(("ValueError", format!("only {} left", self.count)));
        }
        self.count -= n;
        Ok(self.count)
    }
}
