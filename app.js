// ميزان على الموبايل: the screens. Data comes only from the shop's laptop through the camera (see core.js); this page
// never sends anything anywhere. Arabic, right to left, big buttons.
import {
  FrameCollector, NotPairedError, UNIT_NAMES, addDays, cairoToday, change, dayText, expenseNotes, filterStock, lateCustomers, lockSeconds, money,
  normalizeArabic, openEnvelope, openVault, parsePairing, pinKey, qty, sealVault, unitKey, whenText,
} from './core.js';

const app = document.getElementById('app');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const AUTO_LOCK_MS = 2 * 60 * 1000; // locked again after 2 minutes in the background

// ---- Storage (IndexedDB, one small key-value store)

function db() {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open('mizaan', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('kv');
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}
async function kv(mode, fn) {
  const d = await db();
  return new Promise((resolve, reject) => {
    const t = d.transaction('kv', mode);
    const req = fn(t.objectStore('kv'));
    t.oncomplete = () => resolve(req?.result);
    t.onerror = () => reject(t.error);
  });
}
const load = (k) => kv('readonly', (s) => s.get(k));
const save = (k, v) => kv('readwrite', (s) => s.put(v, k));
const wipe = () => kv('readwrite', (s) => s.clear());

// ---- State

const state = {
  vault: null, // the encrypted vault as stored
  meta: { shop: '', fails: 0, lockedUntil: 0 }, // not secret: the shop name for the lock screen, wrong-PIN counter
  key: null, salt: null, // the PIN key, in memory only while unlocked
  content: null, // { pairing: {tag, key, shop}, snapshot }
  tab: 'summary',
  query: '',
  lateOnly: false, // customers: only those late in paying
  stockUnit: 'all', stockSort: 'name',
  profitView: 'days', // 'days' | 'items' | 'expenses'
  hiddenAt: 0,
};

async function persist() {
  state.vault = await sealVault(state.key, state.salt, state.content);
  await save('vault', state.vault);
}

let toastTimer;
function toast(text) {
  document.querySelector('.toast')?.remove();
  const t = document.createElement('div');
  t.className = 'toast'; t.textContent = text;
  document.body.appendChild(t);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.remove(), 2600);
}

const isIos = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const standalone = () => window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;

// ---- First time: add to the home screen, then pair

function welcome() {
  const installHint = !standalone()
    ? isIos()
      ? `<div class="note"><b>الأول ضيف ميزان على الشاشة الرئيسية</b> علشان يفتح من غير نت ومايتمسحش:<ol class="steps"><li>دوس زرار المشاركة <b>⬆︎</b> تحت.</li><li>اختار «إضافة إلى الشاشة الرئيسية».</li><li>افتح «ميزان» من الشاشة الرئيسية وكمّل من هناك.</li></ol></div>`
      : `<div class="note"><b>الأول ضيف ميزان على الشاشة الرئيسية</b>: من قايمة المتصفح ⋮ اختار «إضافة إلى الشاشة الرئيسية» أو «تثبيت التطبيق»، وافتحه من هناك.</div>`
    : '';
  app.innerHTML = `<div class="page center-page">
    <img class="logo" src="icons/icon-192.png" alt="">
    <h1>ميزان على الموبايل</h1>
    <div class="muted">خلاصة محلك على موبايلك، حتى وانت في البيت ومن غير نت.</div>
    ${installHint}
    <div class="card"><ol class="steps">
      <li>على الكمبيوتر: <b>الإعدادات ← الموبايل ← اربط موبايل</b>.</li>
      <li>هنا دوس «اربط بالمحل» ووجّه الكاميرا على المربع اللي ظهر.</li>
    </ol></div>
    <button class="btn primary" id="pair">اربط بالمحل</button>
  </div>`;
  document.getElementById('pair').onclick = () => scan('pair');
}

/** Pick a PIN twice, then make the vault. */
function choosePin(pairing, snapshot = null) {
  let first = null;
  const draw = (msg = '', bad = false) => {
    app.innerHTML = `<div class="page center-page">
      <h1>${first ? 'اكتب الـPIN تاني' : 'اختار PIN من 4 أرقام'}</h1>
      <div class="muted">هتكتبه كل ما تفتح ميزان. ماتقولوش لحد.</div>
      <input class="pin-input${bad ? ' shake' : ''}" id="pin" type="password" inputmode="numeric" autocomplete="off" maxlength="4" aria-label="PIN">
      <div class="error">${esc(msg)}</div>
    </div>`;
    const input = document.getElementById('pin');
    input.focus();
    input.oninput = async () => {
      input.value = input.value.replace(/\D/g, '').slice(0, 4);
      if (input.value.length < 4) return;
      if (!first) { first = input.value; return draw(); }
      if (input.value !== first) { first = null; return draw('الرقمين مش زي بعض. ابدأ تاني.', true); }
      state.salt = crypto.getRandomValues(new Uint8Array(16));
      state.key = await pinKey(first, state.salt);
      state.content = { pairing, snapshot };
      state.meta = { shop: pairing.shop, fails: 0, lockedUntil: 0 };
      await persist();
      await save('meta', state.meta);
      toast('تم الربط');
      main();
    };
  };
  draw();
}

