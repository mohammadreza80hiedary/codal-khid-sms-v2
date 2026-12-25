import * as jalaali from 'jalaali-js';

// Keep JWT token strictly in JS memory (never localStorage or sessionStorage)
let authToken: string | null = null;
let onUnauthorizedCb: (() => void) | null = null;

export function setAuthToken(token: string | null): void {
  authToken = token;
}

export function getAuthToken(): string | null {
  return authToken;
}

export function setOnUnauthorized(cb: () => void): void {
  onUnauthorizedCb = cb;
}

export class ApiError extends Error {
  status: number;
  code?: string | null;
  constructor(message: string, status: number, code?: string | null) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export async function apiRequest<T>(
  path: string,
  options: {
    method?: string;
    body?: unknown;
    formData?: FormData;
  } = {}
): Promise<T> {
  const headers: Record<string, string> = {};
  if (authToken) {
    headers.Authorization = `Bearer ${authToken}`;
  }
  let bodyPayload: BodyInit | undefined;
  if (options.formData) {
    bodyPayload = options.formData;
  } else if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    bodyPayload = JSON.stringify(options.body);
  }

  const res = await fetch(`/api${path}`, {
    method: options.method || 'GET',
    headers,
    body: bodyPayload,
  });

  if (res.status === 401 && path !== '/auth/login' && path !== '/auth/setup') {
    authToken = null;
    if (onUnauthorizedCb) onUnauthorizedCb();
  }

  const text = await res.text();
  let parsed: Record<string, unknown> = {};
  try {
    parsed = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    parsed = { detail: text };
  }

  if (!res.ok) {
    throw new ApiError(
      String(parsed.detail || `خطا در ارتباط با سرور (کد ${res.status})`),
      res.status,
      parsed.code ? String(parsed.code) : null
    );
  }

  return parsed as T;
}

export async function downloadAuthenticatedFile(path: string, fallbackFilename: string): Promise<void> {
  const headers: Record<string, string> = {};
  if (authToken) {
    headers.Authorization = `Bearer ${authToken}`;
  }
  const res = await fetch(`/api${path}`, { headers });
  if (!res.ok) {
    let msg = `خطا در دانلود فایل (کد ${res.status})`;
    try {
      const data = (await res.json()) as { detail?: string };
      if (data.detail) msg = data.detail;
    } catch {
      // ignore
    }
    throw new Error(msg);
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fallbackFilename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

const pad2 = (n: number) => String(n).padStart(2, '0');

export function getTodayJalaliClient(): string {
  const now = new Date();
  const j = jalaali.toJalaali(now.getFullYear(), now.getMonth() + 1, now.getDate());
  return `${j.jy}/${pad2(j.jm)}/${pad2(j.jd)}`;
}

export function addDaysJalaliClient(jalaliDate: string, deltaDays: number): string {
  const parts = jalaliDate.split('/').map(Number);
  if (parts.length !== 3 || parts.some(Number.isNaN)) return getTodayJalaliClient();
  const g = jalaali.toGregorian(parts[0], parts[1], parts[2]);
  const d = new Date(Date.UTC(g.gy, g.gm - 1, g.gd));
  d.setUTCDate(d.getUTCDate() + deltaDays);
  const j = jalaali.toJalaali(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
  return `${j.jy}/${pad2(j.jm)}/${pad2(j.jd)}`;
}

export function formatBytesFa(bytes: number): string {
  if (!bytes || bytes <= 0) return '۰ بایت';
  if (bytes < 1024) return `${bytes.toLocaleString('fa-IR')} بایت`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} کیلوبایت`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} مگابایت`;
}

export function isSafeExternalHref(url: string | null | undefined): boolean {
  if (!url) return false;
  try {
    const u = new URL(url);
    return u.protocol === 'https:' || u.protocol === 'http:';
  } catch {
    return false;
  }
}

export const PERSIAN_MONTHS = [
  'فروردین',
  'اردیبهشت',
  'خرداد',
  'تیر',
  'مرداد',
  'شهریور',
  'مهر',
  'آبان',
  'آذر',
  'دی',
  'بهمن',
  'اسفند',
];
