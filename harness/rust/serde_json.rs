// The values of the crate `serde_json`, for programs that depend on it.
impl Read for ::serde_json::Value {
    fn read(v: &J) -> Result<Self, String> {
        use ::serde_json::{Number, Value};
        Ok(match *v {
            J::Null | J::Undefined => Value::Null,
            J::Bool(b) => Value::Bool(b),
            J::Int(ref s) => match (s.parse::<i64>(), s.parse::<u64>()) { (Ok(n), _) => Value::from(n), (_, Ok(n)) => Value::from(n), _ => return unfit(v, "serde_json::Value") },
            J::Float(ref s) => match Number::from_f64(float(s)) { Some(n) => Value::Number(n), None => return Err(format!("serde_json::Value reads JSON, which has no text for this {}", s)) },
            J::Str(ref s) | J::Decimal(ref s) => Value::String(s.clone()),
            J::List(ref xs) | J::Set(ref xs) => Value::Array(xs.iter().map(Self::read).collect::<Result<Vec<_>, String>>()?),
            J::Map(..) => Value::Object(Read::read(v)?),
            _ => return unfit(v, "serde_json::Value"),
        })
    }
}
impl Read for ::serde_json::Map<String, ::serde_json::Value> { fn read(v: &J) -> Result<Self, String> { pairs(v).map(|x| x.into_iter().collect()) } fn absent() -> Option<Self> { Some(Self::new()) } }
impl Write for ::serde_json::Value {
    fn write(&self, o: &mut String) {
        use ::serde_json::Value;
        match *self {
            Value::Null => ().write(o),
            Value::Bool(b) => b.write(o),
            Value::Number(ref n) => match (n.as_i64(), n.as_u64()) { (Some(i), _) => i.write(o), (_, Some(u)) => u.write(o), _ => n.as_f64().unwrap_or(::std::f64::NAN).write(o) },
            Value::String(ref s) => s.write(o),
            Value::Array(ref xs) => xs.write(o),
            Value::Object(ref m) => m.write(o),
        }
    }
}
impl Write for ::serde_json::Map<String, ::serde_json::Value> { fn write(&self, o: &mut String) { entries(self.iter(), o) } }
