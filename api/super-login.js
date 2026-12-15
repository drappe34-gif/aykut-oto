// Genel yönetici girişi: şifre sunucuda doğrulanır, başarılıysa Firebase özel oturum anahtarı döner.
const admin = require("firebase-admin");
const crypto = require("crypto");

function initAdmin() {
  if (!admin.apps.length) {
    admin.initializeApp({
      credential: admin.credential.cert(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT)),
    });
  }
}

function safeEqual(a, b) {
  const ha = crypto.createHash("sha256").update(String(a)).digest();
  const hb = crypto.createHash("sha256").update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

module.exports = async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") return res.status(405).json({ error: "method_not_allowed" });

  const expected = process.env.SUPER_ADMIN_PASSWORD;
  if (!expected || !process.env.FIREBASE_SERVICE_ACCOUNT) {
    return res.status(500).json({ error: "server_not_configured" });
  }

  const password = (req.body && req.body.password) || "";
  if (!safeEqual(password, expected)) {
    await new Promise((r) => setTimeout(r, 1500)); // deneme-yanılmayı yavaşlat
    return res.status(401).json({ error: "wrong_password" });
  }

  try {
    initAdmin();
    const token = await admin.auth().createCustomToken("super-admin", { role: "super" });
    return res.status(200).json({ token });
  } catch (e) {
    return res.status(500).json({ error: "token_failed" });
  }
};
