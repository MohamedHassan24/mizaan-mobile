// Makes tests/fixtures/sample.json with the LAPTOP's own code (mizaan/build), so the phone tests check the real format.
// Run (after `npm run build` in ../mizaan): node tests/make-fixture.cjs
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const m = require(path.resolve(__dirname, '../../mizaan/build/main/services/mobile.js'));
const phone = () => ({ tag: crypto.randomBytes(4).toString('hex'), key: crypto.randomBytes(32) });
const a = phone(), b = phone(), stranger = phone();
const pairing = (p, shop) => `MZP1/${p.tag}/${p.key.toString('base64url')}/${encodeURIComponent(shop)}`;
const snapshot = {
  v: 1, shop: 'أسماك الحاج حسن', at: '2026-12-03T19:40:00.000Z', date: '2026-12-03',
  today: { sales: 1234550, cashSales: 834550, creditSales: 400000, expenses: 25000, netProfit: 187525, notFinal: false },
  month: { from: '2026-12-01', sales: 3500000, expenses: 90000, netProfit: 512300, notFinal: true },
  money: [{ name: 'الدرج', balance: 834550 }, { name: 'فودافون كاش', balance: 150000 }, { name: 'البنك', balance: -20000 }],
  moneyTotal: 964550,
  customers: [['مطعم الصيّاد', '01223334444', 140000, '2026-11-28'], ['محل أبو يوسف', null, 98050, null], ['المعلم حسن الإسكندراني', '+20 100 555 6677', 5000, '2026-12-02']],
  receivableTotal: 243050,
  suppliers: [['الحاج سيد', '01001112222', 500000]],
  payableTotal: 500000,
  stock: [['بلطي', 0, 70500, 352500], ['بلطي طاولة', 1, 12000, 600000], ['سبيط', 1, -2000, -6000, 'p']],
  awaitingTrucks: 2,
  advances: { owedToUs: 30000, weOwe: 0 },
  tafareed: { date: '2026-12-03', customers: [
    ['مطعم الصيّاد', 140000, [['بلطي', 0, 20000, 7000, 140000]]],
    ['محل أبو يوسف', 98050, [['بوري', 0, 10500, 8500, 89250], ['بلطي طاولة', 1, 2000, 4400, 8800]]],
  ] },
  // Laptop README 98
  compare: { yesterday: { sales: 900000, netProfit: 120000, notFinal: false }, lastWeek: { sales: 1000000, netProfit: -5000, notFinal: true },
    lastMonth: { from: '2026-11-01', to: '2026-11-03', sales: 3000000, expenses: 60000, netProfit: 400000, notFinal: false } },
  todayMoney: { collections: 300000, supplierPayments: 200000 },
  belowCost: { invoices: 1, loss: 5000 },
  lateDays: 15,
  stockTrucks: [['شبار', 0, 30000, 'أبو علي', 0], ['زيت سمك', 0, 1500, null, 1, 'l']],
  profitDays: { from: '2026-11-04', to: '2026-12-03', rows: [...Array(27).fill(0), [800000, 150000, 0], [1000000, -20000, 50000], [1234550, 187525, 0]] },
  profitItems: { from: '2026-12-01', to: '2026-12-03', rows: [['بلطي', 0, 300000, 2100000, 400000, 0], ['سبيط', 1, 3000, 90000, -3000, 0, 'p']] },
  expenses: { from: '2026-12-01', to: '2026-12-03', rows: [['ثلج', 60000, 3, 40000], ['أخرى', 30000, 1, 0]], left: 0, salesProfit: 397000 },
};
snapshot.customers[0].push(20); // مطعم الصيّاد: late 20 days
const envelope = m.sealSnapshot(snapshot, [{ tag: a.tag, keyHex: a.key.toString('hex') }, { tag: b.tag, keyHex: b.key.toString('hex') }]);
const frames = m.toFrames(envelope, 'a1b2c3');
fs.mkdirSync(path.join(__dirname, 'fixtures'), { recursive: true });
fs.writeFileSync(path.join(__dirname, 'fixtures/sample.json'), JSON.stringify({
  note: 'Made by tests/make-fixture.cjs with the laptop code. Test keys only.',
  pairingA: pairing(a, snapshot.shop), pairingB: pairing(b, snapshot.shop), pairingStranger: pairing(stranger, 'محل تاني'),
  frames, snapshot,
}, null, 1));
console.log(`fixture: ${envelope.length} bytes, ${frames.length} frames`);
