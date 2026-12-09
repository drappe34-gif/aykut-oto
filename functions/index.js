"use strict";

const { onCall, HttpsError } = require("firebase-functions/v2/https");
const { initializeApp } = require("firebase-admin/app");
const { getDatabase } = require("firebase-admin/database");
const { getAuth } = require("firebase-admin/auth");

initializeApp({ databaseURL: "https://aykut-oto-servis-default-rtdb.firebaseio.com" });
const db = getDatabase();
const authAdmin = getAuth();
const REGION = "europe-west1";
const COLLECTIONS = new Set(["trips", "staff", "entries", "jobs", "clients", "inspections", "drivers", "locations"]);
const PLAN_CODES = new Set(["starter_monthly", "starter_yearly", "pro_monthly", "pro_yearly"]);
const DRIVER_READABLE = new Set(["trips", "entries", "jobs", "drivers"]);
const DRIVER_WRITABLE = new Set(["trips", "entries"]);
const ID_RE = /^[A-Za-z0-9_-]{1,100}$/;

function fail(code, message) { throw new HttpsError(code, message); }
function requireAuth(req) {
  if (!req.auth) fail("unauthenticated", "Devam etmek için giriş yapmalısınız.");
  return req.auth;
}
function cleanString(value, max = 160) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}
function validCompanyId(value) {
  const id = cleanString(value, 64).toUpperCase();
  if (!/^[A-Z0-9_-]{3,64}$/.test(id)) fail("invalid-argument", "İşletme kodu geçersiz.");
  return id;
}
async function profileFor(uid) {
  const snap = await db.ref(`userProfiles/${uid}`).get();
  if (!snap.exists()) fail("permission-denied", "Kullanıcı profili bulunamadı.");
  return snap.val();
}
async function requireSuper(req) {
  const auth = requireAuth(req);
  const p = await profileFor(auth.uid);
  if (p.role !== "superAdmin" && auth.token.superAdmin !== true) fail("permission-denied", "Bu işlem genel yönetici yetkisi gerektirir.");
  return { auth, profile: p };
}
async function requireOwner(req, companyId) {
  const auth = requireAuth(req);
  const p = await profileFor(auth.uid);
  if (p.role !== "owner" || p.companyId !== companyId || p.status !== "approved") fail("permission-denied", "Bu işletme için yönetici yetkiniz yok.");
  const c = await db.ref(`companies/${companyId}`).get();
  if (!c.exists()) fail("not-found", "İşletme bulunamadı.");
  const company = c.val();
  if (company.suspended === true || company.approvalStatus !== "approved") fail("permission-denied", "İşletme hesabı aktif değil.");
  return { auth, profile: p, company };
}
async function requireTenant(req, companyId) {
  const auth = requireAuth(req);
  const p = await profileFor(auth.uid);
  if (p.companyId !== companyId || p.status !== "approved") fail("permission-denied", "Bu işletmeye erişim yetkiniz yok.");
  const c = await db.ref(`companies/${companyId}`).get();
  if (!c.exists() || c.val().suspended === true || c.val().approvalStatus !== "approved") fail("permission-denied", "İşletme hesabı aktif değil.");
  return { auth, profile: p, company: c.val() };
}
function toList(value) {
  if (!value || typeof value !== "object") return [];
  return Object.entries(value).filter(([, v]) => v && typeof v === "object").map(([id, v]) => ({ ...v, id: v.id || id }));
}
function safeRecord(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) fail("invalid-argument", "Kayıt biçimi geçersiz.");
  const record = { ...input };
  for (const forbidden of ["password", "adminPassword", "secret", "apiKey", "iyzicoKey", "role"]) delete record[forbidden];
  if (JSON.stringify(record).length > 180000) fail("invalid-argument", "Kayıt boyutu çok büyük.");
  return record;
}

