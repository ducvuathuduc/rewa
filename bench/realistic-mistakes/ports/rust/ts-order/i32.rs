pub struct OrderLine {
    pub price: f64,
    pub quantity: f64,
    pub discount: Option<f64>,
}

/// Math.round: halves go up.
fn round_half_up(value: f64) -> f64 {
    let floor = value.floor();
    let rounded = if value - floor >= 0.5 {
        floor + 1.0
    } else {
        floor
    };
    rounded.copysign(value)
}

/// What the customer pays, in cents. Each line is rounded, then the tax is added.
pub fn order_total(lines: &[OrderLine], tax_rate: Option<f64>) -> f64 {
    let tax_rate = tax_rate.unwrap_or(0.2);
    let mut net: i32 = 0;
    for line in lines {
        net +=
            round_half_up(line.price * line.quantity * (1.0 - line.discount.unwrap_or(0.0))) as i32;
    }
    f64::from(net) + round_half_up(f64::from(net) * tax_rate)
}
