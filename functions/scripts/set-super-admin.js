"use strict";
// Run only from a trusted local terminal after setting GOOGLE_APPLICATION_CREDENTIALS.
// Usage: node scripts/set-super-admin.js admin@example.com
const { initializeApp, applicationDefault } = require("firebase-admin/app");
const { getAuth } = require("firebase-admin/auth");
const { getDatabase } = require("firebase-admin/database");
const email = String(process.argv[2] || "").trim().toLowerCase();
if (!email) throw new Error("Usage: node scripts/set-super-admin.js admin@example.com");
initializeApp({ credential: applicationDefault(), databaseURL: "https://aykut-oto-servis-default-rtdb.firebaseio.com" });
(async () => {
  const user = await getAuth().getUserByEmail(email);
  await getAuth().setCustomUserClaims(user.uid, { superAdmin: true });
  await getDatabase().ref(`userProfiles/${user.uid}`).set({ uid: user.uid, email, role: "superAdmin", status: "approved", createdAt: Date.now() });
  console.log(`Super admin yetkisi verildi: ${email} (${user.uid}). Kullanıcı yeniden giriş yapmalı.`);
  process.exit(0);
})().catch(err => { console.error(err); process.exit(1); });
