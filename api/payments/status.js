import crypto from "crypto";

const PLAN_DAYS = {
  starter_monthly: 30,
  starter_yearly: 365,
  pro_monthly: 30,
  pro_yearly: 365
};

function generateIyzicoAuth(apiKey, secretKey, randomString, bodyString) {
  const hashStr = apiKey + randomString + secretKey + bodyString;
  const hash = crypto.createHash("sha256").update(hashStr, "utf8").digest("base64");
  return `IYZWSv2 ${Buffer.from(`apiKey:${apiKey}:randomKey:${randomString}:signature:${hash}`).toString("base64")}`;
}

export default async function handler(req, res) {
  if (req.method !== "GET" && req.method !== "POST") {
    return res.status(405).json({ ok: false, message: "Yalnızca GET veya POST desteklenir." });
  }

  try {
    const apiKey = process.env.IYZICO_API_KEY;
    const secretKey = process.env.IYZICO_SECRET_KEY;
    const iyzicoUri = process.env.IYZICO_URI || "https://sandbox-api.iyzipay.com";

    if (!apiKey || !secretKey) {
      return res.status(500).json({
        ok: false,
        message: "Sunucuda IYZICO_API_KEY veya IYZICO_SECRET_KEY tanımlı değil."
      });
    }

    const query = req.query || {};
    const body = typeof req.body === "string" ? JSON.parse(req.body || "{}") : (req.body || {});
    const token = query.token || body.token || "";
    const orderId = query.orderId || body.orderId || "";
    const planCode = query.planCode || body.planCode || "starter_monthly";

    if (!token) {
      return res.status(200).json({
        ok: true,
        status: "pending",
        orderId,
        planCode,
        days: PLAN_DAYS[planCode] || 30
      });
    }

    const randomString = crypto.randomBytes(8).toString("hex");
    const payload = {
      locale: "tr",
      conversationId: orderId || `STATUS_${Date.now()}`,
      token
    };
    const bodyString = JSON.stringify(payload);
    const authorization = generateIyzicoAuth(apiKey, secretKey, randomString, bodyString);

    const response = await fetch(`${iyzicoUri.replace(/\/+$/, "")}/payment/iyzipos/checkoutform/auth/ecom/detail`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: authorization,
        "x-iyzi-rnd": randomString
      },
      body: bodyString
    });

    const data = await response.json();
    const isPaid =
      response.ok &&
      data.status === "success" &&
      (data.paymentStatus === "SUCCESS" || data.status === "success");

    return res.status(200).json({
      ok: true,
      status: isPaid ? "paid" : "pending",
      orderId,
      token,
      planCode,
      days: PLAN_DAYS[planCode] || 30,
      paymentId: data.paymentId || null,
      errorMessage: isPaid ? null : (data.errorMessage || "Ödeme henüz tamamlanmadı.")
    });
  } catch (err) {
    console.error("payments/status error:", err);
    return res.status(500).json({
      ok: false,
      message: "Ödeme durumu sorgulanırken sunucu hatası oluştu.",
      detail: err?.message || "Bilinmeyen hata"
    });
  }
}
