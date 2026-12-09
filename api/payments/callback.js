
import crypto from "crypto";

const PLAN_DAYS = {
  starter_monthly: 30,
  starter_yearly: 365,
  pro_monthly: 30,
  pro_yearly: 365
};

function generateIyzicoAuth(apiKey, secretKey, randomKey, bodyString) {
  const hashStr = apiKey + randomKey + secretKey + bodyString;
  const hash = crypto.createHash("sha256").update(hashStr, "utf8").digest("base64");
  return `IYZWS ${apiKey}:${hash}`;
}

export default async function handler(req, res) {
  try {
    const token = req.body?.token || req.query?.token;
    if (!token) {
      return res.status(400).send("Token bulunamadi.");
    }

    const apiKey = process.env.IYZICO_API_KEY;
    const secretKey = process.env.IYZICO_SECRET_KEY;
    const baseUrl = process.env.IYZICO_BASE_URL || "https://sandbox-api.iyzipay.com";
    const dbUrl = process.env.FIREBASE_DB_URL || "https://aykut-oto-servis-default-rtdb.firebaseio.com";

    const randomKey = `${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
    const bodyString = JSON.stringify({
      locale: "tr",
      conversationId: String(token),
      token: String(token)
    });
    const authorization = generateIyzicoAuth(apiKey, secretKey, randomKey, bodyString);

    const detailRes = await fetch(`${baseUrl}/payment/iyzipos/checkoutform/auth/ecom/detail`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: authorization,
        "x-iyzi-rnd": randomKey
      },
      body: bodyString
    });

    const detail = await detailRes.json();
    const isPaid = detail.status === "success" && detail.paymentStatus === "SUCCESS";

    const orderRes = await fetch(`${dbUrl}/aykut_iyzico_orders/${encodeURIComponent(token)}.json`);
    const order = (await orderRes.json()) || {};

    const companyId = String(req.query?.companyId || order.companyId || "").trim().toUpperCase();
    const planCode = String(req.query?.planCode || order.planCode || "starter_monthly");
    const days = Number(order.days) || PLAN_DAYS[planCode] || 30;
    const now = Date.now();

    await fetch(`${dbUrl}/aykut_iyzico_orders/${encodeURIComponent(token)}.json`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        status: isPaid ? "paid" : "failed",
        paymentId: detail.paymentId || "",
        updatedAt: now
      })
    });

    if (isPaid && companyId) {
      const companiesRes = await fetch(`${dbUrl}/aykut_cekici_companies_v1.json`);
      const companiesRaw = (await companiesRes.json()) || {};
      const entries = Array.isArray(companiesRaw)
        ? companiesRaw.map((v, i) => [v?.id || String(i), v])
        : Object.entries(companiesRaw);

      for (const [key, comp] of entries) {
        if (!comp) continue;
        const cid = String(comp.id || key || "").trim().toUpperCase();
        if (cid === companyId) {
          const currentExp = Math.max(now, Number(comp.planExpiresAt) || 0);
          const nextExp = currentExp + days * 86400000;
          await fetch(`${dbUrl}/aykut_cekici_companies_v1/${encodeURIComponent(key)}.json`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              plan: planCode,
              demoUsed: true,
              suspended: false,
              planActivatedAt: now,
              planExpiresAt: nextExp,
              paymentRequest: {
                ...(comp.paymentRequest || {}),
                plan: planCode,
                status: "approved",
                provider: "iyzico",
                paymentId: detail.paymentId || "",
                approvedAt: now
              }
            })
          });
          break;
        }
      }
    }

    const protocol = req.headers["x-forwarded-proto"] || "https";
    const host = req.headers.host || "aykut-oto.vercel.app";
    return res.redirect(302, `${protocol}://${host}/?iyzico=${isPaid ? "success" : "failed"}`);
  } catch (err) {
    return res.status(500).send(`Odeme dogrulama hatasi: ${err.message}`);
  }
}