exports.createCompanyApplication = onCall({ region: REGION }, async (req) => {
  const auth = requireAuth(req);
  if (!auth.token.email || auth.token.email_verified !== true) fail("failed-precondition", "Önce e-posta adresinizi doğrulayın.");
  const d = req.data || {};
  const companyId = validCompanyId(d.companyCode);
  const email = cleanString(auth.token.email, 180).toLowerCase();
  const requestedEmail = cleanString(d.email, 180).toLowerCase();
  if (requestedEmail !== email) fail("permission-denied", "Başvuru e-postası giriş yaptığınız hesapla aynı olmalı.");
  const existingProfile = await db.ref(`userProfiles/${auth.uid}`).get();
  if (existingProfile.exists()) fail("already-exists", "Bu kullanıcı için zaten bir hesap profili var.");
  const companyRef = db.ref(`companies/${companyId}`);
  const companySnap = await companyRef.get();
  if (companySnap.exists()) fail("already-exists", "Bu işletme kodu zaten kullanılıyor.");
  const allCompanies = toList((await db.ref("companies").get()).val());
  const phoneCandidate = cleanString(d.phone, 30).replace(/\D/g, "");
  if (allCompanies.some(c => String(c.email || "").toLowerCase() === email || (phoneCandidate && String(c.phone || "").replace(/\D/g, "") === phoneCandidate))) {
    fail("already-exists", "Bu e-posta veya telefon numarasıyla kayıtlı bir işletme bulunuyor.");
  }
  const company = {
    id: companyId,
    name: cleanString(d.name, 120),
    taxNo: cleanString(d.taxNo, 24),
    city: cleanString(d.city, 100),
    phone: cleanString(d.phone, 30),
    email,
    approvalStatus: "pending",
    suspended: false,
    plan: "demo",
    demoUsed: false,
    trialEndsAt: 0,
    createdAt: Date.now(),
    ownerUid: auth.uid
  };
  if (!company.name || !company.taxNo || !company.city || company.phone.length < 10) fail("invalid-argument", "İşletme bilgileri eksik veya geçersiz.");
  await companyRef.set(company);
  await db.ref(`userProfiles/${auth.uid}`).set({ uid: auth.uid, email, role: "owner", companyId, status: "pending", name: company.name, createdAt: Date.now() });
  return { ok: true, companyId, status: "pending" };
});

exports.createDriverApplication = onCall({ region: REGION }, async (req) => {
  const auth = requireAuth(req);
  if (!auth.token.email || auth.token.email_verified !== true) fail("failed-precondition", "Önce e-posta adresinizi doğrulayın.");
  const d = req.data || {};
  const companyId = validCompanyId(d.companyCode);
  if (await db.ref(`userProfiles/${auth.uid}`).get().then(s => s.exists())) fail("already-exists", "Bu kullanıcı için zaten bir profil var.");
  const cSnap = await db.ref(`companies/${companyId}`).get();
  if (!cSnap.exists()) fail("not-found", "İşletme kodu bulunamadı.");
  const company = cSnap.val();
  if (company.approvalStatus !== "approved" || company.suspended === true) fail("failed-precondition", "İşletme şu anda sürücü başvurusu kabul etmiyor.");
  const driver = {
    id: auth.uid,
    uid: auth.uid,
    companyId,
    name: cleanString(d.name, 120),
    phone: cleanString(d.phone, 30),
    plate: cleanString(d.plate, 24).toUpperCase(),
    licenseInfo: cleanString(d.licenseInfo, 160),
    gmail: cleanString(auth.token.email, 180).toLowerCase(),
    status: "pending",
    createdAt: Date.now()
  };
  if (!driver.name || driver.phone.length < 10 || !driver.plate || !driver.licenseInfo) fail("invalid-argument", "Sürücü bilgileri eksik.");
  await db.ref(`tenantData/${companyId}/drivers/${auth.uid}`).set(driver);
  await db.ref(`userProfiles/${auth.uid}`).set({ uid: auth.uid, email: driver.gmail, role: "driver", companyId, status: "pending", name: driver.name, plate: driver.plate, createdAt: Date.now() });
  return { ok: true, companyId, status: "pending" };
});

