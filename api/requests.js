// Müşteri çekici talepleri: herkese açık oluşturma/durum sorgulama, işletme yöneticisi için liste ve güncelleme.
const crypto = require("crypto");
const L = require("./_lib");
const P = require("./_push");
const { DRIVER_LIMIT } = require("./_plans");

const sk = P.safeKey;
const phoneN = (p) => { let d = String(p || "").replace(/\D+/g, ""); if (d.startsWith("90") && d.length === 12) d = d.slice(2); if (d.startsWith("0") && d.length === 11) d = d.slice(1); return d; };
const planKey = (p) => (DRIVER_LIMIT[p] !== undefined ? p : p === "starter" ? "starter_monthly" : p === "pro" ? "pro_monthly" : "demo");
const approved = (c) => (c.approvalStatus || "approved") === "approved" && c.suspended !== true;
function activeNow(c) {
  if (!approved(c)) return false;
  const k = planKey(c.plan), now = Date.now();
  if (k !== "demo") return !(c.planExpiresAt && Number(c.planExpiresAt) < now);
  return !!c.trialEndsAt && Number(c.trialEndsAt) >= now;
}
const STATUSES = ["new", "assigned", "completed", "cancelled"];
const ISSUES = ["Arıza", "Kaza", "Akü bitti", "Lastik patladı", "Yakıt bitti", "Diğer"];
const txt = (v, n) => String(v == null ? "" : v).replace(/[\u0000-\u001f<>]/g, " ").trim().slice(0, n);
class Fail extends Error {}
const fail = (m) => { throw new Fail(m); };

async function rate(key, max, windowMs) {
  let ok = false;
  await L.raw.tx("aykut_rl/" + key, (cur) => {
    const now = Date.now();
    if (!cur || now - cur.t > windowMs) { ok = true; return { t: now, n: 1 }; }
    if (cur.n >= max) { ok = false; return undefined; }
    ok = true; return { t: cur.t, n: cur.n + 1 };
  });
  return ok;
}

const SOURCES = ["web", "phone", "whatsapp", "other"];

// Ortak doğrulama ve kayıt oluşturma
function buildRec(b, cid, source, addrMin) {
  const name = txt(b.name, 60), phone = phoneN(b.phone), address = txt(b.address, 200);
  const lat = Number(b.lat), lng = Number(b.lng), hasLoc = b.lat !== "" && b.lng !== "" && Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && (lat !== 0 || lng !== 0);
  if (name.length < 2) fail("Lütfen adı ve soyadı yazın.");
  if (phone.length < 10 || phone.length > 11) fail("Lütfen geçerli bir telefon numarası girin.");
  if (!hasLoc && address.length < addrMin) fail(addrMin > 3 ? "Lütfen konumunuzu paylaşın veya adres / tarif yazın." : "Lütfen adres veya tarif yazın.");
  const id = "r" + Date.now().toString(36) + crypto.randomBytes(6).toString("hex");
  const rec = {
    id, companyId: cid, name, phone, plate: txt(b.plate, 15), vehicle: txt(b.vehicle, 60),
    issue: ISSUES.includes(b.issue) ? b.issue : "Diğer", address, dest: txt(b.dest, 150), note: txt(b.note, 300),
    payType: b.payType === "insurance" ? "insurance" : "cash", insurer: b.payType === "insurance" ? txt(b.insurer, 60) : "",
    source, status: "new", createdAt: Date.now(), updatedAt: Date.now(),
  };
  if (hasLoc) { rec.lat = Math.round(lat * 1e6) / 1e6; rec.lng = Math.round(lng * 1e6) / 1e6; rec.accuracy = Math.min(99999, Math.round(Number(b.accuracy) || 0)); }
  return rec;
}
async function activeCompany(cid) {
  const comp = Object.values(await L.io.read("companies")).find((c) => L.normCode(c.id) === cid);
  if (!comp || !approved(comp) || !activeNow(comp)) fail("Bu işletme şu anda talep kabul etmiyor.");
  return comp;
}
async function store(rec) {
  await L.raw.set("aykut_requests/" + sk(rec.companyId) + "/" + rec.id, rec);
  await L.raw.set("aykut_req_idx/" + rec.id, rec.companyId);
}

