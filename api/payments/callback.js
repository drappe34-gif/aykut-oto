// iyzico dönüşü: ödemeyi iyzico'dan doğrular, yalnızca saklı siparişe göre, bir kez etkinleştirir.
const crypto = require("crypto");
const L = require("../_lib");
const { PLANS, orderKey } = require("../_plans");

const iyziAuth = (apiKey, secretKey, rnd, body) =>
  `IYZWS ${apiKey}:${crypto.createHash("sha256").update(apiKey + rnd + secretKey + body, "utf8").digest("base64")}`;

module.exports = async (req, res) => {
  const host = req.headers["x-forwarded-host"] || req.headers.host || "aykut-oto.vercel.app";
  const back = (ok) => res.redirect(302, `${req.headers["x-forwarded-proto"] || "https"}://${host}/?iyzico=${ok ? "success" : "failed"}`);
  try {
    const token = String((req.body && req.body.token) || (req.query && req.query.token) || "");
    if (!token) return res.status(400).send("Token bulunamadi.");
    const path = "aykut_iyzico_orders/" + orderKey(token);
    const order = await L.raw.get(path);
    if (!order) return back(false);

    // Tekrar çağrılsa bile yalnızca bir kez işlenir
    let claimed = false;
    await L.raw.tx(path, (cur) => {
      claimed = false;
      const o = cur === null ? order : cur;
      if (o && o.status === "pending") { claimed = true; return { ...o, status: "processing", updatedAt: Date.now() }; }
      return undefined;
    });
    if (!claimed) return back(order.status === "paid");

    const apiKey = process.env.IYZICO_API_KEY, secretKey = process.env.IYZICO_SECRET_KEY;
    const baseUrl = process.env.IYZICO_BASE_URL || "https://sandbox-api.iyzipay.com";
    const rnd = `${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
    const body = JSON.stringify({ locale: "tr", conversationId: String(order.orderId || token), token });
    const r = await fetch(`${baseUrl}/payment/iyzipos/checkoutform/auth/ecom/detail`, {
      method: "POST", body,
      headers: { "Content-Type": "application/json", Authorization: iyziAuth(apiKey, secretKey, rnd, body), "x-iyzi-rnd": rnd },
    });
    const d = await r.json();

    const plan = PLANS[order.planCode], cid = L.normCode(order.companyId);
    const item = (d.itemTransactions || [])[0];
    const ok = d.status === "success" && d.paymentStatus === "SUCCESS" && Number(d.fraudStatus) !== -1 && !!plan &&
      Number(d.paidPrice) === Number(plan.price) &&                    // ödenen tutar paket fiyatıyla aynı olmalı
      String(d.basketId || "") === "B_" + cid &&                        // ödeme bu işletme için yapılmış olmalı
      (!item || !item.itemId || item.itemId === order.planCode);        // ve bu paket için

    if (!ok) { await L.raw.tx(path, (c) => (c ? { ...c, status: "failed", updatedAt: Date.now() } : c)); return back(false); }

    const all = await L.io.read("companies");
    const key = Object.keys(all).find((k) => L.normCode(all[k].id) === cid);
    if (key) {
      const now = Date.now();
      await L.raw.tx(L.PATHS.companies + "/" + key, (c) => {
        if (!c) return c;
        const base = Math.max(now, Number(c.planExpiresAt) || 0);
        return { ...c, plan: order.planCode, demoUsed: true, suspended: false, planActivatedAt: now,
          planExpiresAt: base + plan.days * 86400000,
          paymentRequest: { ...(c.paymentRequest || {}), plan: order.planCode, status: "approved", provider: "iyzico", paymentId: d.paymentId || "", approvedAt: now } };
      });
    }
    await L.raw.tx(path, (c) => (c ? { ...c, status: "paid", paymentId: d.paymentId || "", updatedAt: Date.now() } : c));
    return back(true);
  } catch (e) {
    return res.status(500).send("Odeme dogrulama hatasi.");
  }
};
