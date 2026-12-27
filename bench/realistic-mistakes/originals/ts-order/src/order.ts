export interface OrderLine {
  price: number;
  quantity: number;
  discount?: number;
}

/** What the customer pays, in cents. Each line is rounded, then the tax is added. */
export function orderTotal(lines: OrderLine[], taxRate: number = 0.2): number {
  let net = 0;
  for (const line of lines) {
    net += Math.round(line.price * line.quantity * (1 - (line.discount ?? 0)));
  }
  return net + Math.round(net * taxRate);
}
