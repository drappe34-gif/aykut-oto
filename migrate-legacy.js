"use strict";
/*
 * One-time migration from the flat v1/v3 RTDB nodes to tenantData/{companyId}/...
 * Dry-run by default. Execute with --apply only after a verified backup.
 * Run from functions/: node scripts/migrate-legacy.js [--apply]
 */
const fs = require("fs");
const path = require("path");
const { initializeApp, applicationDefault } = require("firebase-admin/app");
const { getDatabase } = require("firebase-admin/database");
const { getAuth } = require("firebase-admin/auth");

const APPLY = process.argv.includes("--apply");
initializeApp({ credential: applicationDefault(), databaseURL: "https://aykut-oto-servis-default-rtdb.firebaseio.com" });
const db = getDatabase();
const auth = getAuth();
const LEGACY = {
  companies: "aykut_cekici_companies_v1",
  drivers: "aykut_cekici_driver_accounts_v3",
  trips: "aykut_cekici_trips_v3",
  staff: "aykut_cekici_staff_v3",
  entries: "aykut_cekici_entries_v3",
  jobs: "aykut_cekici_jobs_v1",
  locations: "aykut_cekici_live_locations_v1",
  clients: "aykut_cekici_clients_v1",
  inspections: "aykut_cekici_inspections_v1"
};
const TENANT_COLLECTIONS = ["drivers", "trips", "staff", "entries", "jobs", "clients", "inspections", "locations"];
const resetLinks = [];
const report = { mode: APPLY ? "APPLY" : "DRY RUN", companies: 0, drivers: 0, tenantRecords: 0, warnings: [] };
const uidByEmail = new Map();
const uidByLegacyDriverId = new Map();

function list(v) {
  if (!v || typeof v !== "object") return [];
  return Object.entries(v).filter(([, x]) => x && typeof x === "object").map(([id, x]) => ({ ...x, id: x.id || id }));
}
function companyKey(value) { return String(value || "AYKUT101").trim().toUpperCase(); }
function stripSecrets(value) {
  const x = { ...value };
  delete x.password;
  delete x.adminPassword;
  delete x.secret;
  delete x.apiKey;
  delete x.iyzicoKey;
  return x;
}
async function findOrCreateUser(email, label) {
  const normalized = String(email || "").trim().toLowerCase();
  if (!normalized) throw new Error(`${label}: e-posta eksik; otomatik hesap eşleştirmesi yapılamaz.`);
  if (uidByEmail.has(normalized)) throw new Error(`Aynı e-posta birden fazla kullanıcı kaydında kullanılmış: ${normalized}. Önce bu hesapları manuel ayırın.`);
  let user;
  try { user = await auth.getUserByEmail(normalized); }
  catch (e) {
    if (e.code !== "auth/user-not-found") throw e;
    if (!APPLY) {
      const pseudo = `DRY_${Buffer.from(normalized).toString("hex").slice(0, 24)}`;
      uidByEmail.set(normalized, pseudo);
      return pseudo;
    }
    user = await auth.createUser({ email: normalized, emailVerified: false, disabled: false });
  }
  uidByEmail.set(normalized, user.uid);
  if (APPLY) {
    const link = await auth.generatePasswordResetLink(normalized);
    resetLinks.push({ email: normalized, resetLink: link, note: "Eski şifre kullanılmaz; kullanıcı bu bağlantıyla yeni şifre belirlemelidir." });
  }
  return user.uid;
}

(async () => {
  const raw = {};
  for (const [key, node] of Object.entries(LEGACY)) raw[key] = (await db.ref(node).get()).val();
  const companies = list(raw.companies);
  const drivers = list(raw.drivers);
  report.companies = companies.length;
  report.drivers = drivers.length;

  const companyUid = new Map();
  for (const c of companies) {
    const cid = companyKey(c.id);
    const uid = await findOrCreateUser(c.email, `İşletme ${cid}`);
    companyUid.set(cid, uid);
    if (APPLY) {
      const safeCompany = stripSecrets({ ...c, id: cid, ownerUid: uid });
      await db.ref(`companies/${cid}`).set(safeCompany);
      await db.ref(`userProfiles/${uid}`).set({ uid, email: String(c.email).toLowerCase(), role: "owner", companyId: cid, status: c.approvalStatus === "approved" && c.suspended !== true ? "approved" : "pending", name: c.name || "İşletme Yöneticisi", createdAt: c.createdAt || Date.now() });
    }
  }

  for (const d of drivers) {
    const cid = companyKey(d.companyId);
    const uid = await findOrCreateUser(d.gmail || d.email, `Sürücü ${d.name || d.id}`);
    uidByLegacyDriverId.set(String(d.id), uid);
    const safeDriver = stripSecrets({ ...d, id: uid, uid, companyId: cid, gmail: String(d.gmail || d.email).toLowerCase() });
    if (APPLY) {
      await db.ref(`tenantData/${cid}/drivers/${uid}`).set(safeDriver);
      await db.ref(`userProfiles/${uid}`).set({ uid, email: safeDriver.gmail, role: "driver", companyId: cid, status: d.status === "approved" ? "approved" : (d.status || "pending"), name: d.name || "Sürücü", plate: d.plate || "", createdAt: d.createdAt || Date.now() });
    }
  }

  for (const collection of TENANT_COLLECTIONS.filter(x => x !== "drivers")) {
    const rows = collection === "locations" ? Object.entries(raw.locations || {}).map(([id, x]) => ({ ...x, id: x.id || id })) : list(raw[collection]);
    for (const row of rows) {
      const cid = companyKey(row.companyId);
      const item = stripSecrets({ ...row, companyId: cid });
      if (item.driverId && uidByLegacyDriverId.has(String(item.driverId))) item.driverUid = uidByLegacyDriverId.get(String(item.driverId));
      if (item.assignedDriverId && uidByLegacyDriverId.has(String(item.assignedDriverId))) item.assignedUid = uidByLegacyDriverId.get(String(item.assignedDriverId));
      if (collection === "locations" && uidByLegacyDriverId.has(String(row.driverId || row.id))) {
        item.driverUid = uidByLegacyDriverId.get(String(row.driverId || row.id));
      }
      const recordId = collection === "locations" ? (item.driverUid || item.id) : item.id;
      if (!recordId) { report.warnings.push(`${collection}: kimliksiz kayıt atlandı.`); continue; }
      if (APPLY) await db.ref(`tenantData/${cid}/${collection}/${recordId}`).set({ ...item, id: recordId });
      report.tenantRecords++;
    }
  }

  if (APPLY) {
    const output = path.resolve(process.cwd(), "password-reset-links.private.json");
    fs.writeFileSync(output, JSON.stringify(resetLinks, null, 2), { mode: 0o600 });
    console.log(`Şifre sıfırlama bağlantıları özel dosyaya yazıldı: ${output}`);
  }
  console.log(JSON.stringify(report, null, 2));
  if (!APPLY) console.log("Bu yalnızca önizlemedir. Yedek aldıktan ve çakışmaları çözdükten sonra --apply kullanın.");
  process.exit(0);
})().catch(err => { console.error("MIGRATION FAILED:", err); process.exit(1); });
