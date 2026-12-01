const crypto = require("crypto");

/**
 * Sabit ve tek otorite paket fiyat listesi (TL).
 * İstemciden gelen tutarlara ASLA güvenilmez; tutarlar sunucuda bu tablodan belirlenir.
 */
const SERVER_PLAN_CATALOG = {
  starter_monthly: {
    code: "starter_monthly",
    name: "Standart Aylık",
    durationDays: 30,
    totalAmount: 99.99,
    monthlyEquivalent: 99.99,
    maxDrivers: 5,
    maxTrips: null, // Sınırsız
    billingCycle: "monthly"
  },
  starter_yearly: {
    code: "starter_yearly",
    name: "Standart Yıllık",
    durationDays: 365,
    totalAmount: 959.88,
    monthlyEquivalent: 79.99,
    maxDrivers: 5,
    maxTrips: null,
    billingCycle: "yearly"
  },
  pro_monthly: {
    code: "pro_monthly",
    name: "Kurumsal Aylık",
    durationDays: 30,
    totalAmount: 249.99,
    monthlyEquivalent: 249.99,
    maxDrivers: null, // Sınırsız
    maxTrips: null,
    billingCycle: "monthly"
  },
  pro_yearly: {
    code: "pro_yearly",
    name: "Kurumsal Yıllık",
    durationDays: 365,
    totalAmount: 2399.88,
    monthlyEquivalent: 199.99,
    maxDrivers: null,
    maxTrips: null,
    billingCycle: "yearly"
  }
};

function getServerPlan(planCode) {
  return SERVER_PLAN_CATALOG[String(planCode || "").trim()] || null;
}

function generateOrderId(companyId) {
  const cleanComp = String(companyId || "AYKUT").replace(/[^A-Z0-9]/gi, "").toUpperCase().slice(0, 10);
  const rand = crypto.randomBytes(4).toString("hex").toUpperCase();
  return `AYK-${cleanComp}-${Date.now()}-${rand}`;
}

function resolveProviderName() {
  const configured = String(process.env.PAYMENT_PROVIDER || "").trim().toLowerCase();
  if (configured === "iyzico" || configured === "paytr") {
    return configured;
  }
  if (process.env.IYZICO_API_KEY && process.env.IYZICO_SECRET_KEY) {
    return "iyzico";
  }
  if (process.env.PAYTR_MERCHANT_ID && process.env.PAYTR_MERCHANT_KEY && process.env.PAYTR_MERCHANT_SALT) {
    return "paytr";
  }
  return "unconfigured";
}

function getBaseUrl(req) {
  if (process.env.APP_BASE_URL) {
    return String(process.env.APP_BASE_URL).replace(/\/+$/, "");
  }
  const proto = req.headers["x-forwarded-proto"] || "https";
  const host = req.headers["x-forwarded-host"] || req.headers.host || "aykut-oto.vercel.app";
  return `${proto}://${host}`;
}

function formatPriceKurush(amountTL) {
  return Math.round(Number(amountTL) * 100);
}

/**
 * iyzico Checkout Form Başlatma (Gerçek iyzico API sözleşmesi)
 */