// ---- Lock screen

function lockScreen(msg = '', bad = false) {
  state.key = null; state.content = null;
  const wait = Math.ceil((state.meta.lockedUntil - Date.now()) / 1000);
  app.innerHTML = `<div class="page center-page">
    <img class="logo" src="icons/icon-192.png" alt="">
    <h1>${esc(state.meta.shop || 'ميزان')}</h1>
    <div class="muted">اكتب الـPIN</div>
    <input class="pin-input${bad ? ' shake' : ''}" id="pin" type="password" inputmode="numeric" autocomplete="off" maxlength="4" aria-label="PIN" ${wait > 0 ? 'disabled' : ''}>
    <div class="error">${wait > 0 ? `استنى ${wait} ثانية وجرّب تاني.` : esc(msg)}</div>
    <button class="btn quiet" id="forgot">نسيت الـPIN؟</button>
  </div>`;
  if (wait > 0) { setTimeout(() => lockScreen(), Math.min(wait, 5) * 1000); return; }
  const input = document.getElementById('pin');
  input.focus();
  input.oninput = async () => {
    input.value = input.value.replace(/\D/g, '').slice(0, 4);
    if (input.value.length < 4) return;
    const pin = input.value;
    input.disabled = true;
    try {
      const v = await openVault(state.vault, pin);
      Object.assign(state, { key: v.key, salt: v.salt, content: v.content });
      state.meta.fails = 0; state.meta.lockedUntil = 0;
      await save('meta', state.meta);
      main();
    } catch {
      state.meta.fails += 1;
      state.meta.lockedUntil = Date.now() + lockSeconds(state.meta.fails) * 1000;
      await save('meta', state.meta);
      lockScreen('الـPIN غلط.', true);
    }
  };
  document.getElementById('forgot').onclick = async () => {
    if (!confirm('مفيش طريقة نرجّع بيها الـPIN. هنمسح الداتا اللي على الموبايل وتربطه من جديد من الكمبيوتر. موافق؟')) return;
    await wipe();
    state.vault = null; state.meta = { shop: '', fails: 0, lockedUntil: 0 };
    welcome();
  };
}

// ---- Camera

let scanning = null;

/** mode 'pair': read a pairing QR. mode 'sync': read a summary (a loop of QR pieces). */
async function scan(mode) {
  const box = document.createElement('div');
  box.className = 'scanner';
  box.innerHTML = `<video playsinline muted autoplay></video><div class="frame"></div>
    <div class="panel"><div id="scan-msg">${mode === 'pair' ? 'وجّه الكاميرا على مربع الربط اللي على الكمبيوتر' : 'دوس «ابعت للموبايل» على الكمبيوتر، ووجّه الكاميرا على المربع'}</div>
    <div class="progress"><div id="scan-bar"></div></div><button class="btn" id="scan-cancel">إلغاء</button></div>`;
  document.body.appendChild(box);
  const video = box.querySelector('video');
  const msg = box.querySelector('#scan-msg');
  const bar = box.querySelector('#scan-bar');
  const collector = new FrameCollector();
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  let stream = null, stopped = false, last = 0, busy = false;
  const stop = () => {
    stopped = true; scanning = null;
    stream?.getTracks().forEach((t) => t.stop());
    box.remove();
  };
  scanning = stop;
  box.querySelector('#scan-cancel').onclick = stop;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false });
  } catch {
    msg.innerHTML = isIos()
      ? 'مش قادرين نفتح الكاميرا. افتح <b>الإعدادات ← ميزان</b> أو <b>الإعدادات ← Safari ← الكاميرا</b> واسمح بالكاميرا، وجرّب تاني.'
      : 'مش قادرين نفتح الكاميرا. اسمح لميزان بالكاميرا من إعدادات المتصفح وجرّب تاني.';
    return;
  }
  if (stopped) { stream.getTracks().forEach((t) => t.stop()); return; }
  video.srcObject = stream;
  await video.play().catch(() => {});

  const tick = async (now) => {
    if (stopped) return;
    requestAnimationFrame(tick);
    if (busy || now - last < 60 || video.readyState < 2) return;
    last = now;
    // Only the middle square (where the white frame is), at most 640 px: much faster to read, so fewer pieces are missed.
    const side = Math.round(Math.min(video.videoWidth, video.videoHeight) * 0.9);
    const sx = Math.round((video.videoWidth - side) / 2), sy = Math.round((video.videoHeight - side) / 2);
    canvas.width = canvas.height = Math.min(640, side);
    ctx.drawImage(video, sx, sy, side, side, 0, 0, canvas.width, canvas.width);
    const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const code = window.jsQR(img.data, img.width, img.height, { inversionAttempts: 'dontInvert' });
    if (!code || !code.data) return;
    if (mode === 'pair') {
      const p = parsePairing(code.data);
      if (!p) { msg.textContent = code.data.startsWith('MZ1/') ? 'ده تحديث، مش مربع الربط. اربط الأول من «الإعدادات ← الموبايل».' : 'ده مش مربع ربط ميزان.'; return; }
      navigator.vibrate?.(80);
      stop();
      choosePin(p);
      return;
    }
    if (parsePairing(code.data)) { msg.textContent = 'ده مربع الربط. للتحديث دوس «ابعت للموبايل» على الكمبيوتر.'; return; }
    if (!collector.add(code.data)) return;
    bar.style.width = `${Math.round((collector.got / collector.count) * 100)}%`;
    msg.textContent = `اتقرا ${collector.got} من ${collector.count}`;
    if (!collector.done) return;
    busy = true;
    try {
      const snap = await openEnvelope(collector.envelope(), state.content.pairing);
      state.content.snapshot = snap;
      state.meta.shop = snap.shop || state.meta.shop;
      await persist();
      await save('meta', state.meta);
      navigator.vibrate?.([60, 40, 60]);
      stop();
      toast('اتحدّث');
      main();
    } catch (e) {
      busy = false;
      collector.reset();
      msg.textContent = e instanceof NotPairedError
        ? 'الموبايل ده مش مربوط بالمحل ده (أو اتفك ربطه). اربطه من جديد من «الإعدادات ← الموبايل».'
        : 'حصلت مشكلة في القراءة. خلي الكاميرا ثابتة وجرّب تاني.';
    }
  };
  requestAnimationFrame(tick);
}

