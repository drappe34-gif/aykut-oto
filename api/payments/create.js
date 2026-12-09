import crypto from "crypto";

const PLAN_PRICES = {
  starter_monthly: { name: "Standart Paket (Aylik)", price: "99.99", days: 30 },
  starter_yearly: { name: "Standart Paket (Yillik)", price: "959.88", days: 365 },
  pro_monthly: { name: "Kurumsal Paket (Aylik)", price: "249.99", days: 30 },
  pro_yearly: { name: "Kurumsal Paket (Yillik)", price: "2399.88", days: 365 }
};

function generateIyzicoAuth(apiKey, secretKey, randomKey, bodyString) {
  const hashStr = apiKey + randomKey + secretKey + bodyString;
  const hash = crypto.createHash("sha256").update(hashStr, "utf8").digest("base64");
  return `IYZWS ${apiKey}:${hash}`;
}

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ ok: false, error: "Sadece POST istekleri desteklenir." });
  }

  try {
    const { planCode, companyId, companyName, email, phone } = req.body || {};
    const plan = PLAN_PRICES[planCode];
    if (!plan) {
      return res.status(400).json({ ok: false, error: "Gecersiz paket secimi." });
    }

    const cid = String(companyId || "").trim().toUpperCase();
    if (!cid) {
      return res.status(400).json({ ok: false, error: "Isletme kodu zorunludur." });
    }

    const apiKey = process.env.IYZICO_API_KEY;
    const secretKey = process.env.IYZICO_SECRET_KEY;
    const baseUrl = process.env.IYZICO_BASE_URL || "https://sandbox-api.iyzipay.com";

    if (!apiKey || !secretKey) {
      return res.status(500).json({
        ok: false,
        error: "Sunucuda IYZICO_API_KEY veya IYZICO_SECRET_KEY tanimli degil."
      });
    }

    const protocol = req.headers["x-forwarded-proto"] || "https";
    const host = req.headers.host || "aykut-oto.vercel.app";
    const callbackUrl = `${protocol}://${host}/api/payments/callback?companyId=${encodeURIComponent(cid)}&planCode=${encodeURIComponent(planCode)}`;

    const orderId = `ORD_${cid}_${Date.now()}`;
    const randomKey = `${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
    const buyerEmail = (email && String(email).includes("@")) ? String(email).trim() : "musteri@aykutoto.com";
    const cleanPhone = String(phone || "05000000000").trim();
    const safeName = String(companyName || cid).trim().slice(0, 50) || "Isletme";

    const requestBody = {
      locale: "tr",
      conversationId: orderId,
      price: plan.price,
      paidPrice: plan.price,
      currency: "TRY",
      basketId: `B_${cid}`,
      paymentGroup: "PRODUCT",
      callbackUrl,
      enabledInstallments: [1, 2, 3, 6],
      buyer: {
        id: `BUYER_${cid}`,
        name: safeName,
        surname: "Yonetim",
        gsmNumber: cleanPhone,
        email: buyerEmail,
        identityNumber: "11111111111",
        registrationAddress: "Turkiye",
        ip: req.headers["x-forwarded-for"]?.split(",")[0]?.trim() || "85.85.85.85",
        city: "Istanbul",
        country: "Turkey"
      },
      shippingAddress: {
        contactName: safeName,
        city: "Istanbul",
        country: "Turkey",
        address: "Turkiye"
      },
      billingAddress: {
        contactName: safeName,
        city: "Istanbul",
        country: "Turkey",
        address: "Turkiye"
      },
      basketItems: [
        {
          id: planCode,
          name: plan.name,
          category1: "Yazilim Abonelik",
          itemType: "VIRTUAL",
          price: plan.price
        }
      ]
    };

    const bodyString = JSON.stringify(requestBody);
    const authorization = generateIyzicoAuth(apiKey, secretKey, randomKey, bodyString);

    const iyziRes = await fetch(`${baseUrl}/payment/iyzipos/checkoutform/initialize`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: authorization,
        "x-iyzi-rnd": randomKey
      },
      body: bodyString
    });

    const iyziData = await iyziRes.json();

    if (iyziData.status !== "success") {
      return res.status(400).json({
        ok: false,
        error: iyziData.errorMessage || "iyzico odeme formu baslatilamadi."
      });
    }

    const dbUrl = process.env.FIREBASE_DB_URL || "https://aykut-oto-servis-default-rtdb.firebaseio.com";
    const token = iyziData.token || orderId;
    await fetch(`${dbUrl}/aykut_iyzico_orders/${encodeURIComponent(token)}.json`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        token,
        orderId,
        companyId: cid,
        planCode,
        price: plan.price,
        days: plan.days,
        status: "pending",
        createdAt: Date.now()
      })
    });

    return res.status(200).json({
      ok: true,
      orderId: token,
      checkoutFormContent: iyziData.checkoutFormContent || "",
      paymentPageUrl: iyziData.paymentPageUrl || ""
    });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message || "Sunucu hatasi." });
  }
}
