# ميزان على الموبايل

The phone side of Mizaan (ميزان), the offline Arabic desktop app for fish traders. The shop owner sees a summary of his
shop on his phone, even at home, with no network between the phone and the laptop: the laptop shows the summary as a
short moving QR code and this app reads it with the camera.

- **No data here.** This repository and its website hold only the app's code. The shop's data never goes to the
  internet: it travels from the laptop's screen to the phone's camera, encrypted for the paired phones only, and is
  kept on the phone encrypted with the owner's PIN.
- **Works offline** after the first visit (service worker). Add it to the home screen (iPhone: Share → «إضافة إلى
  الشاشة الرئيسية»), otherwise iOS may clear its storage after 7 days without use.
- **Needs**: iPhone with iOS 16.4 or newer (iPhone 11 and later are fine), or Android with a recent Chrome.
- **Format**: pairing QR `MZP1/<tag>/<key>/<shop>`, summary QR loop `MZ1/<id>/<i>/<n>/<piece>`, envelope `MZM1…`
  (AES-256-GCM, deflate-raw). It must match the laptop's `src/main/services/mobile.ts`.

Screens: الملخص, المكسب, الزبائن, الموردين, تفاريد (the printed «تفاريد الزبائن» of the last day with sales, with search; from
laptop 1.0.0-rc.4, `snapshot.tafareed`), المخزن.

Since laptop README 98 (2.0.0, 2026-12-11), all optional (a summary from an older laptop still opens; the screens say
what needs a newer laptop): الملخص compares with yesterday, the same day last week and last month up to the same day
(`compare`), shows today's collections and supplier payments (`todayMoney`), sales below cost (`belowCost`) and late
payers (customers' 5th element, `lateDays`; tap → الزبائن «المتأخرين»). المخزن: the shop's own stock with its value at
cost and units قطعة / لتر (`stock` rows [item, by piece, qty, value, unit?]), search, unit and order chips, and the
trucks still sold for their supplier apart (`stockTrucks`). المكسب: the last 30 days by sale day with a bar per day
(`profitDays`), this month by item (`profitItems`), this month's expenses with the notes of «تقرير المصاريف»
(`expenses`; `expenseNotes` in core.js = the laptop's `notesOf`: keep them the same).

Files: `index.html`, `app.js` (screens), `core.js` (frames, decryption, PIN vault: no screen), `sw.js`, `app.css`,
`manifest.webmanifest`, `vendor/jsQR.js` (QR reader, Apache-2.0, see `vendor/jsQR-LICENSE`), `fonts/` (Cairo, SIL OFL,
see `fonts/Cairo-OFL.txt`).

Tests: `node tests/make-fixture.cjs` (needs `../mizaan` built) makes frames with the laptop's own code;
`node --test tests/core.test.mjs` checks the phone opens them.

Publishing: GitHub Pages from the `main` branch, folder `/`. Bump `VERSION` in `sw.js` on every change so phones pick it up.