// ---- Main screen

const TABS = [['summary', 'الملخص'], ['profit', 'المكسب'], ['customers', 'الزبائن'], ['suppliers', 'الموردين'], ['tafareed', 'تفاريد'], ['stock', 'المخزن']];

function main() {
  const snap = state.content?.snapshot;
  const today = cairoToday();
  const stale = snap && snap.date < today;
  app.innerHTML = `
    <header class="topbar">
      <div class="row">
        <div class="shop">${esc(snap?.shop || state.content.pairing.shop)}</div>
        <button class="btn primary refresh" id="refresh">حدّث</button>
        <button class="btn menu" id="menu" aria-label="القايمة">⋮</button>
      </div>
      ${snap ? `<div class="updated${stale ? ' stale' : ''}">${stale ? `الأرقام دي من يوم ${dayText(snap.date)}. حدّث من الكمبيوتر.` : `آخر تحديث: ${esc(whenText(snap.at))}`}</div>` : ''}
    </header>
    <section class="content" id="content"></section>
    <nav class="tabs">${TABS.map(([k, l]) => `<button data-tab="${k}" class="${state.tab === k ? 'on' : ''}">${l}</button>`).join('')}</nav>`;
  document.getElementById('refresh').onclick = () => scan('sync');
  document.getElementById('menu').onclick = menu;
  app.querySelectorAll('.tabs button').forEach((b) => (b.onclick = () => { state.tab = b.dataset.tab; state.query = ''; state.lateOnly = false; main(); }));
  const c = document.getElementById('content');
  if (!snap) {
    c.innerHTML = `<div class="empty"><h2>لسه مفيش أرقام</h2>على الكمبيوتر دوس <b>«ابعت للموبايل»</b>، وهنا دوس <b>«حدّث»</b> ووجّه الكاميرا على المربع.</div>`;
    return;
  }
  ({ summary, profit, customers: people, suppliers: people, tafareed, stock }[state.tab] || summary)(c, snap, state.tab);
}

const stat = (label, value, sub = '', cls = '') =>
  `<div class="stat ${cls}"><div class="label">${label}</div><div class="value${value < 0 ? ' neg' : ''}">${money(value)} <small>ج</small></div>${sub ? `<div class="sub">${sub}</div>` : ''}</div>`;

const notFinal = (f) => (f ? ' <span class="tag">مش نهائي</span>' : '');
/** "+12%" in green / "-5%" in red, next to a figure compared with an earlier one. */
const chg = (now, before) => { const t = change(now, before); return t ? ` <span class="chg ${t[0] === '-' ? 'down' : 'up'}">${t}</span>` : ''; };
const dm = (iso) => dayText(iso).slice(0, 5); // "dd/mm"