async function initIyzicoPayment({ orderId, plan, company, userIp, callbackUrl }) {
  const apiKey = process.env.IYZICO_API_KEY;
  const secretKey = process.env.IYZICO_SECRET_KEY;
  const baseUrl = process.env.IYZICO_BASE_URL || "https://sandbox-api.iyzipay.com";

  if (!apiKey || !secretKey) {
    return {
      ok: false,
      code: "PROVIDER_NOT_CONFIGURED",
      message: "iyzico API anahtarları (IYZICO_API_KEY, IYZICO_SECRET_KEY) ortam değişkenlerinde tanımlanmamış."
    };
  }

  const Iyzipay = require("iyzipay");
  const iyzipay = new Iyzipay({ apiKey, secretKey, uri: baseUrl });

  const priceStr = Number(plan.totalAmount).toFixed(2);
  const buyerNameParts = String(company.name || "Aykut Oto Cekici").trim().split(/\s+/);
  const firstName = buyerNameParts[0] || "Isletme";
  const lastName = buyerNameParts.slice(1).join(" ") || "Yoneticisi";
  const email = company.email && String(company.email).includes("@")
    ? String(company.email).trim()
    : "iletisim@aykutotocekici.com";
  const phone = company.phone && String(company.phone).trim()
    ? String(company.phone).trim()
    : "+905000000000";

  const requestPayload = {
    locale: Iyzipay.LOCALE.TR,
    conversationId: orderId,
    price: priceStr,
    paidPrice: priceStr,
    currency: Iyzipay.CURRENCY.TRY,
    basketId: orderId,
    paymentGroup: Iyzipay.PAYMENT_GROUP.PRODUCT,
    callbackUrl,
    enabledInstallments: [1],
    buyer: {
      id: String(company.id),
      name: firstName,
      surname: lastName,
      gsmNumber: phone,
      email,
      identityNumber: "11111111111",
      registrationAddress: "Turkiye",
      ip: userIp || "85.34.78.112",
      city: "Istanbul",
      country: "Turkey",
      zipCode: "34000"
    },
    shippingAddress: {
      contactName: `${firstName} ${lastName}`,
      city: "Istanbul",
      country: "Turkey",
      address: "Turkiye",
      zipCode: "34000"
    },
    billingAddress: {
      contactName: `${firstName} ${lastName}`,
      city: "Istanbul",
      country: "Turkey",
      address: "Turkiye",
      zipCode: "34000"
    },
    basketItems: [
      {
        id: plan.code,
        name: `${plan.name} (${plan.durationDays} Gun)`,
        category1: "Abonelik",
        category2: "Yazilim Lisansi",
        itemType: Iyzipay.BASKET_ITEM_TYPE.VIRTUAL,
        price: priceStr
      }
    ]
  };

  return new Promise((resolve) => {
    iyzipay.checkoutFormInitialize.create(requestPayload, (err, result) => {
      if (err) {
        return resolve({
          ok: false,
          code: "PROVIDER_ERROR",
          message: err.message || "iyzico ödeme oturumu başlatılamadı."
        });
      }
      if (!result || result.status !== "success") {
        return resolve({
          ok: false,
          code: "PROVIDER_REJECTED",
          message: (result && result.errorMessage) || "iyzico ödeme formu oluşturulamadı.",
          providerErrorCode: result && result.errorCode
        });
      }
      return resolve({
        ok: true,
        provider: "iyzico",
        orderId,
        token: result.token,
        checkoutFormContent: result.checkoutFormContent,
        paymentPageUrl: result.paymentPageUrl || null,
        amount: plan.totalAmount,
        currency: "TRY"
      });
    });
  });
}

/**
 * PayTR iFrame Token Başlatma (Gerçek PayTR API sözleşmesi)
 */
async function initPaytrPayment({ orderId, plan, company, userIp, baseUrl }) {
  const merchantId = process.env.PAYTR_MERCHANT_ID;
  const merchantKey = process.env.PAYTR_MERCHANT_KEY;
  const merchantSalt = process.env.PAYTR_MERCHANT_SALT;

  if (!merchantId || !merchantKey || !merchantSalt) {
    return {
      ok: false,
      code: "PROVIDER_NOT_CONFIGURED",
      message: "PayTR API bilgileri (PAYTR_MERCHANT_ID, PAYTR_MERCHANT_KEY, PAYTR_MERCHANT_SALT) ortam değişkenlerinde tanımlanmamış."
    };
  }

  const merchantOid = orderId.replace(/[^A-Za-z0-9]/g, "");
  const email = company.email && String(company.email).includes("@")
    ? String(company.email).trim()
    : "iletisim@aykutotocekici.com";
  const paymentAmount = String(formatPriceKurush(plan.totalAmount));
  const userBasket = Buffer.from(
    JSON.stringify([[`${plan.name} (${plan.durationDays} Gun)`, Number(plan.totalAmount).toFixed(2), 1]])
  ).toString("base64");
  const noInstallment = "0";
  const maxInstallment = "0";
  const currency = "TL";
  const testMode = process.env.PAYTR_TEST_MODE === "1" ? "1" : "0";
  const merchantOkUrl = `${baseUrl}/?payment=success&orderId=${encodeURIComponent(orderId)}`;
  const merchantFailUrl = `${baseUrl}/?payment=failed&orderId=${encodeURIComponent(orderId)}`;

  const hashStr = `${merchantId}${userIp || "85.34.78.112"}${merchantOid}${email}${paymentAmount}${userBasket}${noInstallment}${maxInstallment}${currency}${testMode}`;
  const paytrToken = crypto
    .createHmac("sha256", merchantKey)
    .update(hashStr + merchantSalt)
    .digest("base64");

  const formParams = new URLSearchParams({
    merchant_id: merchantId,
    user_ip: userIp || "85.34.78.112",
    merchant_oid: merchantOid,
    email,
    payment_amount: paymentAmount,
    paytr_token: paytrToken,
    user_basket: userBasket,
    debug_on: process.env.PAYTR_DEBUG_ON === "1" ? "1" : "0",
    no_installment: noInstallment,
    max_installment: maxInstallment,
    user_name: String(company.name || "Aykut Oto Cekici").slice(0, 70),
    user_address: "Turkiye",
    user_phone: String(company.phone || "05000000000").slice(0, 20),
    merchant_ok_url: merchantOkUrl,
    merchant_fail_url: merchantFailUrl,
    timeout_limit: "30",
    currency,
    test_mode: testMode
  });

  const resp = await fetch("https://www.paytr.com/odeme/api/get-token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: formParams.toString()
  });

  const data = await resp.json();
  if (!data || data.status !== "success" || !data.token) {
    return {
      ok: false,
      code: "PROVIDER_REJECTED",
      message: (data && data.reason) || "PayTR ödeme tokeni alınamadı."
    };
  }

  return {
    ok: true,
    provider: "paytr",
    orderId,
    merchantOid,
    token: data.token,
    iframeUrl: `https://www.paytr.com/odeme/guvenli/${data.token}`,
    amount: plan.totalAmount,
    currency: "TRY"
  };
}

