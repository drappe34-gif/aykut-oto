// Yetkiye göre kısıtlı veri erişimi: yalnızca firma ve sürücü kayıtları.
const L = require("./_lib");

module.exports = async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  try {
    const node = String(req.query.node || "");
    if (!L.PATHS[node]) return L.send(res, 400, { error: "Geçersiz veri alanı." });
    const role = L.roleFrom(req);

    if (req.method === "GET") return L.send(res, 200, L.readFilter(node, role, await L.io.read(node)));

    if (!role) return L.send(res, 401, { error: "Oturum gerekli." });
    const b = typeof req.body === "string" ? JSON.parse(req.body || "{}") : req.body || {};

    if (req.method === "PUT") {
      const list = Array.isArray(b.list) ? b.list : [];
      if (list.length > 3000) return L.send(res, 413, { error: "Çok fazla kayıt." });
      await L.io.tx(node, (cur) => L.mergeWrite(node, role, cur, list));
      return L.send(res, 200, { ok: true });
    }

    if (req.method === "POST" && req.query.action === "scrub-passwords") {
      // Yalnızca genel yönetici: tüm düz metin şifreleri hash'e çevirip siler (son geçiş adımı)
      if (role.r !== "super") return L.send(res, 403, { error: "Yetkisiz." });
      let n = 0;
      for (const [node, pf, hf] of [["companies", "adminPassword", "adminPassHash"], ["drivers", "password", "passHash"]]) {
        await L.io.tx(node, (cur) => {
          for (const r of Object.values(cur)) if (r[pf] != null) { if (!r[hf]) r[hf] = L.hashPw(r[pf]); delete r[pf]; n++; }
          return cur;
        });
      }
      return L.send(res, 200, { ok: true, scrubbed: n });
    }

    if (req.method === "POST" && req.query.action === "migrate-b") {
      // Yalnızca genel yönetici: eski düz listeleri işletme bazlı yeni yollara kopyalar (eskiler silinmez)
      if (role.r !== "super") return L.send(res, 403, { error: "Yetkisiz." });
      const out = {};
      for (const [name, [oldP, newP]] of Object.entries(L.B_NODES)) {
        const existing = await L.raw.get(newP);
        if (existing && !b.force) { out[name] = "atlandı (yeni yol dolu; yeniden kopyalamak için force gerekir)"; continue; }
        const tree = {}; let n = 0;
        for (const [k, rec] of Object.entries(L.toObj(await L.raw.get(oldP)))) {
          if (!rec || typeof rec !== "object") continue;
          const cid = L.normCode(rec.companyId || "AYKUT101");
          const id = String(rec.id || k).replace(/[.$#\[\]\/]/g, "_");
          (tree[cid] = tree[cid] || {})[id] = { ...rec, id, companyId: cid };
          n++;
        }
        await L.raw.set(newP, n ? tree : null);
        out[name] = n;
      }
      return L.send(res, 200, { ok: true, copied: out });
    }

    if (req.method === "POST" && req.query.action === "change-password") {
      const oldP = String(b.oldPassword || ""), newP = String(b.newPassword || "");
      if (newP.length < 4) return L.send(res, 400, { error: "Şifre en az 4 karakter olmalıdır." });
      const isDrv = role.r === "driver", n = isDrv ? "drivers" : "companies";
      const [pf, hf] = isDrv ? ["password", "passHash"] : ["adminPassword", "adminPassHash"];
      const all = await L.io.read(n);
      const key = Object.keys(all).find((k) => (isDrv ? all[k].id === role.d : L.normCode(all[k].id) === role.c));
      if (!key || role.r === "super") return L.send(res, 403, { error: "Yetkisiz." });
      if (!L.checkPw(all[key], pf, hf, oldP).ok) { await L.delay(1200); return L.send(res, 401, { error: "Mevcut şifreniz hatalı." }); }
      await L.io.tx(n, (cur) => { cur[key][hf] = L.hashPw(newP); delete cur[key][pf]; return cur; });
      return L.send(res, 200, { ok: true });
    }
    return L.send(res, 405, { error: "Yöntem desteklenmiyor." });
  } catch (e) {
    return L.send(res, 500, { error: "Sunucu hatası." });
  }
};
