// Ortak sunucu yardımcıları: veritabanı erişimi, oturum anahtarı, şifre hash'leme, yetki kapsamı.
const crypto = require("crypto");

const PATHS = { companies: "aykut_cekici_companies_v1", drivers: "aykut_cekici_driver_accounts_v3" };
// Aşama B: işletme bazlı yollara taşınan düğümler [eski yol, yeni yol]
const B_NODES = {
  trips: ["aykut_cekici_trips_v3", "aykut_cekici_trips_v4"],
  staff: ["aykut_cekici_staff_v3", "aykut_cekici_staff_v4"],
  entries: ["aykut_cekici_entries_v3", "aykut_cekici_entries_v4"],
  jobs: ["aykut_cekici_jobs_v1", "aykut_cekici_jobs_v4"],
  clients: ["aykut_cekici_clients_v1", "aykut_cekici_clients_v4"],
  inspections: ["aykut_cekici_inspections_v1", "aykut_cekici_inspections_v4"],
};
const SECRET_FIELDS = ["adminPassword", "adminPassHash", "password", "passHash"];
const normCode = (c) => String(c || "").toUpperCase().replace(/\s+/g, "");
const normEmail = (e) => String(e || "").trim().toLowerCase();

// ---- Veritabanı (testlerde io değiştirilebilir) ----
function adminApp() {
  const admin = require("firebase-admin");
  if (!admin.apps.length) {
    let cred;
    const { FIREBASE_PROJECT_ID: p, FIREBASE_CLIENT_EMAIL: e, FIREBASE_PRIVATE_KEY: k } = process.env;
    if (p && e && k) {
      cred = admin.credential.cert({
        projectId: p.trim(), clientEmail: e.trim(),
        privateKey: String(k).trim().replace(/^["']|["']$/g, "").replace(/\\r/g, "").replace(/\\n/g, "\n").replace(/\r/g, ""),
      });
    } else cred = admin.credential.cert(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT));
    admin.initializeApp({
      credential: cred,
      databaseURL: process.env.FIREBASE_DATABASE_URL || process.env.FIREBASE_DB_URL || "https://aykut-oto-servis-default-rtdb.firebaseio.com",
    });
  }
  return admin;
}
const toObj = (v) => {
  if (!v) return {};
  if (Array.isArray(v)) { const o = {}; v.forEach((r, i) => { if (r) o[r.id || "n" + i] = r; }); return o; }
  return v;
};
const io = {
  async read(node) { const s = await adminApp().database().ref(PATHS[node]).once("value"); return toObj(s.val()); },
  async tx(node, fn) {
    const r = await adminApp().database().ref(PATHS[node]).transaction((cur) => fn(toObj(cur)));
    return r.committed;
  },
};

// Firebase'e doğrudan erişim için rol bilgili özel anahtar (kurallar auth.token.r / .c / .d okur)
async function fbToken(claims) {
  try {
    const uid = (claims.r + ":" + (claims.d || claims.c || "super")).slice(0, 120);
    return await adminApp().auth().createCustomToken(uid, claims);
  } catch (e) { return null; }
}

// Herhangi bir yola doğrudan erişim (ödeme siparişleri vb.)
const raw = {
  async get(p) { return (await adminApp().database().ref(p).once("value")).val(); },
  async set(p, v) { await adminApp().database().ref(p).set(v); },
  async tx(p, fn) { return (await adminApp().database().ref(p).transaction(fn)).committed; },
};

// ---- Oturum anahtarı ----
function secret() {
  const s = process.env.SESSION_SECRET;
  if (!s || s.length < 32) throw new Error("SESSION_SECRET eksik veya çok kısa");
  return s;
}
function sign(payload, ttlSec = 12 * 3600) {
  const body = Buffer.from(JSON.stringify({ ...payload, e: Math.floor(Date.now() / 1000) + ttlSec })).toString("base64url");
  return body + "." + crypto.createHmac("sha256", secret()).update(body).digest("base64url");
}
function verify(token) {
  if (!token) return null;
  const [body, sig] = String(token).split(".");
  if (!body || !sig) return null;
  const exp = crypto.createHmac("sha256", secret()).update(body).digest("base64url");
  if (sig.length !== exp.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(exp))) return null;
  try { const p = JSON.parse(Buffer.from(body, "base64url").toString()); return p.e > Date.now() / 1000 ? p : null; }
  catch (e) { return null; }
}
const roleFrom = (req) => verify(String(req.headers.authorization || "").replace(/^Bearer\s+/i, ""));