function summary(c, s) {
  const late = lateCustomers(s);
  const cmp = s.compare;
  const row = (label, f, cls = '') => `<tr class="${cls}"><td>${label}</td><td class="num">${money(f.sales)}</td><td class="num${f.netProfit < 0 ? ' neg' : ''}">${money(f.netProfit)}${f.notFinal ? ' *' : ''}</td></tr>`;
  c.innerHTML = `
    ${s.belowCost?.invoices ? `<div class="card note warn-line">النهارده <b>${s.belowCost.invoices}</b> ${s.belowCost.invoices === 1 ? 'فاتورة فيها' : 'فواتير فيها'} بيع تحت التكلفة · الفرق <b class="ltr">${money(s.belowCost.loss)}</b> ج</div>` : ''}
    ${late.length ? `<button class="card note warn-line go" id="go-late">${late.length} ${late.length === 1 ? 'زبون متأخر' : 'زباين متأخرين'} أكتر من ${s.lateDays} يوم · عليهم <b class="ltr">${money(late.reduce((t, x) => t + x[2], 0))}</b> ج <span class="arrow">←</span></button>` : ''}
    <h2>النهارده</h2>
    <div class="stats">
      ${stat('المبيعات', s.today.sales, `كاش ${money(s.today.cashSales)} · آجل ${money(s.today.creditSales)}`, 'wide')}
      ${stat('المكسب' + notFinal(s.today.notFinal), s.today.netProfit)}
      ${stat('المصاريف', s.today.expenses)}
      ${s.todayMoney ? stat('اتحصّل من الزبائن', s.todayMoney.collections) + stat('اتدفع للموردين', s.todayMoney.supplierPayments) : ''}
    </div>
    ${cmp ? `<div class="card"><h2>قارن</h2><table class="lines cmp">
      <tr class="head"><td></td><td class="num">المبيعات</td><td class="num">المكسب</td></tr>
      ${row('النهارده', { sales: s.today.sales, netProfit: s.today.netProfit, notFinal: s.today.notFinal }, 'strong')}
      ${row(`امبارح <span class="muted small ltr">${dm(addDays(s.date, -1))}</span>`, cmp.yesterday)}
      ${row(`الأسبوع اللي فات <span class="muted small ltr">${dm(addDays(s.date, -7))}</span>`, cmp.lastWeek)}
    </table>${[cmp.yesterday, cmp.lastWeek, s.today].some((f) => f.notFinal) ? '<div class="muted small">* مش نهائي: فيه عربية لسه حسابها ما اتعملش.</div>' : ''}</div>` : ''}
    <h2>الشهر لحد النهارده</h2>
    <div class="stats">
      ${stat('المبيعات', s.month.sales, cmp ? `الشهر اللي فات لحد يوم ${dm(cmp.lastMonth.to)}: ${money(cmp.lastMonth.sales)}${chg(s.month.sales, cmp.lastMonth.sales)}` : '', 'wide')}
      ${stat('المكسب' + notFinal(s.month.notFinal), s.month.netProfit, cmp ? `اللي فات: ${money(cmp.lastMonth.netProfit)}${chg(s.month.netProfit, cmp.lastMonth.netProfit)}` : '')}
      ${stat('المصاريف', s.month.expenses, cmp ? `اللي فات: ${money(cmp.lastMonth.expenses)}${chg(s.month.expenses, cmp.lastMonth.expenses)}` : '')}
    </div>
    <h2>الحسابات</h2>
    <div class="stats">
      ${stat('لينا عند الزبائن', s.receivableTotal)}
      ${stat('علينا للموردين', s.payableTotal)}
      ${s.advances.owedToUs || s.advances.weOwe ? stat('سلف لينا', s.advances.owedToUs, s.advances.weOwe ? `سلف علينا ${money(s.advances.weOwe)}` : '') : ''}
    </div>
    ${s.awaitingTrucks ? `<div class="card note">عربيات مستنية حساب: <b>${s.awaitingTrucks}</b></div>` : ''}
    <div class="card"><h2>الفلوس</h2><table class="lines">
      ${s.money.map((m) => `<tr><td>${esc(m.name)}</td><td class="num${m.balance < 0 ? ' neg' : ''}">${money(m.balance)}</td></tr>`).join('')}
      <tr class="total-row"><td>الإجمالي</td><td class="num">${money(s.moneyTotal)}</td></tr>
    </table></div>`;
  const go = c.querySelector('#go-late');
  if (go) go.onclick = () => { state.tab = 'customers'; state.query = ''; state.lateOnly = true; main(); };
}

