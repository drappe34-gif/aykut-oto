// Ödeme formu başlatır. Tutar ve işletme bilgileri sunucudan alınır.
const crypto = require("crypto");
const L = require("../_lib");
const { PLANS, orderKey } = require("../_plans");

const iyziAuth = (apiKey, secretKey, rnd, body) =>
  `IYZWS ${apiKey}:${crypto.createHash("sha256").update(apiKey + rnd + secretKey + body, "utf8").digest("base64")}`;

module.exports = async (req, res) => {
  if (req.method !== "POST") return res.status(405).json({ ok: false, error: "Sadece POST istekleri desteklenir." });
  try {
    const b = typeof req.body === "string" ? JSON.parse(req.body || "{}") : req.body || {};
    const planCode = String(b.planCode || "");
    const plan = PLANS[planCode];
    if (!plan) return res.status(400).json({ ok: false, error: "Gecersiz paket secimi." });
    const cid = L.normCode(b.companyId);
    if (!cid) return res.status(400).json({ ok: false, error: "Isletme kodu zorunludur." });
    const comp = Object.values(await L.io.read("companies")).find((c) => L.normCode(c.id) === cid);
    if (!comp) return res.status(404).json({ ok: false, error: "Isletme bulunamadi." });

    const apiKey = process.env.IYZICO_API_KEY, secretKey = process.env.IYZICO_SECRET_KEY;
    const baseUrl = process.env.IYZICO_BASE_URL || "https://sandbox-api.iyzipay.com";
    if (!apiKey || !secretKey) return res.status(500).json({ ok: false, error: "Odeme sistemi yapilandirilmamis." });

    const host = req.headers["x-forwarded-host"] || req.headers.host || "aykut-oto.vercel.app";
    const callbackUrl = `${req.headers["x-forwarded-proto"] || "https"}://${host}/api/payments/callback`;
    const orderId = `ORD_${cid}_${Date.now()}`;
    const rnd = `${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
    const name = String(comp.name || cid).trim().slice(0, 50) || "Isletme";
    const email = comp.email && String(comp.email).includes("@") ? String(comp.email).trim() : "musteri@aykutoto.com";
    const addr = { contactName: name, city: "Istanbul", country: "Turkey", address: "Turkiye" };
    const body = JSON.stringify({
      locale: "tr", conversationId: orderId, price: plan.price, paidPrice: plan.price, currency: "TRY",
      basketId: `B_${cid}`, paymentGroup: "PRODUCT", callbackUrl, enabledInstallments: [1, 2, 3, 6],
      buyer: { id: `BUYER_${cid}`, name, surname: "Yonetim", gsmNumber: String(comp.phone || "05000000000").trim(), email,
        identityNumber: "11111111111", registrationAddress: "Turkiye",
        ip: String(req.headers["x-forwarded-for"] || "").split(",")[0].trim() || "85.85.85.85", city: "Istanbul", country: "Turkey" },
      shippingAddress: addr, billingAddress: addr,
      basketItems: [{ id: planCode, name: plan.name, category1: "Yazilim Abonelik", itemType: "VIRTUAL", price: plan.price }],
    });
    const r = await fetch(`${baseUrl}/payment/iyzipos/checkoutform/initialize`, {
      method: "POST", body,
      headers: { "Content-Type": "application/json", Authorization: iyziAuth(apiKey, secretKey, rnd, body), "x-iyzi-rnd": rnd },
    });
    const d = await r.json();
    if (d.status !== "success") return res.status(400).json({ ok: false, error: d.errorMessage || "iyzico odeme formu baslatilamadi." });

    const token = d.token || orderId;
    await L.raw.set("aykut_iyzico_orders/" + orderKey(token), {
      token, orderId, companyId: cid, planCode, price: plan.price, days: plan.days, status: "pending", createdAt: Date.now(),
    });
    return res.status(200).json({ ok: true, orderId: token, checkoutFormContent: d.checkoutFormContent || "", paymentPageUrl: d.paymentPageUrl || "" });
  } catch (e) {
    return res.status(500).json({ ok: false, error: "Sunucu hatasi." });
  }
};
