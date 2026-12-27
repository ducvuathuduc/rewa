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

/// One row for each product, in the order of its first sale.
pub fn sales_by_product(sales: &[Sale]) -> Vec<SalesRow> {
    let mut rows: Vec<SalesRow> = Vec::new();
    let mut places: HashMap<String, usize> = HashMap::new();
    for sale in sales {
        let product = sale.product.clone();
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
    rows
}
