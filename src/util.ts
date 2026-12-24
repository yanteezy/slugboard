// Дрібні чисті функції: адреси, IP, User-Agent, крипто.

export const now = () => Math.floor(Date.now() / 1000);

export const RESERVED = new Set(['admin', 'c', 's.js', 'privacy', 'assets', 'robots.txt', 'favicon.ico']);

// Без схожих символів: 0/O/o, 1/l/I.
const ALPHABET = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function randomSlug(len = 8): string {
  const max = 256 - (256 % ALPHABET.length); // відкидаємо байти, що дали б перекіс
  let out = '';
  while (out.length < len) {
    for (const b of crypto.getRandomValues(new Uint8Array(len * 2))) {
      if (b < max && out.length < len) out += ALPHABET[b % ALPHABET.length];
    }
  }
  return out;
}

export function isValidSlug(s: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(s) && !RESERVED.has(s.toLowerCase());
}

export function slugify(name: string): string {
  const s = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '');
  return s && isValidSlug(s) ? s : 'site';
}

/** Повертає нормалізовану адресу або текст помилки російською. */
export function normalizeTarget(input: unknown, selfHost: string): { url: string } | { error: string } {
  if (typeof input !== 'string' || !input.trim()) return { error: 'Вставьте адрес, куда должна вести ссылка.' };
  let raw = input.trim();
  if (raw.length > 2048) return { error: 'Адрес слишком длинный.' };
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) && !/^(javascript|data|vbscript|file|blob|about|mailto|tel):/i.test(raw)) {
    raw = 'https://' + raw;
  }
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return { error: 'Не похоже на адрес сайта. Пример: example.com' };
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return { error: 'Можно вести только на обычные сайты (http или https).' };
  if (!u.hostname || u.username || u.password) return { error: 'Не похоже на адрес сайта. Пример: example.com' };
  if (u.hostname.toLowerCase() === selfHost.toLowerCase()) return { error: 'Ссылка не может вести на саму панель.' };
  return { url: u.toString() };
}

export function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
}

const BOT_RE =
  /bot|crawl|spider|slurp|preview|fetch|facebookexternalhit|embedly|whatsapp|telegram|discord|skype|vkshare|viber|slack|twitter|linkedin|pinterest|curl|wget|python|httpclient|headless|lighthouse|go-http|axios|node|okhttp|java\/|libwww|scrapy|monitor|uptime/i;

export const isBot = (ua: string | null | undefined) => !ua || BOT_RE.test(ua);

export function parseUa(ua: string): { device: string; os: string; browser: string } {
  const device = /ipad|tablet|kindle|silk|(android(?!.*mobile))/i.test(ua) ? 'tablet' : /mobi|iphone|ipod|android/i.test(ua) ? 'mobile' : 'desktop';
  const os = /iphone|ipad|ipod/i.test(ua)
    ? 'iOS'
    : /android/i.test(ua)
      ? 'Android'
      : /windows/i.test(ua)
        ? 'Windows'
        : /cros/i.test(ua)
          ? 'ChromeOS'
          : /mac os|macintosh/i.test(ua)
            ? 'macOS'
            : /linux/i.test(ua)
              ? 'Linux'
              : 'Другая';
  const browser = /edg\//i.test(ua)
    ? 'Edge'
    : /opr\/|opera/i.test(ua)
      ? 'Opera'
      : /yabrowser/i.test(ua)
        ? 'Яндекс Браузер'
        : /samsungbrowser/i.test(ua)
          ? 'Samsung Internet'
          : /firefox|fxios/i.test(ua)
            ? 'Firefox'
            : /chrome|crios/i.test(ua)
              ? 'Chrome'
              : /safari/i.test(ua)
                ? 'Safari'
                : 'Другой';
  return { device, os, browser };
}

/** Лише шлях, без параметрів і hash. */
export function cleanPath(p: unknown): string | null {
  if (typeof p !== 'string' || !p) return null;
  try {
    return new URL(p, 'http://x').pathname.slice(0, 512);
  } catch {
    return null;
  }
}

/** Лише домен із Referer. */
export function refHost(r: unknown): string | null {
  if (typeof r !== 'string' || !r) return null;
  try {
    const u = new URL(r);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.hostname.slice(0, 255) : null;
  } catch {
    return null;
  }
}

// ---------- крипто ----------

const enc = new TextEncoder();
const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');

export async function hmacHex(secret: string, msg: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', key, enc.encode(msg)));
}

/** Порівняння за сталий час: порівнюємо SHA-256 обох рядків. */
export async function safeEqual(a: string, b: string): Promise<boolean> {
  const [x, y] = await Promise.all([crypto.subtle.digest('SHA-256', enc.encode(a)), crypto.subtle.digest('SHA-256', enc.encode(b))]);
  return crypto.subtle.timingSafeEqual(x, y);
}

export const randomHex = (bytes = 16) => hex(crypto.getRandomValues(new Uint8Array(bytes)).buffer);

export async function hashLinkPassword(secret: string, salt: string, password: string) {
  return hmacHex(secret, `${salt}|${password}`);
}

async function aesKey(secret: string) {
  const raw = await crypto.subtle.digest('SHA-256', enc.encode(secret));
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

const b64 = (u: Uint8Array) => btoa(String.fromCharCode(...u));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

export async function encrypt(secret: string, plain: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await aesKey(secret), enc.encode(plain)));
  return 'v1:' + b64(iv) + ':' + b64(ct);
}

export async function decrypt(secret: string, data: string): Promise<string> {
  const [, iv, ct] = data.split(':');
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(iv) }, await aesKey(secret), unb64(ct));
  return new TextDecoder().decode(pt);
}

/** CSV: значення з = + - @ на початку екрануємо, щоб таблиця не виконала формулу. */
export function csvCell(v: unknown): string {
  let s = v == null ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[",\n\r;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