function people(c, s, tab) {
  const isCust = tab === 'customers';
  const rows = isCust ? s.customers : s.suppliers;
  const total = isCust ? s.receivableTotal : s.payableTotal;
  const late = isCust ? lateCustomers(s) : [];
  const lateOnly = isCust && state.lateOnly && late.length > 0;
  c.innerHTML = `
    <input class="search" id="q" type="search" placeholder="${isCust ? 'دوّر على زبون بالاسم' : 'دوّر على مورد بالاسم'}" value="${esc(state.query)}" autocomplete="off">
    ${late.length ? `<div class="chips"><button data-late="0" class="${lateOnly ? '' : 'on'}">الكل (${rows.length})</button><button data-late="1" class="${lateOnly ? 'on' : ''}">المتأخرين أكتر من ${s.lateDays} يوم (${late.length})</button></div>` : ''}
    <div class="muted small gap-below">${lateOnly
      ? `المتأخرين: <b class="ltr">${money(late.reduce((t, x) => t + x[2], 0))}</b> ج · ${late.length} زبون`
      : `${isCust ? 'لينا عند الزبائن' : 'علينا للموردين'}: <b class="ltr">${money(total)}</b> ج · ${rows.length} ${isCust ? 'زبون' : 'مورد'}`}</div>
    <div id="list"></div>`;
  c.querySelectorAll('[data-late]').forEach((b) => (b.onclick = () => { state.lateOnly = b.dataset.late === '1'; people(c, s, tab); }));
  const list = c.querySelector('#list');
  const draw = () => {
    const q = normalizeArabic(state.query);
    const base = lateOnly ? late : rows;
    const shown = q ? base.filter((r) => normalizeArabic(r[0]).includes(q)) : base;
    list.innerHTML = shown.length === 0
      ? `<div class="empty">${q ? 'مفيش اسم كده' : isCust ? 'مفيش زبون عليه فلوس' : 'مفيش مورد ليه فلوس'}</div>`
      : shown.map((r) => {
        const [name, phone, amount, lastPay, lateBy] = r;
        const tel = phone ? phone.replace(/[^\d+]/g, '') : '';
        return `<div class="person">
          <div class="who"><div class="name">${esc(name)}</div>
            <div class="muted small">${tel ? `<span class="ltr">${esc(phone)}</span>` : 'مفيش رقم'}${isCust ? ` · آخر دفعة: ${lastPay ? dayText(lastPay) : 'لسه'}` : ''}</div>${lateBy ? `<div class="small late">متأخر ${lateBy} يوم</div>` : ''}</div>
          <div class="amount">${money(amount)}</div>
          ${tel ? `<a class="call" href="tel:${esc(tel)}" aria-label="اتصل بـ ${esc(name)}">📞</a>` : '<span class="call none">مفيش</span>'}
        </div>`;
      }).join('');
  };
  const q = c.querySelector('#q');
  q.oninput = () => { state.query = q.value; draw(); };
  draw();
}

/** تفاريد الزبائن of the last day with sales: the same as the printed sheet on the computer (Mans 2026-12-04). */
function tafareed(c, s) {
  const t = s.tafareed;
  if (!t) {
    c.innerHTML = `<div class="empty">${s.tafareed === null ? 'لسه مفيش زبون اشترى حاجة' : 'التفاريد محتاجة نسخة أحدث من ميزان على الكمبيوتر'}</div>`;
    return;
  }
  const dayTotal = t.customers.reduce((sum, x) => sum + x[1], 0);
  c.innerHTML = `
    <h2>تفاريد الزبائن · يوم <span class="ltr">${dayText(t.date)}</span></h2>
    ${t.date < s.date ? `<div class="card note">دي تفاريد آخر يوم فيه بيع (${dayText(t.date)}).</div>` : ''}
    <input class="search" id="q" type="search" placeholder="دوّر على زبون بالاسم" value="${esc(state.query)}" autocomplete="off">
    <div class="muted small gap-below">${t.customers.length} زبون · إجمالي اليوم: <b class="ltr">${money(dayTotal)}</b> ج</div>
    <div id="list"></div>`;
  const list = c.querySelector('#list');
  const draw = () => {
    const q = normalizeArabic(state.query);
    const shown = q ? t.customers.filter((x) => normalizeArabic(x[0]).includes(q)) : t.customers;
    list.innerHTML = shown.length === 0
      ? `<div class="empty">${q ? 'مفيش اسم كده' : 'مفيش زبون اشترى في اليوم ده'}</div>`
      : shown.map(([name, total, lines]) => `<div class="card taf">
          <div class="taf-head"><span>الزبون / <b>${esc(name)}</b></span><span>إجمالي اليوم: <b class="ltr">${money(total)}</b></span></div>
          <table class="lines taf-lines">
            <tr class="head"><td>الصنف</td><td class="num">الكمية</td><td class="num">السعر</td><td class="num">الإجمالي</td></tr>
            ${lines.map(([item, piece, q, price, sum, unit]) => `<tr><td>${esc(item)}</td><td class="num q">${qty(q, piece, unit)}</td><td class="num">${money(price)}</td><td class="num">${money(sum)}</td></tr>`).join('')}
            <tr class="total-row"><td colspan="3">الإجمالي</td><td class="num">${money(total)}</td></tr>
          </table></div>`).join('');
  };
  const qi = c.querySelector('#q');
  qi.oninput = () => { state.query = qi.value; draw(); };
  draw();
}

/** «المخزن» (laptop README 94/98): the shop's own stock with its value, a search, units and order; apart, the trucks
 * still being sold for their supplier. A summary from an older laptop has rows [item, by piece, qty] only. */