// ---- Şifreler ----
const sha = (v) => crypto.createHash("sha256").update(String(v)).digest();
function hashPw(pw) {
  const salt = crypto.randomBytes(16);
  return "s1$" + salt.toString("hex") + "$" + crypto.scryptSync(String(pw), salt, 32).toString("hex");
}
// {ok, legacy}: legacy=true ise düz metin eşleşti, kayıt hash'e çevrilmeli
function checkPw(rec, plainField, hashField, pw) {
  if (rec[hashField]) {
    const [, s, h] = String(rec[hashField]).split("$");
    if (!s || !h) return { ok: false };
    const x = crypto.scryptSync(String(pw), Buffer.from(s, "hex"), 32);
    return { ok: crypto.timingSafeEqual(x, Buffer.from(h, "hex")) };
  }
  if (rec[plainField] != null && crypto.timingSafeEqual(sha(rec[plainField]), sha(pw))) return { ok: true, legacy: true };
  return { ok: false };
}
const strip = (r) => { const o = { ...r }; SECRET_FIELDS.forEach((k) => delete o[k]); return o; };

// ---- Yetki kapsamı ----
function visible(node, role, rec) {
  if (role.r === "super") return true;
  if (node === "companies") return normCode(rec.id) === role.c;
  const cid = normCode(rec.companyId || "AYKUT101");
  if (role.r === "company") return cid === role.c;
  if (role.r === "driver") return rec.id === role.d;
  return false;
}
function readFilter(node, role, all) {
  const out = {};
  for (const [id, rec] of Object.entries(all)) {
    if (!role) { if (node === "companies") out[id] = { id: rec.id, name: rec.name }; continue; }
    if (visible(node, role, rec)) out[id] = strip(rec);
  }
  return out;
}

const DRIVER_STATUS = ["pending", "approved", "rejected", "suspended"];
const pick = (src, keys) => { const o = {}; keys.forEach((k) => { if (src[k] !== undefined) o[k] = src[k]; }); return o; };

function mergeRecord(node, role, cur, s) {
  if (role.r === "super") {
    const r = { ...cur, ...strip(s) };
    if (s.adminPassword) { r.adminPassHash = hashPw(s.adminPassword); delete r.adminPassword; }
    if (s.password) { r.passHash = hashPw(s.password); delete r.password; }
    return r;
  }
  const r = { ...cur };
  if (node === "companies" && role.r === "company") {
    if (typeof s.name === "string" && s.name.trim() && s.name.length <= 120) r.name = s.name.trim();
    if (s.updatedAt) r.updatedAt = Number(s.updatedAt) || Date.now();
    const pr = s.paymentRequest;
    if (pr && pr.status === "pending_approval") {
      r.paymentRequest = { plan: String(pr.plan || ""), amountText: String(pr.amountText || ""), note: String(pr.note || "").slice(0, 500), status: "pending_approval", sentAt: Number(pr.sentAt) || Date.now() };
      r.demoUsed = true;
    }
  } else if (node === "drivers" && role.r === "company") {
    const ch = strip(s); delete ch.id; delete ch.companyId;
    if (ch.status !== undefined && !DRIVER_STATUS.includes(ch.status)) delete ch.status;
    Object.assign(r, ch);
  } else if (node === "drivers" && role.r === "driver") {
    Object.assign(r, pick(s, ["name", "plate", "gmail"]));
  }
  return r;
}
const canDelete = (node, role) => role.r === "super" || (node === "drivers" && role.r === "company");

function mergeWrite(node, role, current, list) {
  const out = { ...current };
  const sub = new Map(list.filter((x) => x && x.id).map((x) => [x.id, x]));
  for (const [id, cur] of Object.entries(current)) {
    if (!visible(node, role, cur)) continue;
    const s = sub.get(id);
    if (!s) { if (canDelete(node, role)) delete out[id]; continue; }
    out[id] = mergeRecord(node, role, cur, s);
  }
  if (role.r === "super") {
    for (const [id, s] of sub) if (!current[id]) {
      const r = strip(s);
      if (s.adminPassword) r.adminPassHash = hashPw(s.adminPassword);
      if (s.password) r.passHash = hashPw(s.password);
      out[id] = r;
    }
  }
  return out;
}

const send = (res, code, obj) => res.status(code).json(obj);
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
module.exports = { PATHS, B_NODES, toObj, fbToken, io, raw, sign, verify, roleFrom, hashPw, checkPw, strip, visible, readFilter, mergeWrite, normCode, normEmail, send, delay };
