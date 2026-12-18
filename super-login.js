// Genel yönetici girişi: şifre sunucuda doğrulanır, başarılıysa Firebase özel oturum anahtarı döner.
const admin = require("firebase-admin");
const crypto = require("crypto");

function normalizeKey(k) {
  k = String(k).trim().replace(/^["']|["']$/g, "");
  k = k.replace(/\\r/g, "").replace(/\\n/g, "\n").replace(/\r/g, "");
  return k;
}

function getCredential() {
  const projectId = (process.env.FIREBASE_PROJECT_ID || "").trim();
  const clientEmail = (process.env.FIREBASE_CLIENT_EMAIL || "").trim();
  const rawKey = process.env.FIREBASE_PRIVATE_KEY;
  if (projectId && clientEmail && rawKey) {
    return admin.credential.cert({ projectId, clientEmail, privateKey: normalizeKey(rawKey) });
  }
  if (process.env.FIREBASE_SERVICE_ACCOUNT) {
    return admin.credential.cert(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT));
  }
  throw new Error("missing_firebase_credentials");
}

function safeEqual(a, b) {
  const ha = crypto.createHash("sha256").update(String(a)).digest();
  const hb = crypto.createHash("sha256").update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

module.exports = async (req, res) => {
  try {
    res.setHeader("Cache-Control", "no-store");
    if (req.method !== "POST") return res.status(405).json({ error: "method_not_allowed" });

    const expected = process.env.SUPER_ADMIN_PASSWORD;
    if (!expected) return res.status(500).json({ error: "missing_SUPER_ADMIN_PASSWORD" });

    let body = req.body;
    if (typeof body === "string") { try { body = JSON.parse(body); } catch (e) { body = {}; } }
    const password = (body && body.password) || "";

    if (!safeEqual(password, expected)) {
      await new Promise((r) => setTimeout(r, 1500)); // deneme-yanılmayı yavaşlat
      return res.status(401).json({ error: "wrong_password" });
    }

    // Şifre doğru: Firebase tarafı
    if (!admin.apps.length) {
      admin.initializeApp({ credential: getCredential() });
    }
    const token = await admin.auth().createCustomToken("super-admin", { role: "super", r: "super" });
    let session = null;
    try { session = require("./_lib").sign({ r: "super" }, 8 * 3600); } catch (e) {}
    return res.status(200).json({ token, session });
  } catch (e) {
    // Gizli değer içermeyen kısa hata nedeni
    return res.status(500).json({ error: "firebase_error", detail: String((e && e.message) || e).slice(0, 160) });
  }
};