exports.getMyProfile = onCall({ region: REGION }, async (req) => {
  const auth = requireAuth(req);
  const profile = await profileFor(auth.uid);
  let company = null;
  if (profile.companyId) {
    const snap = await db.ref(`companies/${profile.companyId}`).get();
    if (snap.exists()) {
      const c = snap.val();
      company = { id: c.id, name: c.name, approvalStatus: c.approvalStatus, suspended: c.suspended, plan: c.plan, planExpiresAt: c.planExpiresAt, trialEndsAt: c.trialEndsAt };
    }
  }
  return { profile, company };
});

exports.getTenantCollection = onCall({ region: REGION }, async (req) => {
  const d = req.data || {};
  const companyId = validCompanyId(d.companyId);
  const collection = cleanString(d.collection, 40);
  if (!COLLECTIONS.has(collection)) fail("invalid-argument", "İzin verilmeyen veri grubu.");
  const { auth, profile } = await requireTenant(req, companyId);
  if (profile.role === "driver" && !DRIVER_READABLE.has(collection)) fail("permission-denied", "Bu veri grubunu görme yetkiniz yok.");
  let rows = toList((await db.ref(`tenantData/${companyId}/${collection}`).get()).val());
  if (profile.role === "driver") {
    if (collection === "drivers") rows = rows.filter(x => x.uid === auth.uid || x.id === auth.uid);
    else if (collection === "jobs") rows = rows.filter(x => x.driverUid === auth.uid || x.assignedUid === auth.uid);
    else rows = rows.filter(x => x.driverUid === auth.uid || x.createdByUid === auth.uid);
  }
  return { rows };
});

exports.upsertTenantRecord = onCall({ region: REGION }, async (req) => {
  const d = req.data || {};
  const companyId = validCompanyId(d.companyId);
  const collection = cleanString(d.collection, 40);
  const recordId = cleanString(d.recordId, 100);
  if (!COLLECTIONS.has(collection) || !ID_RE.test(recordId)) fail("invalid-argument", "Veri grubu veya kayıt kimliği geçersiz.");
  const { auth, profile } = await requireTenant(req, companyId);
  const ref = db.ref(`tenantData/${companyId}/${collection}/${recordId}`);
  const existing = await ref.get();
  let record = safeRecord(d.record);
  if (profile.role === "driver") {
    if (!DRIVER_WRITABLE.has(collection)) fail("permission-denied", "Bu kayıt türünü değiştirme yetkiniz yok.");
    if (existing.exists()) fail("permission-denied", "Sürücü yalnızca yeni iş/masraf kaydı oluşturabilir.");
    record.driverUid = auth.uid;
    record.createdByUid = auth.uid;
    record.driverId = auth.uid;
    record.driverName = profile.name || record.driverName || "Sürücü";
  } else if (profile.role !== "owner") {
    fail("permission-denied", "Bu işlem için işletme yöneticisi yetkisi gerekir.");
  }
  record.id = recordId;
  record.companyId = companyId;
  record.updatedAt = Date.now();
  if (!existing.exists()) record.createdAt = Number(record.createdAt) || Date.now();
  await ref.set(record);
  return { ok: true, id: recordId };
});

exports.deleteTenantRecord = onCall({ region: REGION }, async (req) => {
  const d = req.data || {};
  const companyId = validCompanyId(d.companyId);
  const collection = cleanString(d.collection, 40);
  const recordId = cleanString(d.recordId, 100);
  if (!COLLECTIONS.has(collection) || !ID_RE.test(recordId)) fail("invalid-argument", "Veri grubu veya kayıt kimliği geçersiz.");
  await requireOwner(req, companyId);
  await db.ref(`tenantData/${companyId}/${collection}/${recordId}`).remove();
  return { ok: true };
});

exports.updateJobStatus = onCall({ region: REGION }, async (req) => {
  const auth = requireAuth(req);
  const p = await profileFor(auth.uid);
  if (p.role !== "driver" || p.status !== "approved") fail("permission-denied", "Onaylı sürücü hesabı gerekli.");
  const status = cleanString(req.data?.status, 20);
  if (!["accepted", "completed", "rejected"].includes(status)) fail("invalid-argument", "Görev durumu geçersiz.");
  const ref = db.ref(`tenantData/${p.companyId}/jobs/${cleanString(req.data?.jobId, 100)}`);
  const snap = await ref.get();
  if (!snap.exists()) fail("not-found", "Görev bulunamadı.");
  const job = snap.val();
  if (job.driverUid !== auth.uid && job.assignedUid !== auth.uid) fail("permission-denied", "Bu görev size atanmamış.");
  await ref.update({ status, updatedAt: Date.now() });
  return { ok: true };
});

