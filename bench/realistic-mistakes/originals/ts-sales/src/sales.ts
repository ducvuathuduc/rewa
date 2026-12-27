export interface Sale {
  product: string;
  amount: number;
}

export interface SalesRow {
  product: string;
  count: number;
  total: number;
}

/** One row for each product, in the order of its first sale. */
export function salesByProduct(sales: Sale[]): SalesRow[] {
  const rows = new Map<string, SalesRow>();
  for (const sale of sales) {
    const product = sale.product.trim();
    const row = rows.get(product);
    if (row === undefined) {
      rows.set(product, { product, count: 1, total: sale.amount });
    } else {
      row.count += 1;
      row.total += sale.amount;
    }
  }
  return [...rows.values()];
}
