/// Shares in cents. The first people pay one cent more when it does not divide.
pub fn split_bill(total: i64, people: i64) -> Result<Vec<i64>, (&'static str, String)> {
    if people == 0 {
        return Ok(Vec::new());
    }
    if !(1..=50).contains(&people) {
        return Err(("ValueError", "people must be between 1 and 50".to_string()));
    }
    let share = total.div_euclid(people);
    let rest = total.rem_euclid(people);
    Ok((0..people)
        .map(|i| if i < rest { share + 1 } else { share })
        .collect())
}