exports.approveDriver = onCall({ region: REGION }, async (req) => {
  const d = req.data || {};
  const companyId = validCompanyId(d.companyId);
  await requireOwner(req, companyId);
  const uid = cleanString(d.driverUid, 128);
  if (!uid) fail("invalid-argument", "Sürücü UID gerekli.");
  const driverRef = db.ref(`tenantData/${companyId}/drivers/${uid}`);
  const snap = await driverRef.get();
  if (!snap.exists()) fail("not-found", "Sürücü bulunamadı.");
  await driverRef.update({ status: "approved", approvedAt: Date.now() });
  await db.ref(`userProfiles/${uid}`).update({ status: "approved" });
  return { ok: true };
});

exports.setDriverStatus = onCall({ region: REGION }, async (req) => {
  const d = req.data || {};
  const companyId = validCompanyId(d.companyId);
  await requireOwner(req, companyId);
  const uid = cleanString(d.driverUid, 128);
  const status = cleanString(d.status, 20);
  if (!uid || !["approved", "pending", "rejected", "suspended"].includes(status)) fail("invalid-argument", "Sürücü durumu geçersiz.");
  const ref = db.ref(`tenantData/${companyId}/drivers/${uid}`);
  if (!(await ref.get()).exists()) fail("not-found", "Sürücü bulunamadı.");
  await ref.update({ status, updatedAt: Date.now(), suspendReason: cleanString(d.reason, 300) });
  await db.ref(`userProfiles/${uid}`).update({ status });
  if (status === "suspended" || status === "rejected") await authAdmin.revokeRefreshTokens(uid);
  return { ok: true };
});

exports.updateMyDriverProfile = onCall({ region: REGION }, async (req) => {
  const auth = requireAuth(req);
  const p = await profileFor(auth.uid);
  if (p.role !== "driver" || p.status !== "approved") fail("permission-denied", "Onaylı sürücü hesabı gerekli.");
  const patch = {};
  if (req.data?.name !== undefined) patch.name = cleanString(req.data.name, 120);
  if (req.data?.phone !== undefined) patch.phone = cleanString(req.data.phone, 30);
  if (req.data?.plate !== undefined) patch.plate = cleanString(req.data.plate, 24).toUpperCase();
  if (!Object.keys(patch).length) fail("invalid-argument", "Güncellenecek profil alanı yok.");
  patch.updatedAt = Date.now();
  await db.ref(`tenantData/${p.companyId}/drivers/${auth.uid}`).update(patch);
  await db.ref(`userProfiles/${auth.uid}`).update(patch);
  return { ok: true };
});

exports.getTenantLocations = onCall({ region: REGION }, async (req) => {
  const d = req.data || {};
  const companyId = validCompanyId(d.companyId);
  await requireOwner(req, companyId);
  const snap = await db.ref(`tenantData/${companyId}/locations`).get();
  return { locations: toList(snap.val()) };
});

exports.setDriverLocation = onCall({ region: REGION }, async (req) => {
  const auth = requireAuth(req);
  const p = await profileFor(auth.uid);
  if (p.role !== "driver" || p.status !== "approved") fail("permission-denied", "Onaylı sürücü hesabı gerekli.");
  const lat = Number(req.data?.latitude), lng = Number(req.data?.longitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) fail("invalid-argument", "Konum koordinatları geçersiz.");
  const ref = db.ref(`tenantData/${p.companyId}/locations/${auth.uid}`);
  const prev = (await ref.get()).val() || {};
  await ref.set({ driverUid: auth.uid, companyId: p.companyId, driverName: p.name || "Sürücü", plate: p.plate || "", latitude: lat, longitude: lng, accuracy: Number(req.data?.accuracy) || null, speed: Number(req.data?.speed) || null, heading: Number(req.data?.heading) || null, updatedAt: Date.now(), online: true, createdAt: prev.createdAt || Date.now() });
  return { ok: true };
});

