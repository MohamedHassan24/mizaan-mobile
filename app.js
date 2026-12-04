// ميزان على الموبايل: the screens. Data comes only from the shop's laptop through the camera (see core.js); this page
// never sends anything anywhere. Arabic, right to left, big buttons.
import {
  FrameCollector, NotPairedError, cairoToday, dayText, lockSeconds, money, normalizeArabic, openEnvelope, openVault, parsePairing, pinKey, qty,
  sealVault, whenText,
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

const TABS = [['summary', 'الملخص'], ['customers', 'الزبائن'], ['suppliers', 'الموردين'], ['tafareed', 'تفاريد'], ['stock', 'المخزن']];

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
  app.querySelectorAll('.tabs button').forEach((b) => (b.onclick = () => { state.tab = b.dataset.tab; state.query = ''; main(); }));
  const c = document.getElementById('content');
  if (!snap) {
    c.innerHTML = `<div class="empty"><h2>لسه مفيش أرقام</h2>على الكمبيوتر دوس <b>«ابعت للموبايل»</b>، وهنا دوس <b>«حدّث»</b> ووجّه الكاميرا على المربع.</div>`;
    return;
  }
  ({ summary, customers: people, suppliers: people, tafareed, stock }[state.tab] || summary)(c, snap, state.tab);
}

const stat = (label, value, sub = '', cls = '') =>
  `<div class="stat ${cls}"><div class="label">${label}</div><div class="value${value < 0 ? ' neg' : ''}">${money(value)} <small>ج</small></div>${sub ? `<div class="sub">${sub}</div>` : ''}</div>`;

function summary(c, s) {
  const notFinal = (f) => (f ? ' <span class="tag">مش نهائي</span>' : '');
  c.innerHTML = `
    <h2>النهارده</h2>
    <div class="stats">
      ${stat('المبيعات', s.today.sales, `كاش ${money(s.today.cashSales)} · آجل ${money(s.today.creditSales)}`, 'wide')}
      ${stat('المكسب' + notFinal(s.today.notFinal), s.today.netProfit)}
      ${stat('المصاريف', s.today.expenses)}
    </div>
    <h2>الشهر لحد النهارده</h2>
    <div class="stats">
      ${stat('المبيعات', s.month.sales, '', 'wide')}
      ${stat('المكسب' + notFinal(s.month.notFinal), s.month.netProfit)}
      ${stat('المصاريف', s.month.expenses)}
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
}

function people(c, s, tab) {
  const isCust = tab === 'customers';
  const rows = isCust ? s.customers : s.suppliers;
  const total = isCust ? s.receivableTotal : s.payableTotal;
  c.innerHTML = `
    <input class="search" id="q" type="search" placeholder="${isCust ? 'دوّر على زبون بالاسم' : 'دوّر على مورد بالاسم'}" value="${esc(state.query)}" autocomplete="off">
    <div class="muted small gap-below">${isCust ? 'لينا عند الزبائن' : 'علينا للموردين'}: <b class="ltr">${money(total)} ج</b> · ${rows.length} ${isCust ? 'زبون' : 'مورد'}</div>
    <div id="list"></div>`;
  const list = c.querySelector('#list');
  const draw = () => {
    const q = normalizeArabic(state.query);
    const shown = q ? rows.filter((r) => normalizeArabic(r[0]).includes(q)) : rows;
    list.innerHTML = shown.length === 0
      ? `<div class="empty">${q ? 'مفيش اسم كده' : isCust ? 'مفيش زبون عليه فلوس' : 'مفيش مورد ليه فلوس'}</div>`
      : shown.map((r) => {
        const [name, phone, amount, lastPay] = r;
        const tel = phone ? phone.replace(/[^\d+]/g, '') : '';
        return `<div class="person">
          <div class="who"><div class="name">${esc(name)}</div>
            <div class="muted small">${tel ? `<span class="ltr">${esc(phone)}</span>` : 'مفيش رقم'}${isCust ? ` · آخر دفعة: ${lastPay ? dayText(lastPay) : 'لسه'}` : ''}</div></div>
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
    <div class="muted small gap-below">${t.customers.length} زبون · إجمالي اليوم: <b class="ltr">${money(dayTotal)} ج</b></div>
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
            ${lines.map(([item, piece, q, price, sum]) => `<tr><td>${esc(item)}</td><td class="num q">${qty(q, piece)}</td><td class="num">${money(price)}</td><td class="num">${money(sum)}</td></tr>`).join('')}
            <tr class="total-row"><td colspan="3">الإجمالي</td><td class="num">${money(total)}</td></tr>
          </table></div>`).join('');
  };
  const qi = c.querySelector('#q');
  qi.oninput = () => { state.query = qi.value; draw(); };
  draw();
}

function stock(c, s) {
  c.innerHTML = `<div class="card"><h2>المخزن دلوقتي</h2>${s.stock.length === 0 ? '<div class="empty">المخزن فاضي</div>'
    : `<table class="lines">${s.stock.map(([name, piece, q]) => `<tr><td>${esc(name)}</td><td class="num">${qty(q, piece)}</td></tr>`).join('')}</table>`}</div>
    ${s.awaitingTrucks ? `<div class="card note">عربيات مستنية حساب: <b>${s.awaitingTrucks}</b></div>` : ''}`;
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
