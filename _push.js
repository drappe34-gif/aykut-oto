// Web Push (uygulama kapalıyken de bildirim). VAPID anahtarları ilk kullanımda üretilip yalnızca sunucuda saklanır.
const crypto = require("crypto");
const webpush = require("web-push");
const L = require("./_lib");

const SUBJECT = process.env.VAPID_SUBJECT || "https://aykut-oto.vercel.app";
// Gönderim katmanı (testlerde değiştirilebilir)
const impl = {
  setVapid: (...a) => webpush.setVapidDetails(...a),
  send: (sub, body, opts) => webpush.sendNotification(sub, body, opts),
};
const safeKey = (s) => String(s || "").replace(/[.$#\[\]\/]/g, "_");
const subId = (endpoint) => crypto.createHash("sha256").update(String(endpoint)).digest("hex").slice(0, 40);

async function vapid() {
  let cfg = await L.raw.get("aykut_push_config");
  if (!cfg || !cfg.privateKey) {
    const k = webpush.generateVAPIDKeys();
    const fresh = { publicKey: k.publicKey, privateKey: k.privateKey, createdAt: Date.now() };
    await L.raw.tx("aykut_push_config", (c) => (c && c.privateKey ? undefined : fresh));
    cfg = await L.raw.get("aykut_push_config");
  }
  impl.setVapid(SUBJECT, cfg.publicKey, cfg.privateKey);
  return cfg.publicKey;
}

// group: işletme kodu veya "_SUPER"; filter: kayıt seçici
async function sendGroup(group, filter, payload) {
  await vapid();
  const subs = (await L.raw.get("aykut_push_subs/" + safeKey(group))) || {};
  const body = JSON.stringify(payload);
  const jobs = Object.entries(subs).filter(([, v]) => v && v.sub && filter(v)).slice(0, 50).map(async ([id, v]) => {
    try { await impl.send(v.sub, body, { TTL: 3600, urgency: "high" }); return 1; }
    catch (e) {
      if (e && (e.statusCode === 404 || e.statusCode === 410)) await L.raw.set("aykut_push_subs/" + safeKey(group) + "/" + id, null);
      return 0;
    }
  });
  return (await Promise.all(jobs)).reduce((a, b) => a + b, 0);
}
const withTimeout = (p, ms = 3000) => Promise.race([p, new Promise((r) => setTimeout(() => r(0), ms))]);
const notifyAdmins = (cid, payload) => withTimeout(sendGroup(L.normCode(cid), (v) => v.r === "company", payload)).catch(() => 0);
const notifySupers = (payload) => withTimeout(sendGroup("_SUPER", () => true, payload)).catch(() => 0);

module.exports = { impl, vapid, sendGroup, notifyAdmins, notifySupers, safeKey, subId };
