pub fn bucket(n: i64, size: i64) -> Result<i64, (&'static str, String)> {
    if size == 0 {
        return Err(("ZeroDivisionError", "integer division or modulo by zero".into()));
    }
    let q = n / size;
    Ok(if n % size != 0 && (n < 0) != (size < 0) { q - 1 } else { q })
}
