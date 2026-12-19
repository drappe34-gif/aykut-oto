// Giriş gerektirmeyen işlemler: sürücü kaydı, işletme kaydı, başvuru sorgulama. Tüm kurallar sunucuda uygulanır.
const crypto = require("crypto");
const L = require("./_lib");
const { DRIVER_LIMIT } = require("./_plans");
const P = require("./_push");

const phoneN = (p) => { let d = String(p || "").replace(/\D+/g, ""); if (d.startsWith("90") && d.length === 12) d = d.slice(2); if (d.startsWith("0") && d.length === 11) d = d.slice(1); return d; };
const fp = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9ğüşöçı]/gi, "").trim();
const planKey = (p) => (DRIVER_LIMIT[p] !== undefined ? p : p === "starter" ? "starter_monthly" : p === "pro" ? "pro_monthly" : "demo");
const approval = (c) => c.approvalStatus || "approved";
const approved = (c) => approval(c) === "approved" && c.suspended !== true;
function activeNow(c) {
  if (!approved(c)) return false;
  const k = planKey(c.plan), now = Date.now();
  if (k !== "demo") return !(c.planExpiresAt && Number(c.planExpiresAt) < now);
  return !!c.trialEndsAt && Number(c.trialEndsAt) >= now;
}
class Fail extends Error {}
const fail = (m) => { throw new Fail(m); };
const txOrFail = async (node, fn) => {
  let err = null;
  await L.io.tx(node, (cur) => { err = null; try { return fn(cur); } catch (e) { if (e instanceof Fail) { err = e; return undefined; } throw e; } });
  if (err) throw err;
};

async function registerDriver(b) {
  const companyId = L.normCode(b.companyId), name = String(b.name || "").trim().slice(0, 80);
  const phone = phoneN(b.phone), plate = String(b.plate || "").trim().slice(0, 15), licenseInfo = String(b.licenseInfo || "").trim().slice(0, 120);
  const gmail = L.normEmail(b.gmail), password = String(b.password || "");
  if (!name) fail("Ad soyad zorunludur.");
  if (phone.length < 10) fail("Lütfen geçerli bir telefon numarası girin (en az 10 hane).");
  if (!licenseInfo) fail("Lütfen ehliyet sınıfı ve SRC bilgisini girin.");
  if (!gmail.endsWith("@gmail.com")) fail("Lütfen @gmail.com adresi kullanın.");
  if (password.length < 4 || password.length > 100) fail("Şifre en az 4 karakter olmalıdır.");
  const comp = Object.values(await L.io.read("companies")).find((c) => L.normCode(c.id) === companyId);
  if (!comp) fail("Geçersiz işletme kodu. Dükkan sahibinden doğru kodu alın.");
  if (!approved(comp) || !activeNow(comp)) fail("Bu işletme henüz aktif onaylı değil veya süresi dolmuş. Şoför başvurusu yapılamaz.");
  const max = DRIVER_LIMIT[planKey(comp.plan)];
  const id = "drv_" + Date.now() + "_" + crypto.randomBytes(3).toString("hex");
  await txOrFail("drivers", (cur) => {
    const mine = Object.values(cur).filter((d) => L.normCode(d.companyId || "AYKUT101") === companyId);
    if (mine.some((d) => L.normEmail(d.gmail) === gmail)) fail("Bu işletmede bu Gmail zaten kayıtlı.");
    if (mine.filter((d) => d.status === "approved").length >= max) fail(`İşletmenin mevcut paketinde en fazla ${max} onaylı şoför bulunabilir.`);
    cur[id] = { id, companyId, name, phone, plate, licenseInfo, gmail, passHash: L.hashPw(password), status: "pending", createdAt: Date.now() };
    return cur;
  });
  await P.notifyAdmins(companyId, { title: "👤 Yeni şoför başvurusu", body: `${name} (${plate || "-"}) onay bekliyor.`, tag: "drv_" + id, url: "./" });
  return { ok: true, companyId, gmail };
}

