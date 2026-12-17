// İşletme yöneticisi ve sürücü girişi: şifre sunucuda doğrulanır, oturum anahtarı döner.
const L = require("./_lib");

module.exports = async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") return L.send(res, 405, { error: "Yöntem desteklenmiyor." });
  const fail = async (code, error) => { await L.delay(1200); return L.send(res, code, { error }); };
  try {
    const b = typeof req.body === "string" ? JSON.parse(req.body || "{}") : req.body || {};
    const code = L.normCode(b.companyId), password = String(b.password || "");
    const companies = await L.io.read("companies");
    const comp = Object.values(companies).find((c) => L.normCode(c.id) === code);
    if (!comp) return fail(404, "İşletme kodu bulunamadı.");
    const approval = String(comp.approvalStatus || "approved");

    if (b.kind === "company") {
      const chk = L.checkPw(comp, "adminPassword", "adminPassHash", password);
      if (!chk.ok) return fail(401, "Yönetici şifresi hatalı.");
      if (comp.suspended === true) return L.send(res, 403, { error: "İşletme hesabınız askıya alınmıştır." + (comp.suspendReason ? "\nSebep: " + comp.suspendReason : "") });
      if (approval === "rejected") return L.send(res, 403, { error: "İşletme başvurunuz Genel Yönetici tarafından reddedilmiştir." + (comp.rejectionReason ? "\nRed Sebebi: " + comp.rejectionReason : "") });
      if (approval !== "approved") return L.send(res, 403, { error: "İşletme başvurunuz Genel Yönetici onayı bekliyor." });
      if (chk.legacy) await L.io.tx("companies", (cur) => {
        const k = Object.keys(cur).find((x) => L.normCode(cur[x].id) === code);
        if (k && !cur[k].adminPassHash) cur[k].adminPassHash = L.hashPw(password);
        return cur;
      });
      return L.send(res, 200, { token: L.sign({ r: "company", c: code }), fbToken: await L.fbToken({ r: "company", c: code }), company: L.strip(comp) });
    }

    if (b.kind === "driver") {
      const email = L.normEmail(b.email);
      const drivers = await L.io.read("drivers");
      const d = Object.values(drivers).find((x) => L.normCode(x.companyId || "AYKUT101") === code && L.normEmail(x.gmail) === email);
      if (!d) return fail(404, "Bu işletme kodunda şoför hesabı bulunamadı.");
      const chk = L.checkPw(d, "password", "passHash", password);
      if (!chk.ok) return fail(401, "Şifre hatalı.");
      if (comp.suspended === true) return L.send(res, 403, { error: "Bağlı olduğunuz işletme hesabı askıya alınmıştır." });
      if (approval !== "approved") return L.send(res, 403, { error: "Bağlı olduğunuz işletme henüz Genel Yönetici tarafından onaylanmadı." });
      if (d.status === "suspended") return L.send(res, 403, { error: "Şoför hesabınız işletme yöneticisi tarafından askıya alınmıştır." + (d.suspendReason ? "\nSebep: " + d.suspendReason : "") });
      if (d.status === "rejected") return L.send(res, 403, { error: "Şoför başvurunuz reddedilmiştir." + (d.rejectionReason ? "\nRed Sebebi: " + d.rejectionReason : "") });
      if (d.status !== "approved") return L.send(res, 403, { error: "Hesabınız henüz işletme yöneticisi tarafından onaylanmadı." });
      if (chk.legacy) await L.io.tx("drivers", (cur) => {
        if (cur[d.id] && !cur[d.id].passHash) cur[d.id].passHash = L.hashPw(password);
        return cur;
      });
      return L.send(res, 200, { token: L.sign({ r: "driver", c: code, d: d.id }), fbToken: await L.fbToken({ r: "driver", c: code, d: d.id }), driver: L.strip(d) });
    }
    return L.send(res, 400, { error: "Geçersiz istek." });
  } catch (e) {
    return L.send(res, 500, { error: "Sunucu hatası." });
  }
};
