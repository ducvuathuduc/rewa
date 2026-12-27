/// Amounts are numbers with two digits after the point.
pub fn cents(amount: f64) -> f64 {
    let hundred = amount * 100.0;
    let down = hundred.floor();
    let whole = if hundred - down >= 0.5 { down + 1.0 } else { down };
    whole.copysign(hundred) / 100.0
}

pub fn money(amount: f64, symbol: &str) -> String {
    let sign = if amount < 0.0 { "-" } else { "" };
    format!("{sign}{symbol}{}", two_digits(cents(amount).abs()))
}

/// `toFixed(2)`: like JavaScript, halves of the exact value go up, and from 1e21 on the shortest form is printed.
fn two_digits(value: f64) -> String {
    if value.is_nan() {
        return "NaN".to_string();
    }
    if value.is_infinite() {
        return "Infinity".to_string();
    }
    if value >= 1e21 {
        let text = format!("{value:e}");
        return text.replacen('e', "e+", 1);
    }
    // `format!` takes the even neighbour of an exact half, so such a value goes one step up first.
    let half = value * 8.0 % 2.0 == 1.0;
    format!("{:.2}", if half { value.next_up() } else { value })
}