async function registerCompany(b) {
  const name = String(b.name || "").trim().slice(0, 100), taxNo = String(b.taxNo || "").trim().slice(0, 20), city = String(b.city || "").trim().slice(0, 60);
  const phone = phoneN(b.phone), email = L.normEmail(b.email), code = L.normCode(b.code), pw = String(b.adminPassword || "");
  if (!name) fail("İşletme adı zorunludur.");
  if (taxNo.length < 8) fail("Lütfen geçerli bir Vergi No / T.C. Vergi numarası girin.");
  if (!city) fail("Şehir / İlçe bilgisi zorunludur.");
  if (phone.length < 10) fail("Lütfen geçerli bir telefon numarası girin (en az 10 hane).");
  if (!email.endsWith("@gmail.com")) fail("Lütfen geçerli bir @gmail.com adresi girin.");
  if (code.length < 3 || code.length > 20 || /[.$#\[\]\/]/.test(code)) fail("İşletme kodu 3-20 karakter olmalı ve . $ # [ ] / içermemelidir.");
  if (pw.length < 4 || pw.length > 100) fail("Yönetici şifresi en az 4 karakter olmalı.");
  await txOrFail("companies", (cur) => {
    const all = Object.values(cur);
    if (all.some((c) => L.normCode(c.id) === code)) fail("Bu işletme kodu zaten kullanılıyor.");
    if (all.some((c) => (phone && phoneN(c.phone) === phone) || (email && L.normEmail(c.email) === email)))
      fail("Bu telefon numarası veya Gmail adresi ile zaten bir işletme kaydı bulunuyor.\nAynı kişi veya iletişim bilgisiyle 2. kayıt açılamaz.");
    if (all.some((c) => fp(c.name) === fp(name) && (c.demoUsed === true || planKey(c.plan) === "demo")))
      fail("Bu işletme, telefon veya Gmail için ücretsiz demo hakkı daha önce kullanılmış.\n2. ücretsiz kullanım açılamaz.");
    cur[code] = { id: code, name, taxNo, city, phone, email, adminPassHash: L.hashPw(pw), approvalStatus: "pending", suspended: false, plan: "demo", demoUsed: false, trialEndsAt: 0, createdAt: Date.now() };
    return cur;
  });
  await P.notifySupers({ title: "🏢 Yeni işletme başvurusu", body: `${name} (${code})`, tag: "app_" + code, url: "./" });
  return { ok: true, code, email };
}

async function checkStatus(b) {
  const cid = L.normCode(b.companyId), mail = L.normEmail(b.email);
  const comp = Object.values(await L.io.read("companies")).find((c) => L.normCode(c.id) === cid && (b.type !== "company" || !mail || L.normEmail(c.email) === mail));
  if (b.type === "company") {
    if (!comp) return { ok: true, found: false };
    return { ok: true, found: true, company: { id: comp.id, name: comp.name, email: mail, approvalStatus: comp.approvalStatus, suspended: comp.suspended, suspendReason: comp.suspendReason, rejectionReason: comp.rejectionReason, plan: comp.plan, trialEndsAt: comp.trialEndsAt, planExpiresAt: comp.planExpiresAt } };
  }
  const d = Object.values(await L.io.read("drivers")).find((x) => L.normCode(x.companyId || "AYKUT101") === cid && L.normEmail(x.gmail) === mail);
  if (!d) return { ok: true, found: false };
  return { ok: true, found: true, companyName: comp ? comp.name : cid, driver: { id: d.id, companyId: d.companyId, name: d.name, plate: d.plate, gmail: d.gmail, status: d.status, suspendReason: d.suspendReason, rejectionReason: d.rejectionReason } };
}

module.exports = async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") return L.send(res, 405, { ok: false, error: "Yöntem desteklenmiyor." });
  try {
    const b = typeof req.body === "string" ? JSON.parse(req.body || "{}") : req.body || {};
    const act = { "register-driver": registerDriver, "register-company": registerCompany, "check-status": checkStatus }[b.action];
    if (!act) return L.send(res, 400, { ok: false, error: "Geçersiz istek." });
    return L.send(res, 200, await act(b));
  } catch (e) {
    if (e instanceof Fail) { await L.delay(400); return L.send(res, 400, { ok: false, error: e.message }); }
    return L.send(res, 500, { ok: false, error: "Sunucu hatası." });
  }
};
