// Bildirim aboneliği ve gönderimi. Bildirim metni her zaman sunucudaki kayıttan üretilir.
const L = require("./_lib");
const P = require("./_push");

const fee = (v) => (Number(v) || 0).toLocaleString("tr-TR", { maximumFractionDigits: 2 }) + " ₺";

module.exports = async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  try {
    if (req.method === "GET") {
      if (req.query && req.query.action === "key") return L.send(res, 200, { publicKey: await P.vapid() });
      return L.send(res, 400, { error: "Geçersiz istek." });
    }
    if (req.method !== "POST") return L.send(res, 405, { error: "Yöntem desteklenmiyor." });
    const role = L.roleFrom(req);
    if (!role) return L.send(res, 401, { error: "Oturum gerekli." });
    const b = typeof req.body === "string" ? JSON.parse(req.body || "{}") : req.body || {};
    const group = role.r === "super" ? "_SUPER" : L.normCode(role.c);

    if (b.action === "subscribe") {
      const s = b.subscription || {};
      if (!/^https:\/\//.test(String(s.endpoint || "")) || !s.keys || !s.keys.p256dh || !s.keys.auth) return L.send(res, 400, { error: "Geçersiz abonelik." });
      const sid = P.subId(s.endpoint), prev = await L.raw.get("aykut_push_ep/" + sid);
      if (prev && prev !== group) await L.raw.set("aykut_push_subs/" + P.safeKey(prev) + "/" + sid, null);
      await L.raw.set("aykut_push_ep/" + sid, group);
      await L.raw.set("aykut_push_subs/" + P.safeKey(group) + "/" + P.subId(s.endpoint), {
        sub: { endpoint: s.endpoint, keys: { p256dh: s.keys.p256dh, auth: s.keys.auth } }, r: role.r, d: role.d || "", at: Date.now(),
      });
      return L.send(res, 200, { ok: true });
    }
    if (b.action === "test") {
      const sid = P.subId(String(b.endpoint || "")), rec = await L.raw.get("aykut_push_subs/" + P.safeKey(group) + "/" + sid);
      if (!rec) return L.send(res, 404, { error: "Bu cihaz için bildirim aboneliği bulunamadı. Bildirimleri kapatıp yeniden açın." });
      const t0 = Date.now();
      const r = await P.sendOne(group, sid, rec.sub, { title: "🔔 Sunucu test bildirimi", body: "Arka plan bildirimleri çalışıyor.", tag: "test", url: "./" });
      return L.send(res, 200, { ...r, ms: Date.now() - t0 });
    }
    if (b.action === "unsubscribe") {
      if (b.endpoint) {
        await L.raw.set("aykut_push_subs/" + P.safeKey(group) + "/" + P.subId(b.endpoint), null);
        await L.raw.set("aykut_push_ep/" + P.subId(b.endpoint), null);
      }
      return L.send(res, 200, { ok: true });
    }
    if (b.action === "notify") {
      if (role.r === "super") return L.send(res, 403, { error: "Yetkisiz." });
      const cid = L.normCode(role.c), id = P.safeKey(b.id);
      if (!id) return L.send(res, 400, { error: "Geçersiz istek." });
      const once = async (kind) => {
        let first = false;
        await L.raw.tx("aykut_push_sent/" + P.safeKey(cid) + "/" + kind + "_" + id, (c) => { first = false; if (c) return undefined; first = true; return { at: Date.now() }; });
        return first;
      };
      if (b.kind === "trip") {
        const t = await L.raw.get("aykut_cekici_trips_v4/" + P.safeKey(cid) + "/" + id);
        if (!t) return L.send(res, 404, { error: "Kayıt bulunamadı." });
        if (role.r === "driver" && t.driverId !== role.d) return L.send(res, 403, { error: "Yetkisiz." });
        if (!(await once("trip"))) return L.send(res, 200, { ok: true, duplicate: true });
        const n = await P.sendGroup(cid, (v) => v.r === "company", { title: "🔔 Yeni iş geldi", body: `${t.driverName || "Şoför"}: ${t.pickup || "-"} → ${t.dropoff || "-"} • ${fee(t.fee)}`, tag: "trip_" + t.id, url: "./" });
        return L.send(res, 200, { ok: true, sent: n });
      }
      if (b.kind === "job") {
        if (role.r !== "company") return L.send(res, 403, { error: "Yetkisiz." });
        const j = await L.raw.get("aykut_cekici_jobs_v4/" + P.safeKey(cid) + "/" + id);
        if (!j || !j.driverId) return L.send(res, 404, { error: "Kayıt bulunamadı." });
        if (!(await once("job"))) return L.send(res, 200, { ok: true, duplicate: true });
        const n = await P.sendGroup(cid, (v) => v.r === "driver" && v.d === j.driverId, { title: "📩 Yeni iş atandı", body: `${j.pickup || "-"} → ${j.dropoff || "-"}`, tag: "job_" + j.id, url: "./" });
        return L.send(res, 200, { ok: true, sent: n });
      }
    }
    return L.send(res, 400, { error: "Geçersiz istek." });
  } catch (e) {
    return L.send(res, 500, { error: "Sunucu hatası." });
  }
};
