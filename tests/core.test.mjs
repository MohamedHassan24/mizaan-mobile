// Phone logic against frames made by the laptop's own code (tests/fixtures/sample.json). Run: node --test tests/
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  FrameCollector, NotPairedError, lockSeconds, money, normalizeArabic, openEnvelope, openVault, parsePairing, pinKey, qty, sealVault, whenText,
} from '../core.js';

const fx = JSON.parse(readFileSync(new URL('./fixtures/sample.json', import.meta.url)));

test('pairing QR is read; anything else is not', () => {
  const p = parsePairing(fx.pairingA);
  assert.equal(p.shop, 'أسماك الحاج حسن');
  assert.match(p.tag, /^[0-9a-f]{8}$/);
  assert.equal(parsePairing(fx.frames[0]), null);
  assert.equal(parsePairing('https://example.com'), null);
});

test('frames in any order, with repeats and pieces of an older summary, give the summary to both paired phones', async () => {
  const c = new FrameCollector();
  c.add('MZ1/ffffff/0/3/AAAA'); // an older summary that was on the screen first
  for (const f of [...fx.frames].reverse()) c.add(f);
  c.add(fx.frames[0]);
  assert.equal(c.done, true);
  for (const pr of [fx.pairingA, fx.pairingB]) {
    const snap = await openEnvelope(c.envelope(), parsePairing(pr));
    assert.deepEqual(snap, fx.snapshot);
  }
});

test('a phone that is not paired cannot open it; a changed byte is caught', async () => {
  const c = new FrameCollector();
  fx.frames.forEach((f) => c.add(f));
  await assert.rejects(openEnvelope(c.envelope(), parsePairing(fx.pairingStranger)), NotPairedError);
  const bad = c.envelope(); bad[bad.length - 3] ^= 1;
  await assert.rejects(openEnvelope(bad, parsePairing(fx.pairingA)));
});

test('not done until every piece is there', () => {
  const c = new FrameCollector();
  c.add(fx.frames[0]);
  assert.equal(fx.frames.length > 1 ? c.done : true, fx.frames.length > 1 ? false : true);
  assert.equal(c.add('hello'), false);
});

test('the vault opens only with its PIN', async () => {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const v = await sealVault(await pinKey('4821', salt), salt, { pairing: parsePairing(fx.pairingA), snapshot: fx.snapshot });
  assert.equal(JSON.stringify(v).includes('مطعم'), false); // nothing readable is stored
  assert.deepEqual((await openVault(v, '4821')).content.snapshot, fx.snapshot);
  await assert.rejects(openVault(v, '4822'));
});

test('wrong PINs: 5 free tries, then waits that grow', () => {
  assert.deepEqual([4, 5, 6, 7, 20].map(lockSeconds), [0, 30, 60, 120, 3600]);
});

test('Arabic search and numbers', () => {
  assert.equal(normalizeArabic('مطعم الصيّاد'), normalizeArabic('مطعم الصياد'));
  assert.ok(normalizeArabic('المعلم حسن الإسكندراني').includes(normalizeArabic('اسكندراني')));
  assert.equal(normalizeArabic('أسماك المدينة'), normalizeArabic('اسماك المدينه'));
  assert.equal(money(1234550), '12,345.50');
  assert.equal(money(-20000), '-200');
  assert.equal(money(5), '0.05');
  assert.equal(qty(70500, false), '70.5 ك');
  assert.equal(qty(12000, true), '12 طاولة');
  assert.match(whenText('2026-12-03T19:40:00Z', new Date('2026-12-03T20:00:00Z')), /^النهارده 9:40/);
  assert.match(whenText('2026-12-02T19:40:00Z', new Date('2026-12-03T20:00:00Z')), /^امبارح/);
});
