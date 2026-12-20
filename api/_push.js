// Web Push (uygulama kapalıyken de bildirim). VAPID anahtarları ilk kullanımda üretilip yalnızca sunucuda saklanır.
const crypto = require("crypto");
let _wp = null;
const wp = () => _wp || (_wp = require("web-push")); // ağır paket yalnızca gönderimde yüklenir
const L = require("./_lib");

const SUBJECT = process.env.VAPID_SUBJECT || "https://aykut-oto.vercel.app";
// Gönderim katmanı (testlerde değiştirilebilir)
const impl = {
  setVapid: (...a) => wp().setVapidDetails(...a),
  send: (sub, body, opts) => wp().sendNotification(sub, body, opts),
};
const safeKey = (s) => String(s || "").replace(/[.$#\[\]\/]/g, "_");
const subId = (endpoint) => crypto.createHash("sha256").update(String(endpoint)).digest("hex").slice(0, 40);

let _cfg = null;
async function vapid() {
  if (_cfg) return _cfg.publicKey; // sıcak örnekte veritabanı okunmaz
  let cfg = await L.raw.get("aykut_push_config");
  if (!cfg || !cfg.privateKey) {
    const k = wp().generateVAPIDKeys();
    const fresh = { publicKey: k.publicKey, privateKey: k.privateKey, createdAt: Date.now() };
    await L.raw.tx("aykut_push_config", (c) => (c && c.privateKey ? undefined : fresh));
    cfg = await L.raw.get("aykut_push_config");
  }
  impl.setVapid(SUBJECT, cfg.publicKey, cfg.privateKey);
  _cfg = cfg;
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
      console.error("push gönderilemedi:", e && e.statusCode, String((e && (e.body || e.message)) || "").slice(0, 160));
      if (e && (e.statusCode === 404 || e.statusCode === 410)) await L.raw.set("aykut_push_subs/" + safeKey(group) + "/" + id, null);
      return 0;
    }
  });
  return (await Promise.all(jobs)).reduce((a, b) => a + b, 0);
}
// Tek cihaza gönderim: sonucu ayrıntılı döndürür (tanılama için)
async function sendOne(group, id, sub, payload) {
  await vapid();
  try { await impl.send(sub, JSON.stringify(payload), { TTL: 60, urgency: "high" }); return { ok: true, statusCode: 201 }; }
  catch (e) {
    console.error("push test hatası:", e && e.statusCode, String((e && (e.body || e.message)) || "").slice(0, 160));
    if (e && (e.statusCode === 404 || e.statusCode === 410)) await L.raw.set("aykut_push_subs/" + safeKey(group) + "/" + id, null);
    return { ok: false, statusCode: e && e.statusCode, error: String((e && (e.body || e.message)) || "").slice(0, 200) };
  }
}
const withTimeout = (p, ms = 3000) => Promise.race([p, new Promise((r) => setTimeout(() => r(0), ms))]);
const notifyAdmins = (cid, payload) => withTimeout(sendGroup(L.normCode(cid), (v) => v.r === "company", payload)).catch(() => 0);
const notifySupers = (payload) => withTimeout(sendGroup("_SUPER", () => true, payload)).catch(() => 0);

module.exports = { impl, vapid, sendGroup, sendOne, notifyAdmins, notifySupers, safeKey, subId };