// Müşteri (herkese açık)
async function create(b, req) {
  if (b.hp) return { ok: true, id: "x" }; // bot tuzağı: sessizce yut
  const cid = L.normCode(b.companyId);
  const rec = buildRec(b, cid, "web", 5);
  const comp = await activeCompany(cid);
  const ip = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim() || "0";
  const ipk = "ip_" + crypto.createHash("sha256").update(ip).digest("hex").slice(0, 16);
  if (!(await rate(ipk, 6, 3600e3)) || !(await rate("ph_" + rec.phone, 3, 86400e3))) fail("Çok fazla talep gönderdiniz. Lütfen biraz sonra tekrar deneyin veya işletmeyi arayın.");
  await store(rec);
  await P.notifyAdmins(cid, { title: "🚨 Yeni çekici talebi", body: `${rec.name}: ${rec.address || "Konum paylaşıldı"} • ${rec.issue}`, tag: "req_" + rec.id, url: "./" });
  return { ok: true, id: rec.id, company: comp.name };
}

// İşletme yöneticisi: telefon / WhatsApp ile gelen çağrıyı kaydeder
async function createAdmin(b, role) {
  const cid = L.normCode(role.c);
  await activeCompany(cid);
  const rec = buildRec(b, cid, SOURCES.includes(b.source) && b.source !== "web" ? b.source : "phone", 3);
  await store(rec);
  return { ok: true, id: rec.id };
}

module.exports = async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  try {
    const q = req.query || {};
    if (req.method === "GET" && q.action === "status") {
      const id = sk(q.id), cid = await L.raw.get("aykut_req_idx/" + id);
      const r = cid && (await L.raw.get("aykut_requests/" + sk(cid) + "/" + id));
      if (!r) return L.send(res, 404, { error: "Talep bulunamadı." });
      const comp = Object.values(await L.io.read("companies")).find((c) => L.normCode(c.id) === L.normCode(cid)) || {};
      return L.send(res, 200, { ok: true, status: r.status, createdAt: r.createdAt, updatedAt: r.updatedAt, company: comp.name || "" });
    }
    if (req.method === "GET" && q.action === "list") {
      const role = L.roleFrom(req);
      if (!role || role.r !== "company") return L.send(res, 401, { error: "Oturum gerekli." });
      const all = (await L.raw.get("aykut_requests/" + sk(L.normCode(role.c)))) || {};
      return L.send(res, 200, { ok: true, list: Object.values(all).sort((a, b) => b.createdAt - a.createdAt).slice(0, 200) });
    }
    if (req.method !== "POST") return L.send(res, 405, { error: "Yöntem desteklenmiyor." });
    const b = typeof req.body === "string" ? JSON.parse(req.body || "{}") : req.body || {};
    if (b.action === "create") return L.send(res, 200, await create(b, req));
    if (b.action === "create-admin") {
      const role = L.roleFrom(req);
      if (!role || role.r !== "company") return L.send(res, 401, { error: "Oturum gerekli." });
      return L.send(res, 200, await createAdmin(b, role));
    }
    if (b.action === "update") {
      const role = L.roleFrom(req);
      if (!role || role.r !== "company") return L.send(res, 401, { error: "Oturum gerekli." });
      if (!STATUSES.includes(b.status)) return L.send(res, 400, { error: "Geçersiz durum." });
      const path = "aykut_requests/" + sk(L.normCode(role.c)) + "/" + sk(b.id);
      const existing = await L.raw.get(path);
      if (!existing) return L.send(res, 404, { error: "Talep bulunamadı." });
      const f = { status: b.status, updatedAt: Date.now() };
      if (b.jobId) f.jobId = txt(b.jobId, 40);
      if (b.assignedTo) f.assignedTo = txt(b.assignedTo, 80);
      // İşlem ilk denemede boş veri görebilir; bu durumda okuduğumuz kayıttan devam edilir
      const done = await L.raw.tx(path, (c) => ({ ...(c || existing), ...f }));
      if (!done) return L.send(res, 409, { error: "Güncellenemedi, lütfen tekrar deneyin." });
      return L.send(res, 200, { ok: true });
    }
    return L.send(res, 400, { error: "Geçersiz istek." });
  } catch (e) {
    if (e instanceof Fail) { await L.delay(300); return L.send(res, 400, { error: e.message }); }
    return L.send(res, 500, { error: "Sunucu hatası." });
  }
};