function stock(c, s) {
  const withValue = s.stock.some((r) => r.length > 3);
  const units = [...new Set([...s.stock.map((r) => unitKey(r[1], r[4])), ...(s.stockTrucks || []).map((t) => unitKey(t[1], t[5]))])];
  const truckUnit = (t) => t[5];
  if (state.stockUnit !== 'all' && !units.includes(state.stockUnit)) state.stockUnit = 'all';
  const chip = (key, value, label) => `<button data-${key}="${value}" class="${state[key === 'unit' ? 'stockUnit' : 'stockSort'] === value ? 'on' : ''}">${label}</button>`;
  c.innerHTML = `
    <input class="search" id="q" type="search" placeholder="دوّر على صنف" value="${esc(state.query)}" autocomplete="off">
    ${units.length > 1 ? `<div class="chips">${chip('unit', 'all', 'الكل')}${['kg', 'tola', 'p', 'l'].filter((u) => units.includes(u)).map((u) => chip('unit', u, UNIT_NAMES[u])).join('')}</div>` : ''}
    <div class="chips"><span class="muted small">رتّب:</span>${chip('sort', 'name', 'بالاسم')}${chip('sort', 'qty', 'بالكمية')}${withValue ? chip('sort', 'value', 'بالقيمة') : ''}</div>
    <div id="list"></div>
    ${s.awaitingTrucks ? `<div class="card note">عربيات مستنية حساب: <b>${s.awaitingTrucks}</b></div>` : ''}`;
  c.querySelectorAll('[data-unit]').forEach((b) => (b.onclick = () => { state.stockUnit = b.dataset.unit; stock(c, s); }));
  c.querySelectorAll('[data-sort]').forEach((b) => (b.onclick = () => { state.stockSort = b.dataset.sort; stock(c, s); }));
  const list = c.querySelector('#list');
  const draw = () => {
    const rows = filterStock(s.stock, { q: state.query, unit: state.stockUnit, sort: state.stockSort });
    const nq = normalizeArabic(state.query);
    const trucks = (s.stockTrucks || []).filter((t) => (state.stockUnit === 'all' || unitKey(t[1], truckUnit(t)) === state.stockUnit) && (!nq || normalizeArabic(t[0]).includes(nq)));
    const value = rows.reduce((t, r) => t + (r[3] ?? 0), 0);
    list.innerHTML = `<div class="card"><h2>مخزن المحل</h2>
      ${withValue ? `<div class="muted small gap-below">قيمته بسعر التكلفة: <b class="ltr">${money(value)}</b> ج · ${rows.length} صنف</div>` : ''}
      ${rows.length === 0 ? `<div class="empty">${nq ? 'مفيش صنف كده' : 'المخزن فاضي'}</div>`
        : `<table class="lines stock-lines">${withValue ? '<tr class="head"><td>الصنف</td><td class="num">الكمية</td><td class="num">القيمة</td></tr>' : ''}
          ${rows.map((r) => `<tr class="${r[2] < 0 ? 'neg-row' : ''}"><td>${esc(r[0])}${r[2] < 0 ? ' <span class="tag red">بالسالب</span>' : ''}</td>
            <td class="num q${r[2] < 0 ? ' neg' : ''}">${qty(r[2], r[1], r[4])}</td>${withValue ? `<td class="num${r[3] < 0 ? ' neg' : ''}">${money(r[3])}</td>` : ''}</tr>`).join('')}
          ${withValue && rows.length > 1 ? `<tr class="total-row"><td colspan="2">الإجمالي</td><td class="num">${money(value)}</td></tr>` : ''}</table>`}</div>
      ${trucks.length ? `<div class="card"><h2>عربيات لسه بتتباع للمورد</h2><div class="muted small gap-below">مش من مخزن المحل ومش في القيمة.</div>
        <table class="lines stock-lines">${trucks.map((t) => `<tr><td>${esc(t[0])}<div class="muted small">${[t[3] ? esc(t[3]) : '', t[4] ? 'السعر بعدين' : 'بالعمولة'].filter(Boolean).join(' · ')}</div></td>
          <td class="num q">${qty(t[2], t[1], truckUnit(t))}</td></tr>`).join('')}</table></div>` : ''}`;
  };
  const qi = c.querySelector('#q');
  qi.oninput = () => { state.query = qi.value; draw(); };
  draw();
}

/** «المكسب» (laptop README 98): the last 30 days by the day of the sale (as «المكسب» on the laptop), this month by item,
 * and this month's expenses with the notes of «تقرير المصاريف». */
function profit(c, s) {
  if (!s.profitDays) {
    c.innerHTML = '<div class="empty">صفحة المكسب محتاجة نسخة أحدث من ميزان على الكمبيوتر. حدّث البرنامج وابعت تاني.</div>';
    return;
  }
  const v = state.profitView;
  c.innerHTML = `<div class="chips">
      <button data-v="days" class="${v === 'days' ? 'on' : ''}">آخر 30 يوم</button>
      <button data-v="items" class="${v === 'items' ? 'on' : ''}">حسب الصنف</button>
      <button data-v="expenses" class="${v === 'expenses' ? 'on' : ''}">المصاريف</button></div><div id="pv"></div>`;
  c.querySelectorAll('[data-v]').forEach((b) => (b.onclick = () => { state.profitView = b.dataset.v; profit(c, s); }));
  const pv = c.querySelector('#pv');
  ({ days: profitDays, items: profitItems, expenses: expensesView }[v] || profitDays)(pv, s);
}

