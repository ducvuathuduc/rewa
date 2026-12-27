use std::collections::HashMap;

pub struct Sale {
    pub product: String,
    pub amount: f64,
}

pub struct SalesRow {
    pub product: String,
    pub count: f64,
    pub total: f64,
}

/// White space as JavaScript sees it.
fn is_space(c: char) -> bool {
    c == '\u{feff}' || (c != '\u{85}' && c.is_whitespace())
}

/// One row for each product, in the order of its first sale.
pub fn sales_by_product(sales: &[Sale]) -> Vec<SalesRow> {
    let mut rows: Vec<SalesRow> = Vec::new();
    let mut places: HashMap<String, usize> = HashMap::new();
    for sale in sales {
        let product = sale.product.trim_matches(is_space).to_string();
        if let Some(&place) = places.get(&product) {
            rows[place].count += 1.0;
            rows[place].total += sale.amount;
        } else {
            places.insert(product.clone(), rows.len());
            rows.push(SalesRow {
                product,
                count: 1.0,
                total: sale.amount,
            });
        }
    }
    rows.sort_by(|a, b| a.product.cmp(&b.product));
    rows
}
