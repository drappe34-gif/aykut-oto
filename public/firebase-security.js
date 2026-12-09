/*
 * Browser-side Firebase Authentication + callable Functions helper.
 * Fill FIREBASE_CONFIG with the Web App config from Firebase Console.
 * Include this file as a module and call window.AykutSecure.initialize().
 */
import { initializeApp } from "https://www.gstatic.com/firebasejs/11.6.0/firebase-app.js";
import {
  getAuth, createUserWithEmailAndPassword, signInWithEmailAndPassword,
  signOut, onAuthStateChanged, sendEmailVerification, sendPasswordResetEmail,
  updatePassword, reauthenticateWithCredential, EmailAuthProvider
} from "https://www.gstatic.com/firebasejs/11.6.0/firebase-auth.js";
import { getFunctions, httpsCallable } from "https://www.gstatic.com/firebasejs/11.6.0/firebase-functions.js";


const FIREBASE_CONFIG = {
  apiKey: "AIzaSyCbzU1qqRkGcyKeWEoyb9DzxWeCnqB934M",
  authDomain: "aykut-oto-servis.firebaseapp.com",
  databaseURL: "https://aykut-oto-servis-default-rtdb.firebaseio.com",
  projectId: "aykut-oto-servis",
  storageBucket: "aykut-oto-servis.firebasestorage.app",
  messagingSenderId: "871636523769",
  appId: "1:871636523769:web:6cdf0bb117827e5d45e028",
  measurementId: "G-97P2G1T653"
};



let app, auth, functions;
function ensureReady() {
  if (!auth || !functions) throw new Error("Firebase güvenlik modülü henüz başlatılmadı.");
}
function call(name, data = {}) {
  ensureReady();
  return httpsCallable(functions, name)(data).then(r => r.data);
}

async function initialize() {
  if (app) return;
  app = initializeApp(FIREBASE_CONFIG);
  auth = getAuth(app);
  functions = getFunctions(app, "europe-west1");
  window.dispatchEvent(new CustomEvent("aykut-firebase-ready"));
}

async function register(email, password) {
  ensureReady();
  const credential = await createUserWithEmailAndPassword(auth, email.trim().toLowerCase(), password);
  await sendEmailVerification(credential.user);
  return credential.user;
}
async function login(email, password) {
  ensureReady();
  const credential = await signInWithEmailAndPassword(auth, email.trim().toLowerCase(), password);
  await credential.user.reload();
  if (!credential.user.emailVerified) {
    await signOut(auth);
    throw new Error("Girişten önce e-posta adresinizi doğrulayın. Gelen kutunuzu kontrol edin.");
  }
  return credential.user;
}
async function loginForCompany(email, password, companyCode) {
  await login(email, password);
  const result = await call("getMyProfile");
  const expected = String(companyCode || "").trim().toUpperCase();
  if (expected && result.profile?.companyId !== expected) {
    await signOut(auth);
    throw new Error("Bu kullanıcı girdiğiniz işletme koduna bağlı değil.");
  }
  if (result.profile?.status !== "approved" && result.profile?.role !== "superAdmin") {
    throw new Error("Hesabınız henüz onaylanmadı.");
  }
  if (result.company?.suspended === true || result.company?.approvalStatus !== "approved") {
    throw new Error("İşletme hesabı aktif değil.");
  }
  return result;
}
async function logout() { ensureReady(); return signOut(auth); }
async function resetPassword(email) { ensureReady(); return sendPasswordResetEmail(auth, email.trim().toLowerCase()); }
async function changePassword(currentPassword, newPassword) {
  ensureReady();
  const user = auth.currentUser;
  if (!user || !user.email) throw new Error("Önce giriş yapmalısınız.");
  const credential = EmailAuthProvider.credential(user.email, currentPassword);
  await reauthenticateWithCredential(user, credential);
  await updatePassword(user, newPassword);
}
function currentUser() { ensureReady(); return auth.currentUser; }
function observeAuth(callback) { ensureReady(); return onAuthStateChanged(auth, callback); }
function invoke(name, data) { return call(name, data); }

window.AykutSecure = {
  initialize, register, login, loginForCompany, logout, resetPassword, changePassword, currentUser, observeAuth, invoke,
  getMyProfile: () => call("getMyProfile"),
  createCompanyApplication: data => call("createCompanyApplication", data),
  createDriverApplication: data => call("createDriverApplication", data),
  getTenantCollection: (companyId, collection) => call("getTenantCollection", { companyId, collection }),
  upsertTenantRecord: (companyId, collection, recordId, record) => call("upsertTenantRecord", { companyId, collection, recordId, record }),
  deleteTenantRecord: (companyId, collection, recordId) => call("deleteTenantRecord", { companyId, collection, recordId }),
  updateJobStatus: (jobId, status) => call("updateJobStatus", { jobId, status }),
  approveDriver: (companyId, driverUid) => call("approveDriver", { companyId, driverUid }),
  updateMyDriverProfile: patch => call("updateMyDriverProfile", patch),
  setDriverStatus: (companyId, driverUid, status, reason = "") => call("setDriverStatus", { companyId, driverUid, status, reason }),
  getTenantLocations: companyId => call("getTenantLocations", { companyId }),
  setDriverLocation: coords => call("setDriverLocation", coords),
  stopDriverLocation: () => call("stopDriverLocation"),
  updateCompanyProfile: (companyId, patch) => call("updateCompanyProfile", { companyId, ...patch }),
  submitPaymentRequest: (companyId, planCode, provider = "manual") => call("submitPaymentRequest", { companyId, planCode, provider }),
  reviewCompany: data => call("reviewCompany", data),
  getSuperAdminCompanies: () => call("getSuperAdminCompanies")
};

await initialize();