function profitDays(c, s) {
  const p = s.profitDays;
  const days = p.rows.map((r, i) => ({ date: addDays(p.from, i), sales: r ? r[0] : 0, profit: r ? r[1] : 0, unknown: r ? r[2] : 0 }));
  const sales = days.reduce((t, d) => t + d.sales, 0), net = days.reduce((t, d) => t + d.profit, 0), unknown = days.reduce((t, d) => t + d.unknown, 0);
  // One bar a day: up = profit (green), down = loss (red); the zero line sits as high as the biggest loss needs.
  const up = Math.max(0, ...days.map((d) => d.profit)), down = Math.max(0, ...days.map((d) => -d.profit));
  const H = 120, scale = (H - 8) / Math.max(1, up + down), zero = 4 + up * scale;
  const W = 300, bw = W / 30;
  const bars = days.map((d, i) => {
    if (!d.profit) return '';
    const h = Math.max(2, Math.abs(d.profit) * scale), x = W - (i + 1) * bw + 1; // right to left: oldest on the right
    const y = d.profit > 0 ? zero - h : zero;
    return `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${(bw - 2).toFixed(1)}" height="${h.toFixed(1)}" rx="2" class="${d.profit > 0 ? 'up' : 'down'}"/>`;
  }).join('');
  const hits = days.map((d, i) => `<rect x="${(W - (i + 1) * bw).toFixed(1)}" y="0" width="${bw.toFixed(1)}" height="${H}" class="hit" data-i="${i}"/>`).join('');
  c.innerHTML = `
    <div class="stats">
      ${stat('المبيعات', sales, `من ${dayText(p.from)} لـ ${dayText(p.to)}`, 'wide')}
      ${stat('صافي المكسب', net)}
      ${stat('متوسط اليوم', Math.round(net / 30))}
    </div>
    <div class="card chart-card"><h2>المكسب كل يوم</h2>
      <svg class="bars" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="صافي المكسب كل يوم في آخر 30 يوم">
        <line x1="0" x2="${W}" y1="${zero}" y2="${zero}" class="base"/>${bars}${hits}</svg>
      <div class="axis"><span class="ltr">${dm(p.from)}</span><span class="ltr">${dm(p.to)}</span></div>
      <div class="tip muted small" id="tip">دوس على أي يوم تشوف أرقامه.</div></div>
    ${unknown ? `<div class="card note">فيه مبيعات <b class="ltr">${money(unknown)}</b> ج من عربيات لسه فاتورتها ما اتعملتش: داخلة في المبيعات، ومكسبها يتحسب لما الفاتورة تتعمل.</div>` : ''}
    <div class="card"><table class="lines">
      <tr class="head"><td>اليوم</td><td class="num">المبيعات</td><td class="num">المكسب</td></tr>
      ${days.filter((d) => d.sales || d.profit || d.unknown).reverse().map((d) => `<tr><td class="ltr-cell">${dayText(d.date)}${d.unknown ? ' <span class="tag">مش نهائي</span>' : ''}</td>
        <td class="num">${money(d.sales)}</td><td class="num${d.profit < 0 ? ' neg' : ''}">${money(d.profit)}</td></tr>`).join('') || '<tr><td colspan="3" class="empty">مفيش بيع في آخر 30 يوم</td></tr>'}
    </table><div class="muted small">زي شاشة «المكسب» على الكمبيوتر (حسب يوم البيع، بعد المصاريف).</div></div>`;
  const tip = c.querySelector('#tip');
  c.querySelectorAll('.hit').forEach((r) => (r.onclick = () => {
    const d = days[Number(r.dataset.i)];
    c.querySelectorAll('.hit.sel').forEach((x) => x.classList.remove('sel'));
    r.classList.add('sel');
    tip.innerHTML = `<b class="ltr">${dayText(d.date)}</b>: مبيعات ${money(d.sales)} · مكسب <b class="${d.profit < 0 ? 'neg' : ''}">${money(d.profit)}</b>${d.unknown ? ' · مش نهائي' : ''}`;
  }));
}

