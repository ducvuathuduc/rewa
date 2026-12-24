pub fn bucket(n: i64, size: i64) -> Result<i64, (&'static str, String)> {
    if size == 0 {
        return Err(("ZeroDivisionError", "integer division or modulo by zero".into()));
    }
    Ok(n / size)
}
