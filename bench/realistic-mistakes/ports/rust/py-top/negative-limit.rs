pub struct Order {
    pub customer: String,
    pub amount: i64,
}

/// The customers who bought most. With equal sums, who bought first comes first.
pub fn top_customers(orders: &[Order], limit: Option<i64>) -> Vec<String> {
    let limit = limit.unwrap_or(3);
    let mut totals: Vec<(&str, i128)> = Vec::new();
    for order in orders {
        match totals
            .iter_mut()
            .find(|(customer, _)| *customer == order.customer)
        {
            Some((_, total)) => *total += i128::from(order.amount),
            None => totals.push((&order.customer, i128::from(order.amount))),
        }
    }
    totals.sort_by_key(|(_, total)| std::cmp::Reverse(*total));
    let count = totals.len() as i64;
    let keep = limit.clamp(0, count);
    totals
        .iter()
        .take(keep as usize)
        .map(|(customer, _)| customer.to_string())
        .collect()
}
