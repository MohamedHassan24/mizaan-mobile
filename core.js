// ميزان على الموبايل: the logic, with no screen. Works in Safari (iOS 16.4+), Chrome, and Node 22 (tests).
// It mirrors the laptop's src/main/services/mobile.ts exactly:
//   pairing QR  "MZP1/<tag hex 8>/<key base64url 32 bytes>/<shop name, URI-encoded>"
//   summary QR  "MZ1/<id>/<index>/<count>/<piece of base64url>", repeated in a loop
//   envelope    "MZM1" | phones (1) | per phone: tag (4) + iv (12) + wrapped key (32 + 16) | iv (12) | ciphertext + tag
//   content     deflate-raw JSON, AES-256-GCM
// On the phone everything is kept in a "vault" encrypted with a key made from the owner's PIN (PBKDF2), so a lost phone
// shows nothing without the PIN.

const enc = new TextEncoder();
const dec = new TextDecoder();
const subtle = globalThis.crypto.subtle;

export function b64urlToBytes(s) {
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function bytesToB64url(u) {
  let bin = '';
  for (let i = 0; i < u.length; i++) bin += String.fromCharCode(u[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

const hex = (u) => Array.from(u, (b) => b.toString(16).padStart(2, '0')).join('');

/** Read a pairing QR, or null if the text is not one. */
export function parsePairing(text) {
  const m = /^MZP1\/([0-9a-f]{8})\/([A-Za-z0-9_-]{43})\/(.*)$/.exec(text.trim());
  if (!m) return null;
  let shop = '';
  try { shop = decodeURIComponent(m[3]); } catch { shop = ''; }
  return { tag: m[1], key: m[2], shop: shop || 'ميزان' };
}

/** Collects the pieces of one summary as the camera reads them (any order, repeats, other summaries ignored). */
export class FrameCollector {
  constructor() { this.reset(); }
  reset() { this.id = null; this.count = 0; this.pieces = new Map(); }
  /** Returns true when the text was a summary piece. */
  add(text) {
    const m = /^MZ1\/([0-9a-f]+)\/(\d+)\/(\d+)\/([A-Za-z0-9_-]*)$/.exec(text);
    if (!m) return false;
    const [, id, i, n, piece] = m;
    if (this.id !== id) { this.id = id; this.count = Number(n); this.pieces = new Map(); } // a new summary started
    this.pieces.set(Number(i), piece);
    return true;
  }
  get got() { return this.pieces.size; }
  get done() { return this.id !== null && this.pieces.size >= this.count; }
  envelope() {
    if (!this.done) return null;
    return b64urlToBytes(Array.from({ length: this.count }, (_, i) => this.pieces.get(i)).join(''));
  }
}

async function inflateRaw(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Response(stream).text();
}

export class NotPairedError extends Error {}

/** Open an envelope with this phone's pairing. Throws NotPairedError if it was not made for this phone. */
export async function openEnvelope(envelope, pairing) {
  if (dec.decode(envelope.slice(0, 4)) !== 'MZM1') throw new Error('not a Mizaan summary');
  const phoneKey = await subtle.importKey('raw', b64urlToBytes(pairing.key), 'AES-GCM', false, ['decrypt']);
  const n = envelope[4];
  let at = 5, raw = null;
  for (let i = 0; i < n; i++, at += 64) {
    if (hex(envelope.slice(at, at + 4)) === pairing.tag) {
      raw = await subtle.decrypt({ name: 'AES-GCM', iv: envelope.slice(at + 4, at + 16) }, phoneKey, envelope.slice(at + 16, at + 64));
    }
  }
  if (!raw) throw new NotPairedError('this phone is not paired with that shop');
  const contentKey = await subtle.importKey('raw', raw, 'AES-GCM', false, ['decrypt']);
  const zipped = await subtle.decrypt({ name: 'AES-GCM', iv: envelope.slice(at, at + 12) }, contentKey, envelope.slice(at + 12));
  const snap = JSON.parse(await inflateRaw(new Uint8Array(zipped)));
  if (snap.v !== 1) throw new Error('summary version ' + snap.v);
  return snap;
}

// ---- The vault: pairing + last summary, encrypted with a key from the PIN

export const PBKDF2_ROUNDS = 250000;

export async function pinKey(pin, salt) {
  const base = await subtle.importKey('raw', enc.encode(pin), 'PBKDF2', false, ['deriveKey']);
  return subtle.deriveKey({ name: 'PBKDF2', salt, iterations: PBKDF2_ROUNDS, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

export async function sealVault(key, salt, content) {
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(JSON.stringify(content))));
  return { v: 1, salt: bytesToB64url(salt), iv: bytesToB64url(iv), ct: bytesToB64url(ct) };
}

/** Throws when the PIN is wrong. */
export async function openVault(vault, pin) {
  const salt = b64urlToBytes(vault.salt);
  const key = await pinKey(pin, salt);
  const plain = await subtle.decrypt({ name: 'AES-GCM', iv: b64urlToBytes(vault.iv) }, key, b64urlToBytes(vault.ct));
  return { key, salt, content: JSON.parse(dec.decode(plain)) };
}

/** Seconds to wait after `fails` wrong PINs in a row (5 free tries, then longer and longer). */
export const lockSeconds = (fails) => (fails < 5 ? 0 : Math.min(3600, 30 * 2 ** (fails - 5)));

// ---- Text and numbers for the screens

/** Arabic search: no diacritics, أ/إ/آ = ا, ة = ه, ى = ي, spaces collapsed. */
export function normalizeArabic(s) {
  return String(s ?? '').replace(/[ً-ْٰـ]/g, '').replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي')
    .replace(/\s+/g, ' ').trim().toLowerCase();
}

/** Piastres → "1,234.50" (Western digits, as on the laptop and its printouts). */
export function money(p) {
  const neg = p < 0, a = Math.abs(p);
  const pounds = Math.floor(a / 100).toLocaleString('en-US');
  const pi = a % 100;
  return (neg ? '-' : '') + pounds + (pi ? '.' + String(pi).padStart(2, '0') : '');
}

/** Thousandths → "12.5 ك" or "3 طاولة". */
export function qty(q, byPiece) {
  const n = q / 1000;
  const s = (Math.round(n * 1000) / 1000).toLocaleString('en-US', { maximumFractionDigits: 3 });
  return byPiece ? `${s} طاولة` : `${s} ك`;
}

/** Today in Cairo, YYYY-MM-DD. */
export function cairoToday(now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

export function dayText(iso) {
  const [y, m, d] = iso.split('-');
  return `${d}/${m}/${y}`;
}

/** "النهارده 9:40 م" / "امبارح 9:40 م" / "01/12/2026 9:40 م" for when a summary was made. */
export function whenText(atIso, now = new Date()) {
  const at = new Date(atIso);
  const time = new Intl.DateTimeFormat('ar-EG-u-nu-latn', { timeZone: 'Africa/Cairo', hour: 'numeric', minute: '2-digit' }).format(at);
  const d = cairoToday(at), today = cairoToday(now);
  const y = new Date(now.getTime() - 86400000);
  return (d === today ? 'النهارده' : d === cairoToday(y) ? 'امبارح' : dayText(d)) + ' ' + time;
}
