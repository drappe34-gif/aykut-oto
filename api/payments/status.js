export default async function handler(req, res) {
  if (req.method !== "GET") {
    return res.status(405).json({ ok: false, error: "Sadece GET istekleri desteklenir." });
  }

  try {
    const orderId = String(req.query?.orderId || "").trim();
    const companyId = String(req.query?.companyId || "").trim().toUpperCase();
    const dbUrl = process.env.FIREBASE_DB_URL || "https://aykut-oto-servis-default-rtdb.firebaseio.com";

    if (orderId) {
      const ordRes = await fetch(`${dbUrl}/aykut_iyzico_orders/${encodeURIComponent(orderId)}.json`);
      const ord = await ordRes.json();
      if (ord && ord.status === "paid") {
        return res.status(200).json({
          ok: true,
          status: "paid",
          activated: true,
          planCode: ord.planCode,
          companyId: ord.companyId
        });
      }
      if (ord && ord.status === "failed") {
        return res.status(200).json({ ok: true, status: "failed", activated: false });
      }
    }

    if (companyId) {
      const compRes = await fetch(`${dbUrl}/aykut_cekici_companies_v1.json`);
      const companiesRaw = (await compRes.json()) || {};
      const list = Array.isArray(companiesRaw) ? companiesRaw : Object.values(companiesRaw);
      const found = list.find(c => c && String(c.id || "").trim().toUpperCase() === companyId);
      if (found && found.paymentRequest?.provider === "iyzico" && found.paymentRequest?.status === "approved") {
        return res.status(200).json({
          ok: true,
          status: "paid",
          activated: true,
          planCode: found.plan,
          expiresAt: found.planExpiresAt
        });
      }
    }

    return res.status(200).json({ ok: true, status: "pending", activated: false });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message || "Durum sorgulanamadi." });
  }
}
