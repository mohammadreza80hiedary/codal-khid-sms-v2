import * as jalaali from 'jalaali-js';

const PERSIAN_DIGITS = '۰۱۲۳۴۵۶۷۸۹';
const ARABIC_DIGITS = '٠١٢٣٤٥٦٧٨٩';

export function toAsciiDigits(input: string): string {
  if (!input) return '';
  let out = '';
  for (const ch of input) {
    const pIdx = PERSIAN_DIGITS.indexOf(ch);
    if (pIdx !== -1) {
      out += String(pIdx);
      continue;
    }
    const aIdx = ARABIC_DIGITS.indexOf(ch);
    if (aIdx !== -1) {
      out += String(aIdx);
      continue;
    }
    out += ch;
  }
  return out;
}

export function toPersianDigits(input: string | number): string {
  return String(input).replace(/\d/g, (d) => PERSIAN_DIGITS[Number(d)] ?? d);
}

/**
 * Normalize Arabic characters to standard Persian forms and tidy zero-width anomalies.
 */
export function normalizePersianText(input: string | null | undefined): string {
  if (!input) return '';
  return input
    .replace(/\u064a/g, 'ی') // Arabic Yeh -> Persian Yeh
    .replace(/\u0643/g, 'ک') // Arabic Kaf -> Persian Kaf
    .replace(/\u0629/g, 'ه') // Teh Marbuta -> Heh
    .replace(/\u06c0/g, 'ه') // Heh with Yeh above -> Heh
    .replace(/\u200c{2,}/g, '\u200c') // Collapse repeated ZWNJ
    .replace(/\s+\u200c|\u200c\s+/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .trim();
}

/**
 * Normalize Iranian mobile number to 09xxxxxxxxx format.
 * Returns null if invalid.
 */
export function normalizeIranPhone(raw: string | number | null | undefined): string | null {
  if (raw === null || raw === undefined) return null;
  let cleaned = toAsciiDigits(String(raw)).replace(/[\s\-().+]/g, '');
  if (cleaned.startsWith('0098')) {
    cleaned = '0' + cleaned.slice(4);
  } else if (cleaned.startsWith('98') && cleaned.length === 12) {
    cleaned = '0' + cleaned.slice(2);
  } else if (cleaned.startsWith('9') && cleaned.length === 10) {
    cleaned = '0' + cleaned;
  }
  if (/^09\d{9}$/.test(cleaned)) {
    return cleaned;
  }
  return null;
}

/**
 * Get current date/time parts in Asia/Tehran timezone.
 */
export function getTehranNowParts(): {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
} {
  const now = new Date();
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Tehran',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
  const parts = fmt.formatToParts(now);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value || 0);
  return {
    year: get('year'),
    month: get('month'),
    day: get('day'),
    hour: get('hour') === 24 ? 0 : get('hour'),
    minute: get('minute'),
    second: get('second'),
  };
}

export function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

export function getTodayJalali(): string {
  const t = getTehranNowParts();
  const j = jalaali.toJalaali(t.year, t.month, t.day);
  return `${j.jy}/${pad2(j.jm)}/${pad2(j.jd)}`;
}

export function getNowJalaliDateTime(): string {
  const t = getTehranNowParts();
  const j = jalaali.toJalaali(t.year, t.month, t.day);
  return `${j.jy}/${pad2(j.jm)}/${pad2(j.jd)} ${pad2(t.hour)}:${pad2(t.minute)}:${pad2(t.second)}`;
}

export function isoToJalaliDateTime(iso: string | null | undefined): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return String(iso);
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Tehran',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
  const parts = fmt.formatToParts(date);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value || 0);
  const j = jalaali.toJalaali(get('year'), get('month'), get('day'));
  const h = get('hour') === 24 ? 0 : get('hour');
  return `${j.jy}/${pad2(j.jm)}/${pad2(j.jd)} ${pad2(h)}:${pad2(get('minute'))}`;
}

export function isValidJalaliDate(jalaliStr: string): boolean {
  const ascii = toAsciiDigits(jalaliStr).trim();
  const m = ascii.match(/^(\d{4})\/(\d{1,2})\/(\d{1,2})$/);
  if (!m) return false;
  const jy = Number(m[1]);
  const jm = Number(m[2]);
  const jd = Number(m[3]);
  return jalaali.isValidJalaaliDate(jy, jm, jd);
}

export function normalizeJalaliDate(jalaliStr: string): string | null {
  const ascii = toAsciiDigits(jalaliStr).trim().replace(/-/g, '/');
  const m = ascii.match(/^(\d{4})\/(\d{1,2})\/(\d{1,2})/);
  if (!m) return null;
  const jy = Number(m[1]);
  const jm = Number(m[2]);
  const jd = Number(m[3]);
  if (!jalaali.isValidJalaaliDate(jy, jm, jd)) return null;
  return `${jy}/${pad2(jm)}/${pad2(jd)}`;
}

