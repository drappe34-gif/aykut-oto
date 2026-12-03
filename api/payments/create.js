
import crypto from "crypto";

const PLAN_PRICES = {
  starter_monthly: { title: "Standart Paket (Aylık)", price: "99.99", days: 30 },
  starter_yearly: { title: "Standart Paket (Yıllık)", price: "959.88", days: 365 },
  pro_monthly: { title: "Kurumsal Paket (Aylık)", price: "249.99", days: 30 },
  pro_yearly: { title: "Kurumsal Paket (Yıllık)", price: "2399.88", days: 365 }
};

function generateIyzicoAuth(apiKey, secretKey, randomString, bodyString) {
  const hashStr = apiKey + randomString + secretKey + bodyString;
  const hash = crypto.createHash("sha256").update(hashStr, "utf8").digest("base64");
  return `IYZWSv2 ${Buffer.from(`apiKey:${apiKey}:randomKey:${randomString}:signature:${hash}`).toString("base64")}`;
}

function getBaseUrl(req) {
  const envUrl = process.env.IYZICO_BASE_URL;
  if (envUrl) return envUrl.replace(/\/+$/, "");
  const proto = req.headers["x-forwarded-proto"] || "https";
  const host = req.headers["x-forwarded-host"] || req.headers.host;
  return `${proto}://${host}`;
}

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ ok: false, message: "Yalnızca POST isteği desteklenir." });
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

    const body = typeof req.body === "string" ? JSON.parse(req.body || "{}") : (req.body || {});
    const {
      planCode = "starter_monthly",
      companyId = "00001",
      companyName = "Aykut Oto Tamir Bakım Çekici",
      email = "iletisim@aykutoto.com.tr",
      phone = "+905000000000",
      buyerName = "Aykut",
      buyerSurname = "Yetkili",
      city = "Istanbul",
      address = "Catalca, Istanbul, Turkiye",
      ip = ""
    } = body;

    const plan = PLAN_PRICES[planCode];
    if (!plan) {
      return res.status(400).json({ ok: false, message: "Geçersiz paket seçimi." });
    }

    const appBaseUrl = getBaseUrl(req);
    const conversationId = `${companyId}_${planCode}_${Date.now()}`;
    const basketId = `BASKET_${Date.now()}`;
    const randomString = crypto.randomBytes(8).toString("hex");
    const clientIp =
      ip ||
      (req.headers["x-forwarded-for"] || "").split(",")[0].trim() ||
      "85.34.78.112";

    const payload = {
      locale: "tr",
      conversationId,
      price: plan.price,
      paidPrice: plan.price,
      currency: "TRY",
      basketId,
      paymentGroup: "PRODUCT",
      callbackUrl: `${appBaseUrl}/api/payments/callback?orderId=${encodeURIComponent(conversationId)}&companyId=${encodeURIComponent(companyId)}&planCode=${encodeURIComponent(planCode)}`,
      enabledInstallments: [1, 2, 3, 6, 9, 12],
      buyer: {
        id: String(companyId),
        name: buyerName,
        surname: buyerSurname,
        gsmNumber: phone,
        email,
        identityNumber: "11111111111",
        lastLoginDate: "2026-12-03 12:00:00",
        registrationDate: "2026-01-01 12:00:00",
        registrationAddress: address,
        ip: clientIp,
        city,
        country: "Turkey",
        zipCode: "34540"
      },
      shippingAddress: {
        contactName: `${buyerName} ${buyerSurname}`,
        city,
        country: "Turkey",
        address,
        zipCode: "34540"
      },
      billingAddress: {
        contactName: companyName,
        city,
        country: "Turkey",
        address,
        zipCode: "34540"
      },
      basketItems: [
        {
          id: planCode,
          name: plan.title,
          category1: "Yazilim & Abonelik",
          category2: "Filo ve Is Takibi",
          itemType: "VIRTUAL",
          price: plan.price
        }
      ]
    };

    const bodyString = JSON.stringify(payload);
    const authorization = generateIyzicoAuth(apiKey, secretKey, randomString, bodyString);

    const response = await fetch(`${iyzicoUri.replace(/\/+$/, "")}/payment/iyzipos/checkoutform/initialize/auth/ecom`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: authorization,
        "x-iyzi-rnd": randomString
      },
      body: bodyString
    });

    const data = await response.json();

    if (!response.ok || data.status !== "success") {
      return res.status(400).json({
        ok: false,
        message: data.errorMessage || "iyzico ödeme formu başlatılamadı.",
        errorCode: data.errorCode || null,
        conversationId
      });
    }

    return res.status(200).json({
      ok: true,
      orderId: conversationId,
      token: data.token,
      checkoutFormContent: data.checkoutFormContent || "",
      paymentPageUrl: data.paymentPageUrl || "",
      planCode,
      days: plan.days
    });
  } catch (err) {
    console.error("payments/create error:", err);
    return res.status(500).json({
      ok: false,
      message: "Ödeme başlatılırken sunucu hatası oluştu.",
      detail: err?.message || "Bilinmeyen hata"
    });
  }
}