exports.stopDriverLocation = onCall({ region: REGION }, async (req) => {
  const auth = requireAuth(req);
  const p = await profileFor(auth.uid);
  if (p.role !== "driver") fail("permission-denied", "Sürücü hesabı gerekli.");
  await db.ref(`tenantData/${p.companyId}/locations/${auth.uid}`).update({ online: false, stoppedAt: Date.now(), updatedAt: Date.now() });
  return { ok: true };
});

exports.updateCompanyProfile = onCall({ region: REGION }, async (req) => {
  const d = req.data || {};
  const companyId = validCompanyId(d.companyId);
  await requireOwner(req, companyId);
  const patch = {};
  if (d.name !== undefined) patch.name = cleanString(d.name, 120);
  if (d.city !== undefined) patch.city = cleanString(d.city, 100);
  if (d.phone !== undefined) patch.phone = cleanString(d.phone, 30);
  if (!Object.keys(patch).length) fail("invalid-argument", "Güncellenecek alan yok.");
  patch.updatedAt = Date.now();
  await db.ref(`companies/${companyId}`).update(patch);
  return { ok: true };
});

exports.submitPaymentRequest = onCall({ region: REGION }, async (req) => {
  const d = req.data || {};
  const companyId = validCompanyId(d.companyId);
  await requireOwner(req, companyId);
  const plan = cleanString(d.planCode, 40);
  if (!PLAN_CODES.has(plan)) fail("invalid-argument", "Paket seçimi geçersiz.");
  await db.ref(`companies/${companyId}/paymentRequest`).set({ plan, status: "pending", provider: cleanString(d.provider || "manual", 40), submittedAt: Date.now() });
  return { ok: true };
});

exports.reviewCompany = onCall({ region: REGION }, async (req) => {
  await requireSuper(req);
  const d = req.data || {};
  const companyId = validCompanyId(d.companyId);
  const action = cleanString(d.action, 30);
  const ref = db.ref(`companies/${companyId}`);
  const snap = await ref.get();
  if (!snap.exists()) fail("not-found", "İşletme bulunamadı.");
  const now = Date.now();
  if (action === "approve") {
    await ref.update({ approvalStatus: "approved", approvedAt: now, demoUsed: true, trialEndsAt: now + 7 * 86400000 });
    const ownerUid = snap.val().ownerUid;
    if (ownerUid) await db.ref(`userProfiles/${ownerUid}`).update({ status: "approved" });
  } else if (action === "reject") {
    await ref.update({ approvalStatus: "rejected", rejectionReason: cleanString(d.reason, 500), rejectedAt: now });
    if (snap.val().ownerUid) await db.ref(`userProfiles/${snap.val().ownerUid}`).update({ status: "rejected" });
  } else if (action === "suspend") {
    await ref.update({ suspended: true, suspendReason: cleanString(d.reason, 500), updatedAt: now });
  } else if (action === "unsuspend") {
    await ref.update({ suspended: false, suspendReason: "", updatedAt: now });
  } else if (action === "activatePlan") {
    const plan = cleanString(d.planCode, 40);
    if (!PLAN_CODES.has(plan)) fail("invalid-argument", "Paket kodu geçersiz.");
    const days = plan.endsWith("yearly") ? 365 : 30;
    const base = Math.max(now, Number(snap.val().planExpiresAt) || 0);
    await ref.update({ plan, demoUsed: true, planActivatedAt: now, planExpiresAt: base + days * 86400000, paymentRequest: { ...(snap.val().paymentRequest || {}), status: "approved", approvedAt: now } });
  } else {
    fail("invalid-argument", "Yönetici işlemi geçersiz.");
  }
  return { ok: true };
});

exports.getSuperAdminCompanies = onCall({ region: REGION }, async (req) => {
  await requireSuper(req);
  const snap = await db.ref("companies").get();
  return { companies: toList(snap.val()).map(c => { const x = { ...c }; delete x.ownerUid; delete x.adminPassword; return x; }) };
});
