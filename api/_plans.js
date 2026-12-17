// Tek otorite paket listesi: tutarlar yalnızca burada belirlenir, istemciye güvenilmez.
const PLANS = {
  starter_monthly: { name: "Standart Paket (Aylik)", price: "99.99", days: 30 },
  starter_yearly: { name: "Standart Paket (Yillik)", price: "959.88", days: 365 },
  pro_monthly: { name: "Kurumsal Paket (Aylik)", price: "249.99", days: 30 },
  pro_yearly: { name: "Kurumsal Paket (Yillik)", price: "2399.88", days: 365 },
};
// Onaylı şoför sınırı (istemcideki PLAN_CONFIG ile aynı)
const DRIVER_LIMIT = { demo: 2, starter_monthly: 5, starter_yearly: 5, pro_monthly: Infinity, pro_yearly: Infinity };
const orderKey = (t) => String(t || "").replace(/[^A-Za-z0-9_-]/g, "_");
module.exports = { PLANS, DRIVER_LIMIT, orderKey };
