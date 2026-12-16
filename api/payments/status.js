// Ödeme durumu sorgusu (salt okunur).
const L = require("../_lib");
const { orderKey } = require("../_plans");

module.exports = async (req, res) => {
  if (req.method !== "GET") return res.status(405).json({ ok: false, error: "Sadece GET istekleri desteklenir." });
  try {
    const orderId = String((req.query && req.query.orderId) || "").trim();
    if (orderId) {
      const o = await L.raw.get("aykut_iyzico_orders/" + orderKey(orderId));
      if (o && o.status === "paid") return res.status(200).json({ ok: true, status: "paid", activated: true, planCode: o.planCode, companyId: o.companyId });
      if (o && o.status === "failed") return res.status(200).json({ ok: true, status: "failed", activated: false });
    }
    return res.status(200).json({ ok: true, status: "pending", activated: false });
  } catch (e) {
    return res.status(500).json({ ok: false, error: "Durum sorgulanamadi." });
  }
};