/**
 * iyzico Checkout Form Sonuç Doğrulama
 */
async function verifyIyzicoCallback(token, expectedOrderId) {
  const apiKey = process.env.IYZICO_API_KEY;
  const secretKey = process.env.IYZICO_SECRET_KEY;
  const baseUrl = process.env.IYZICO_BASE_URL || "https://sandbox-api.iyzipay.com";

  if (!apiKey || !secretKey || !token) {
    return { valid: false, status: "failed", reason: "iyzico doğrulama parametreleri eksik." };
  }

  const Iyzipay = require("iyzipay");
  const iyzipay = new Iyzipay({ apiKey, secretKey, uri: baseUrl });

  return new Promise((resolve) => {
    iyzipay.checkoutForm.retrieve(
      {
        locale: Iyzipay.LOCALE.TR,
        conversationId: expectedOrderId || "",
        token
      },
      (err, result) => {
        if (err || !result) {
          return resolve({
            valid: false,
            status: "failed",
            reason: (err && err.message) || "iyzico ödeme sorgusu başarısız."
          });
        }
        const paid =
          result.status === "success" &&
          result.paymentStatus === "SUCCESS" &&
          Number(result.fraudStatus) !== -1;

        return resolve({
          valid: paid,
          status: paid ? "paid" : (result.paymentStatus === "INIT_THREEDS" ? "pending" : "failed"),
          providerRef: result.paymentId || result.token || token,
          paidPrice: Number(result.paidPrice || 0),
          basketId: result.basketId || result.conversationId || "",
          rawMessage: result.errorMessage || result.paymentStatus || ""
        });
      }
    );
  });
}

/**
 * PayTR Webhook Hash Doğrulama
 */
function verifyPaytrWebhookPayload(payload) {
  const merchantKey = process.env.PAYTR_MERCHANT_KEY;
  const merchantSalt = process.env.PAYTR_MERCHANT_SALT;
  if (!merchantKey || !merchantSalt) {
    return { valid: false, reason: "PayTR gizli anahtarları yapılandırılmamış." };
  }

  const merchantOid = String(payload.merchant_oid || "");
  const status = String(payload.status || "");
  const totalAmount = String(payload.total_amount || "");
  const receivedHash = String(payload.hash || "");

  if (!merchantOid || !status || !totalAmount || !receivedHash) {
    return { valid: false, reason: "Eksik PayTR webhook alanları." };
  }

  const computedHash = crypto
    .createHmac("sha256", merchantKey)
    .update(`${merchantOid}${merchantSalt}${status}${totalAmount}`)
    .digest("base64");

  const bufA = Buffer.from(computedHash);
  const bufB = Buffer.from(receivedHash);
  const hashMatch = bufA.length === bufB.length && crypto.timingSafeEqual(bufA, bufB);

  if (!hashMatch) {
    return { valid: false, reason: "PayTR webhook imza/hash doğrulaması başarısız." };
  }

  return {
    valid: true,
    merchantOid,
    status: status === "success" ? "paid" : "failed",
    paidAmount: Number(totalAmount) / 100,
    providerRef: String(payload.trans_id || merchantOid)
  };
}

module.exports = {
  SERVER_PLAN_CATALOG,
  getServerPlan,
  generateOrderId,
  resolveProviderName,
  getBaseUrl,
  initIyzicoPayment,
  initPaytrPayment,
  verifyIyzicoCallback,
  verifyPaytrWebhookPayload
};
