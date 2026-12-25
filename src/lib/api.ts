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

function isHtmlPayload(text: string, contentType?: string | null): boolean {
  if (contentType && /text\/html|application\/xhtml\+xml/i.test(contentType)) {
    return true;
  }
  const trimmed = text.trim();
  return /^<!doctype\s+html\b|^<html\b|<\/html>|<head\b|<body\b|<title\b/i.test(trimmed);
}

export function sanitizeApiErrorMessage(
  rawText: string,
  status: number,
  contentType?: string | null
): string {
  const trimmed = (rawText || '').trim();
  const isHtml = isHtmlPayload(trimmed, contentType);

  if (isHtml || !trimmed) {
    if (status === 502) {
      return 'خطای درگاه سرور (۵۰۲ — Bad Gateway): سرور برنامه موقتاً در دسترس نیست یا در حال راه‌اندازی مجدد است. لطفاً چند لحظه دیگر مجدداً تلاش کنید.';
    }
    if (status === 503) {
      return 'سرویس موقتاً در دسترس نیست (۵۰۳ — Service Unavailable). لطفاً دقایقی دیگر تلاش کنید.';
    }
    if (status === 504) {
      return 'زمان پاسخ‌گویی سرور به پایان رسید (۵۰۴ — Gateway Timeout). ممکن است درخواست زمان‌بر شده باشد؛ لطفاً وضعیت را مجدداً بررسی کنید.';
    }
    if (status === 500) {
      return 'خطای داخلی سرور رخ داد (کد ۵۰۰). لطفاً گزارش‌های سرور را بررسی کرده یا مجدداً تلاش کنید.';
    }
    if (status === 413) {
      return 'حجم فایل یا داده ارسالی بیش از حد مجاز سرور است (کد ۴۱۳).';
    }
    if (status === 429) {
      return 'تعداد درخواست‌ها بیش از حد مجاز است (کد ۴۲۹). لطفاً لحظاتی صبر کرده و دوباره تلاش کنید.';
    }
    if (status === 404) {
      return 'مسیر درخواستی روی سرور یافت نشد (کد ۴۰۴).';
    }
    if (status === 401) {
      return 'نشست کاربری معتبر نیست یا منقضی شده است. لطفاً مجدداً وارد شوید.';
    }
    if (status === 403) {
      return 'دسترسی به این بخش مجاز نیست (کد ۴۰۳).';
    }
    return `پاسخ نامعتبر از سرور یا درگاه شبکه دریافت شد (کد ${status || 'نامشخص'}). لطفاً از فعال بودن سرویس اطمینان حاصل کنید.`;
  }

  // Strip any accidental HTML tags and clamp length so UI error boxes stay clean
  const plain = trimmed
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!plain) {
    return `خطا در ارتباط با سرور (کد ${status})`;
  }
  return plain.length > 420 ? `${plain.slice(0, 420)}…` : plain;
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

  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      method: options.method || 'GET',
      headers,
      body: bodyPayload,
    });
  } catch {
    throw new ApiError(
      'عدم امکان برقراری ارتباط با سرور. اتصال اینترنت یا وضعیت فعال بودن سرویس را بررسی کنید.',
      0
    );
  }

  if (res.status === 401 && path !== '/auth/login' && path !== '/auth/setup') {
    authToken = null;
    if (onUnauthorizedCb) onUnauthorizedCb();
  }

  const contentType = res.headers.get('content-type');
  const text = await res.text();
  let parsed: Record<string, unknown> | null = null;
  if (text && !isHtmlPayload(text, contentType)) {
    try {
      parsed = JSON.parse(text) as Record<string, unknown>;
    } catch {
      parsed = null;
    }
  }

  if (!res.ok) {
    const rawDetail =
      parsed && typeof parsed.detail === 'string' && parsed.detail.trim()
        ? parsed.detail
        : text;
    throw new ApiError(
      sanitizeApiErrorMessage(rawDetail, res.status, contentType),
      res.status,
      parsed?.code ? String(parsed.code) : null
    );
  }

  if (text && parsed === null) {
    throw new ApiError(
      'پاسخ غیرمنتظره (HTML به‌جای JSON) از سرور دریافت شد. لطفاً از اجرای صحیح بک‌اند اطمینان حاصل کنید.',
      res.status
    );
  }

  return (parsed ?? {}) as T;
}

export async function downloadAuthenticatedFile(path: string, fallbackFilename: string): Promise<void> {
  const headers: Record<string, string> = {};
  if (authToken) {
    headers.Authorization = `Bearer ${authToken}`;
  }

  let res: Response;
  try {
    res = await fetch(`/api${path}`, { headers });
  } catch {
    throw new Error('عدم امکان برقراری ارتباط با سرور برای دانلود فایل.');
  }

  if (!res.ok) {
    const contentType = res.headers.get('content-type');
    const text = await res.text();
    let rawDetail = text;
    if (text && !isHtmlPayload(text, contentType)) {
      try {
        const data = JSON.parse(text) as { detail?: string };
        if (data.detail) rawDetail = data.detail;
      } catch {
        // fallback to sanitized message
      }
    }
    throw new Error(sanitizeApiErrorMessage(rawDetail, res.status, contentType));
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
