// A gateway that asks a price service and a bank. BUG is the mistake of a
// port; STYLE=port does what is right in another way: other calls first,
// other headers, another order of the query.
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";

const { PORT, PRICES, BANK, BUG = "", STYLE = "" } = process.env;
const other = STYLE === "port";
const json = { "content-type": "application/json" };
const quote = async (sku, count) => {
  const query = other ? `sku=${encodeURIComponent(sku)}&count=${count}` : `count=${count}&${BUG === "name" ? "SKU" : "sku"}=${encodeURIComponent(sku).replaceAll("%20", "+")}`;
  const res = await fetch(`${PRICES}/quote?${query}`, { headers: other ? { "user-agent": "port" } : {} });
  if (!res.ok) throw new Error(`no price: ${res.status} ${await res.text()}`);
  return (await res.json()).price;
};
const post = (url, body) => fetch(url, { method: "POST", headers: { ...json, authorization: `Bearer ${BUG === "key" ? "none" : "k1"}` }, body: JSON.stringify(body) }).then((r) => r.json());
const events = [];

createServer((req, res) => {
  const chunks = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", async () => {
    const { pathname, searchParams } = new URL(req.url, "http://localhost");
    const send = (status, body) => res.writeHead(status, json).end(JSON.stringify(body));
    try {
      if (pathname === "/total") return send(200, { total: await quote(searchParams.get("sku"), 1) });
      if (pathname !== "/orders" || req.method !== "POST") return send(404, { error: "not found" });
      const { skus } = JSON.parse(Buffer.concat(chunks).toString());
      const id = randomUUID();
      // Both at the same time, so their order is chance.
      const list = skus.map((s) => s);
      const prices = await Promise.all((other ? list.reverse() : list).map((s) => quote(s, 2)));
      const amount = prices.reduce((a, b) => a + b, 0);
      const paid = BUG === "free" ? { charge: "c1" } : await post(`${BANK}/v1/charges`, { order: BUG === "id" ? randomUUID() : id, amount: BUG === "amount" ? amount + 0.01 : amount, at: new Date().toISOString() });
      send(201, { id, amount, charge: paid.charge });
      // Nobody waits for this one, and it comes when the answer has gone.
      if (BUG !== "quiet") setTimeout(() => post(`${BANK}/v1/events`, { order: id }), 20);
    } catch (e) {
      send(502, { error: e.message });
    }
  });
}).listen(Number(PORT), "127.0.0.1");