export function addDaysToJalali(jalaliStr: string, deltaDays: number): string {
  const norm = normalizeJalaliDate(jalaliStr) || getTodayJalali();
  const [jy, jm, jd] = norm.split('/').map(Number);
  const g = jalaali.toGregorian(jy, jm, jd);
  const d = new Date(Date.UTC(g.gy, g.gm - 1, g.gd));
  d.setUTCDate(d.getUTCDate() + deltaDays);
  const j = jalaali.toJalaali(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
  return `${j.jy}/${pad2(j.jm)}/${pad2(j.jd)}`;
}

/**
 * Convert a Codal Jalali date/time string like "1404/09/15 14:22:10" (Asia/Tehran +03:30)
 * into an ISO UTC timestamp string for reliable chronological sorting.
 */
export function jalaliDateTimeToIso(jalaliDateTime: string | null | undefined): string | null {
  if (!jalaliDateTime) return null;
  const ascii = toAsciiDigits(jalaliDateTime).trim();
  const m = ascii.match(/^(\d{4})\/(\d{1,2})\/(\d{1,2})(?:\s+(\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?/);
  if (!m) return null;
  const jy = Number(m[1]);
  const jm = Number(m[2]);
  const jd = Number(m[3]);
  if (!jalaali.isValidJalaaliDate(jy, jm, jd)) return null;
  const g = jalaali.toGregorian(jy, jm, jd);
  const hh = Number(m[4] || 0);
  const mm = Number(m[5] || 0);
  const ss = Number(m[6] || 0);
  // Iran Standard Time is UTC+03:30 (DST abolished permanently in Iran since 1402)
  const utcMs = Date.UTC(g.gy, g.gm - 1, g.gd, hh, mm, ss) - 210 * 60 * 1000;
  return new Date(utcMs).toISOString();
}

export interface SmsValidationResult {
  char_count: number;
  segment_count: number;
  warnings: string[];
  has_markdown: boolean;
  has_html: boolean;
  has_url: boolean;
  has_emoji: boolean;
}

/**
 * Feature-phone (گوشی دکمه‌ای) SMS text sanity checker & segment calculator.
 * Never auto-truncates text; only reports informational counts and non-blocking warnings.
 */
export function validateSmsText(text: string): SmsValidationResult {
  const value = text || '';
  const char_count = value.length;
  const segment_count = char_count === 0 ? 0 : char_count <= 70 ? 1 : Math.ceil(char_count / 67);

  const warnings: string[] = [];
  const has_markdown = /(\*\*|__|##|```|\[.+\]\(.+\)|^\s*[-*]\s)/m.test(value);
  const has_html = /<\/?[a-z][\s\S]*?>/i.test(value);
  const has_url = /https?:\/\/\S{25,}/i.test(value);
  const has_emoji = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u.test(value);

  if (has_markdown) {
    warnings.push('علائم Markdown (مانند ** یا # یا لیست خط‌تیره) در متن پیامک وجود دارد و ممکن است در گوشی‌های دکمه‌ای نامناسب نمایش داده شود.');
  }
  if (has_html) {
    warnings.push('تگ‌های HTML در متن پیامک شناسایی شد؛ بهتر است برای گوشی دکمه‌ای حذف شوند.');
  }
  if (has_url) {
    warnings.push('لینک طولانی در متن پیامک وجود دارد؛ برای سهامداران با گوشی دکمه‌ای بهتر است در صورت غیرضروری بودن حذف یا کوتاه شود.');
  }
  if (has_emoji) {
    warnings.push('ایموجی در متن پیامک وجود دارد که ممکن است روی گوشی‌های دکمه‌ای به صورت مربع نمایش داده شود.');
  }

  return {
    char_count,
    segment_count,
    warnings,
    has_markdown,
    has_html,
    has_url,
    has_emoji,
  };
}

/**
 * Strip Markdown/HTML/emojis cleanly from SMS text without dropping any Persian word, number, date, or address.
 */
export function cleanSmsForFeaturePhone(text: string): string {
  if (!text) return '';
  return text
    .replace(/```[\s\S]*?```/g, (m) => m.replace(/```/g, ''))
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1')
    .replace(/\*\*(.*?)\*\*/g, '$1')
    .replace(/__(.*?)__/g, '$1')
    .replace(/^\s{0,3}#{1,6}\s*/gm, '')
    .replace(/^\s*[-*•]\s+/gm, '- ')
    .replace(/<\/?[a-z][^>]*>/gi, '')
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