function profitItems(c, s) {
  const p = s.profitItems;
  const sales = p.rows.reduce((t, r) => t + r[3], 0), prof = p.rows.reduce((t, r) => t + r[4], 0), unknown = p.rows.reduce((t, r) => t + r[5], 0);
  c.innerHTML = `
    <div class="muted small gap-below">الشهر ده: من ${dayText(p.from)} لـ ${dayText(p.to)} · الأحسن الأول</div>
    <div class="stats">${stat('المبيعات', sales)}${stat('مكسب البيع', prof)}</div>
    ${unknown ? `<div class="card note">فيه مبيعات <b class="ltr">${money(unknown)}</b> ج لسه من غير تكلفة (عربيتها فاتورتها ما اتعملتش): مكسبها مش محسوب هنا.</div>` : ''}
    ${p.rows.length === 0 ? '<div class="empty">مفيش بيع الشهر ده</div>' : p.rows.map(([name, piece, q, sl, pr, un, unit]) => `<div class="card item-row">
      <div class="item-head"><b>${esc(name)}</b><span class="ltr${pr < 0 ? ' neg' : ''}"><b>${money(pr)}</b> <small class="muted">مكسب</small></span></div>
      <div class="muted small">${qty(q, piece, unit)} · مبيعات ${money(sl)}${q ? ` · متوسط السعر ${money(Math.round((sl * 1000) / q))}` : ''}${un ? ` · <span class="tag">${money(un)} مش نهائي</span>` : ''}</div></div>`).join('')}
    <div class="muted small">مكسب البيع بس: الهالك والمصاريف مش داخلين هنا.</div>`;
}

function expensesView(c, s) {
  const e = s.expenses;
  const total = e.rows.reduce((t, r) => t + r[1], 0), prev = e.rows.reduce((t, r) => t + r[3], 0);
  const days = Math.round((Date.parse(e.to + 'T00:00:00Z') - Date.parse(e.from + 'T00:00:00Z')) / 86400000) + 1;
  const notes = expenseNotes(e);
  c.innerHTML = `
    <div class="muted small gap-below">الشهر ده: من ${dayText(e.from)} لـ ${dayText(e.to)} · مقارن بالـ${days} يوم اللي قبلها</div>
    <div class="stats">
      ${stat('المصاريف', total, `اللي قبلها: ${money(prev)}${chg(total, prev)}`, 'wide')}
      ${stat('في اليوم', Math.round(total / days))}
      ${stat('أكبر مصروف', e.rows[0]?.[1] ?? 0, e.rows[0] ? esc(e.rows[0][0]) : '')}
    </div>
    ${notes.length ? `<div class="card"><h2>ملاحظات تساعدك تقلل المصاريف</h2><ul class="notes">${notes.map((n) => `<li>${esc(n)}</li>`).join('')}</ul></div>` : ''}
    <div class="card">${e.rows.length === 0 ? '<div class="empty">مفيش مصاريف الشهر ده</div>' : `<table class="lines">
      <tr class="head"><td>النوع</td><td class="num">المبلغ</td><td class="num">قبلها</td></tr>
      ${e.rows.map(([name, amount, count, before]) => `<tr><td>${esc(name)}<div class="muted small">${count} مرة · ${total ? Math.round((amount * 100) / total) : 0}%</div></td>
        <td class="num">${money(amount)}</td><td class="num muted">${money(before)}${chg(amount, before)}</td></tr>`).join('')}
      <tr class="total-row"><td>الإجمالي</td><td class="num">${money(total)}</td><td class="num">${money(prev)}</td></tr></table>`}
    ${e.left ? `<div class="muted small">«رد سلف قديمة» مش محسوبة مصاريف: ${money(e.left)} ج.</div>` : ''}</div>`;
}

function menu() {
  const back = document.createElement('div');
  back.className = 'sheet-back';
  back.innerHTML = `<div class="sheet">
    <button class="btn" data-a="lock">اقفل دلوقتي</button>
    <button class="btn" data-a="pin">غيّر الـPIN</button>
    <button class="btn danger" data-a="wipe">امسح الداتا من الموبايل</button>
    <button class="btn quiet" data-a="close">رجوع</button></div>`;
  document.body.appendChild(back);
  back.onclick = async (e) => {
    const a = e.target.dataset?.a;
    if (e.target === back || a === 'close') return back.remove();
    if (!a) return;
    back.remove();
    if (a === 'lock') lockScreen();
    if (a === 'pin') choosePin(state.content.pairing, state.content.snapshot);
    if (a === 'wipe' && confirm('هنمسح كل الداتا والربط من الموبايل ده. علشان ترجع تشوف الأرقام لازم تربطه تاني من الكمبيوتر. موافق؟')) {
      await wipe();
      state.vault = null; state.content = null; state.key = null; state.meta = { shop: '', fails: 0, lockedUntil: 0 };
      welcome();
    }
  };
}

// ---- Start

document.addEventListener('visibilitychange', () => {
  if (document.hidden) { state.hiddenAt = Date.now(); scanning?.(); return; }
  if (state.key && state.hiddenAt && Date.now() - state.hiddenAt > AUTO_LOCK_MS) lockScreen();
});

async function start() {
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
  try { await navigator.storage?.persist?.(); } catch { /* not offered: fine */ }
  state.vault = await load('vault');
  state.meta = (await load('meta')) || state.meta;
  if (state.vault) lockScreen(); else welcome();
}
start();
