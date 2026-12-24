// Запити до API адмінки. Помилки вже зрозумілі людині: сервер повертає текст російською.

export class ApiError extends Error {}

export async function api<T = any>(path: string, method = 'GET', body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch('/admin/api' + path, {
      method,
      headers: body === undefined ? {} : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      credentials: 'same-origin',
    });
  } catch {
    throw new ApiError('Нет связи с сервером. Проверьте интернет и попробуйте снова.');
  }
  if (res.status === 401) {
    location.href = '/admin/login';
    throw new ApiError('Нужно войти заново.');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(data.error || 'Что-то пошло не так. Обновите страницу и попробуйте снова.');
  return data as T;
}

export const tzOffset = () => -new Date().getTimezoneOffset();

const dtf = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const df = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'short' });
export const fmtTime = (ts?: number | null) => (ts ? dtf.format(new Date(ts * 1000)) : '—');
export const fmtDay = (ts: number) => df.format(new Date(ts * 1000));

export function fmtLeft(expires?: number | null) {
  if (!expires) return 'Бессрочно';
  const s = expires - Date.now() / 1000;
  if (s <= 0) return 'Истёк';
  if (s < 3600) return `${Math.ceil(s / 60)} мин`;
  if (s < 86400 * 2) return `${Math.round(s / 3600)} ч`;
  return `${Math.round(s / 86400)} дн`;
}

export const DEVICE: Record<string, string> = { mobile: 'Телефон', desktop: 'Компьютер', tablet: 'Планшет' };

let regionNames: Intl.DisplayNames | null = null;
export function country(code?: string | null) {
  if (!code || code === 'XX' || code === 'T1') return 'Неизвестно';
  try {
    regionNames ??= new Intl.DisplayNames(['ru'], { type: 'region' });
    return regionNames.of(code) ?? code;
  } catch {
    return code;
  }
}

export type Link = {
  parent_id: number | null;
  site_name: string | null;
  id: number;
  slug: string;
  short_url: string;
  target_url: string;
  host: string;
  title: string | null;
  max_opens: number | null;
  opens: number;
  expires_at: number | null;
  confirm: number;
  has_password: number;
  site_id: number | null;
  archived_at: number | null;
  created_at: number;
  visits: number;
  last_visit?: number | null;
};

export type Site = {
  id: number;
  host: string;
  name: string | null;
  label: string | null;
  source: 'wasmer' | 'script' | 'manual';
  status: 'pending' | 'approved' | 'hidden';
  is_new: number;
  missing: number;
  last_seen_at: number | null;
  hosts: string[];
  visits: number;
  uniq: number;
  day: number;
  last_visit: number | null;
  link_url: string | null;
};

/** Власна назва, інакше назва з Wasmer, інакше адреса. */
export const siteName = (s: { label?: string | null; name: string | null; host: string }) => s.label || s.name || s.host;

export type WasmerState = {
  connected: boolean;
  connected_at: number | null;
  synced_at: number | null;
  error: 'invalid' | 'unavailable' | null;
  tokens_url: string;
};
