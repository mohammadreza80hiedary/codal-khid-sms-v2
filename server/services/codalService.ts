import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import zlib from 'node:zlib';
import { promises as dns } from 'node:dns';
import { HttpsProxyAgent } from 'https-proxy-agent';
import { SocksProxyAgent } from 'socks-proxy-agent';
import * as cheerio from 'cheerio';
import { extractText } from 'unpdf';
import { CODAL_FILES_DIR, DATA_DIR, db, getRawDbSetting, writeAuditLog } from './db.ts';
import { assertSafeExternalUrl } from './auth.ts';
import {
  addDaysToJalali,
  getTodayJalali,
  jalaliDateTimeToIso,
  normalizeJalaliDate,
  normalizePersianText,
  toAsciiDigits,
} from './persian.ts';

const CODAL_SEARCH_URL = 'https://search.codal.ir/api/search/v2/q';
const CODAL_ALLOWED_HOSTS = ['codal.ir', 'search.codal.ir', 'letter.codal.ir', 'excel.codal.ir'];
const MAX_PAGES_PER_SYMBOL = 10;
const MAX_REDIRECTS = 4;
const MAX_RESPONSE_BYTES = 25 * 1024 * 1024; // 25 MB safety limit

const SAFE_DIAGNOSTIC_HEADERS = [
  'content-type',
  'server',
  'cf-ray',
  'x-powered-by',
  'retry-after',
  'location',
  'cache-control',
  'content-length',
  'date',
  'x-cache',
];

const BROWSER_HEADERS: Record<string, string> = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  Accept: 'application/json, text/plain, */*',
  'Accept-Language': 'fa-IR,fa;q=0.9,en-US;q=0.8,en;q=0.7',
  'Accept-Encoding': 'gzip, deflate, br',
  'Cache-Control': 'no-cache',
  Pragma: 'no-cache',
  Referer: 'https://codal.ir/',
  Origin: 'https://codal.ir',
  'Sec-Fetch-Dest': 'empty',
  'Sec-Fetch-Mode': 'cors',
  'Sec-Fetch-Site': 'same-site',
};

export type CodalErrorCategory =
  | 'geo_blocked_or_timeout'
  | 'waf_or_forbidden'
  | 'rate_limited'
  | 'dns_error'
  | 'tls_error'
  | 'proxy_error'
  | 'server_error'
  | 'malformed_response'
  | 'network_error';

export type CodalDiagnosticCode =
  | 'ok'
  | 'geo_or_waf_block'
  | 'timeout'
  | 'network_error'
  | 'parse_error'
  | 'upstream_error';

export type CodalExecutionEnv = 'liara_cloud' | 'cloud_sandbox' | 'local_server';

export function toCanonicalDiagnosticCode(category: CodalErrorCategory | 'ok'): CodalDiagnosticCode {
  switch (category) {
    case 'ok':
      return 'ok';
    case 'waf_or_forbidden':
      return 'geo_or_waf_block';
    case 'geo_blocked_or_timeout':
      return 'timeout';
    case 'malformed_response':
      return 'parse_error';
    case 'server_error':
    case 'rate_limited':
      return 'upstream_error';
    default:
      return 'network_error';
  }
}

export interface CodalDiagnosticResult {
  ok: boolean;
  diagnostic_code: CodalDiagnosticCode;
  category: CodalErrorCategory | 'ok';
  category_label_fa: string;
  http_status: number | null;
  latency_ms: number;
  dns_resolved_ips: string[];
  dns_ms: number | null;
  tcp_reachable: boolean | null;
  proxy_used: string | null;
  proxy_source: 'override' | 'settings' | 'env' | 'none';
  execution_environment: CodalExecutionEnv;
  sanitized_headers: Record<string, string>;
  response_snippet: string | null;
  letters_sample_count: number | null;
  summary_fa: string;
  root_cause_hint_fa: string;
}

const CATEGORY_LABELS_FA: Record<CodalErrorCategory | 'ok', string> = {
  ok: 'اتصال برقرار و سالم',
  geo_blocked_or_timeout: 'مسدودیت آی‌پی غیرایرانی یا قطع ارتباط (Timeout / Geo-Block)',
  waf_or_forbidden: 'مسدودسازی فایروال یا چالش امنیتی (WAF / HTTP 403)',
  rate_limited: 'محدودیت نرخ درخواست (Rate Limit / HTTP 429)',
  dns_error: 'خطای نام دامنه (DNS)',
  tls_error: 'خطای گواهی امنیتی (TLS / SSL)',
  proxy_error: 'خطا در اتصال از طریق پروکسی',
  server_error: 'خطای سمت سرور کدال (HTTP 5xx)',
  malformed_response: 'پاسخ نامعتبر یا ساختار غیرمنتظره از کدال',
  network_error: 'خطای شبکه در ارتباط با کدال',
};

export class CodalFetchError extends Error {
  category: CodalErrorCategory;
  categoryLabelFa: string;
  httpStatus: number | null;
  sanitizedHeaders: Record<string, string>;
  responseSnippet: string | null;
  rootCauseHintFa: string;
  isSystemicNetworkBlock: boolean;

  constructor(params: {
    message: string;
    category: CodalErrorCategory;
    httpStatus?: number | null;
    sanitizedHeaders?: Record<string, string>;
    responseSnippet?: string | null;
    rootCauseHintFa: string;
    isSystemicNetworkBlock?: boolean;
  }) {
    super(params.message);
    this.name = 'CodalFetchError';
    this.category = params.category;
    this.categoryLabelFa = CATEGORY_LABELS_FA[params.category];
    this.httpStatus = params.httpStatus ?? null;
    this.sanitizedHeaders = params.sanitizedHeaders ?? {};
    this.responseSnippet = params.responseSnippet ?? null;
    this.rootCauseHintFa = params.rootCauseHintFa;
    this.isSystemicNetworkBlock = Boolean(params.isSystemicNetworkBlock);
  }
}

export function detectExecutionEnvironment(): CodalExecutionEnv {
  const appUrl = (process.env.APP_URL || '').toLowerCase();
  const liaraUrl = (process.env.LIARA_URL || '').toLowerCase();
  if (process.env.LIARA_APP_NAME || liaraUrl || appUrl.includes('.liara.run')) {
    return 'liara_cloud';
  }
  if (
    process.env.K_SERVICE ||
    process.env.CLOUD_RUN_JOB ||
    appUrl.includes('.run.app') ||
    appUrl.includes('aistudio')
  ) {
    return 'cloud_sandbox';
  }
  return 'local_server';
}

export function validateCodalProxyUrl(raw: string): string {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(
      'فرمت نشانی پروکسی کدال نامعتبر است. نمونه صحیح: http://host:8080 یا socks5://host:1080'
    );
  }
  const allowedProtocols = new Set([
    'http:',
    'https:',
    'socks:',
    'socks4:',
    'socks4a:',
    'socks5:',
    'socks5h:',
  ]);
  if (!allowedProtocols.has(parsed.protocol)) {
    throw new Error('پروتکل پروکسی باید یکی از http، https، socks4 یا socks5 باشد.');
  }
  const host = parsed.hostname.toLowerCase();
  if (
    !host ||
    host === '0.0.0.0' ||
    host === 'metadata.google.internal' ||
    host === 'metadata.goog' ||
    /^169\.254\./.test(host) ||
    host.startsWith('fe80:')
  ) {
    throw new Error('نشانی میزبان پروکسی واردشده مجاز نیست.');
  }
  if (parsed.port) {
    const p = Number(parsed.port);
    if (!Number.isInteger(p) || p < 1 || p > 65535) {
      throw new Error('شماره پورت پروکسی نامعتبر است.');
    }
  }
  return trimmed;
}

export function maskProxyUrl(raw: string | null | undefined): string | null {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    const hasAuth = Boolean(parsed.username || parsed.password);
    return `${parsed.protocol}//${hasAuth ? '***@' : ''}${parsed.hostname}${
      parsed.port ? `:${parsed.port}` : ''
    }`;
  } catch {
    return '(فرمت نامعتبر)';
  }
}

export function resolveCodalNetworkConfig(
  overrideProxy?: string,
  overrideTimeoutMs?: number
): {
  proxyUrl: string;
  proxySource: 'override' | 'settings' | 'env' | 'none';
  timeoutMs: number;
  executionEnvironment: CodalExecutionEnv;
} {
  let proxyUrl = '';
  let proxySource: 'override' | 'settings' | 'env' | 'none' = 'none';

  const cleanOverride = String(overrideProxy || '').trim();
  const dbProxy = getRawDbSetting('codal_proxy_url').trim();
  const envProxy = (process.env.CODAL_PROXY_URL || '').trim();

  if (cleanOverride && !cleanOverride.includes('•')) {
    proxyUrl = validateCodalProxyUrl(cleanOverride);
    proxySource = 'override';
  } else if (dbProxy) {
    proxyUrl = validateCodalProxyUrl(dbProxy);
    proxySource = 'settings';
  } else if (envProxy) {
    proxyUrl = validateCodalProxyUrl(envProxy);
    proxySource = 'env';
  }

  const rawTimeout =
    overrideTimeoutMs ??
    Number(getRawDbSetting('codal_timeout_ms') || process.env.CODAL_TIMEOUT_MS || 20000);
  const timeoutMs = Number.isFinite(rawTimeout)
    ? Math.min(60000, Math.max(5000, Math.round(rawTimeout)))
    : 20000;

  return {
    proxyUrl,
    proxySource,
    timeoutMs,
    executionEnvironment: detectExecutionEnvironment(),
  };
}

export function getCodalNetworkInfo(): {
  execution_environment: CodalExecutionEnv;
  env_proxy_configured: boolean;
  env_proxy_masked: string | null;
  effective_proxy_source: 'override' | 'settings' | 'env' | 'none';
  effective_proxy_masked: string | null;
  timeout_ms: number;
} {
  const envProxy = (process.env.CODAL_PROXY_URL || '').trim();
  let effectiveSource: 'override' | 'settings' | 'env' | 'none' = 'none';
  let effectiveMasked: string | null = null;
  let timeoutMs = 20000;
  try {
    const cfg = resolveCodalNetworkConfig();
    effectiveSource = cfg.proxySource;
    effectiveMasked = maskProxyUrl(cfg.proxyUrl);
    timeoutMs = cfg.timeoutMs;
  } catch {
    effectiveMasked = maskProxyUrl(getRawDbSetting('codal_proxy_url') || envProxy);
  }
  return {
    execution_environment: detectExecutionEnvironment(),
    env_proxy_configured: Boolean(envProxy),
    env_proxy_masked: maskProxyUrl(envProxy),
    effective_proxy_source: effectiveSource,
    effective_proxy_masked: effectiveMasked,
    timeout_ms: timeoutMs,
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function sanitizeHeaders(headers: http.IncomingHttpHeaders): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of SAFE_DIAGNOSTIC_HEADERS) {
    const val = headers[key];
    if (typeof val === 'string' && val.trim()) {
      out[key] = val.trim().slice(0, 180);
    } else if (Array.isArray(val) && val.length > 0) {
      out[key] = val.join(', ').trim().slice(0, 180);
    }
  }
  return out;
}

function sanitizeSnippet(raw: string | Buffer | null | undefined): string | null {
  if (!raw) return null;
  const text = Buffer.isBuffer(raw) ? raw.toString('utf8') : String(raw);
  const cleaned = text
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/[\u0000-\u001F\u007F]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return null;
  return cleaned.length > 280 ? `${cleaned.slice(0, 280)}…` : cleaned;
}

function looksLikeWafChallenge(status: number, headers: Record<string, string>, bodyText: string): boolean {
  if (status === 403 || status === 401 || status === 406) return true;
  const lower = bodyText.toLowerCase();
  const hasWafMarker =
    lower.includes('cloudflare') ||
    lower.includes('cf-browser-verification') ||
    lower.includes('attention required') ||
    lower.includes('access denied') ||
    lower.includes('arvancloud') ||
    lower.includes('captcha') ||
    lower.includes('challenge-platform') ||
    lower.includes('دسترسی غیرمجاز') ||
    lower.includes('مسدود');
  if (hasWafMarker && (headers['content-type'] || '').toLowerCase().includes('text/html')) {
    return true;
  }
  return false;
}

function buildAbsoluteCodalUrl(urlPart: string | null | undefined): string {
  if (!urlPart) return '';
  const trimmed = String(urlPart).trim();
  if (!trimmed) return '';
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (trimmed.startsWith('/')) return `https://codal.ir${trimmed}`;
  return `https://codal.ir/${trimmed}`;
}

function buildGeoBlockHintFa(env: CodalExecutionEnv, hasProxy: boolean): string {
  if (hasProxy) {
    return 'ارتباط از طریق پروکسی تنظیم‌شده با مهلت زمانی (Timeout) مواجه شد. اطمینان حاصل کنید سرور پروکسی روشن است، آی‌پی ایرانی مجاز دارد و به دامنه search.codal.ir دسترسی دارد.';
  }
  if (env === 'liara_cloud') {
    return 'آی‌پی خروجی فعلی سرور لیارا توسط فایروال کدال محدود یا مسدود شده است. یک پروکسی ایرانی مجاز (CODAL_PROXY_URL) در تنظیمات برنامه یا پنل لیارا وارد کنید، یا از یک کارگر محلی همگام‌سازی کدال با آی‌پی ایران استفاده نمایید.';
  }
  if (env === 'cloud_sandbox') {
    return 'سرور فعلی در محیط ابری/خارج از ایران (AI Studio / Cloud) قرار دارد و سامانه کدال بسته‌های شبکه از آی‌پی‌های غیرایرانی را بدون پاسخ مسدود (Drop) می‌کند. برای دریافت زنده، یا برنامه را روی سیستم محلی / سرور ایران اجرا کنید، یا یک پروکسی ایرانی (HTTP/SOCKS5) در تنظیمات «اتصال کدال» یا متغیر CODAL_PROXY_URL وارد نمایید.';
  }
  return 'سرور کدال در مهلت مقرر پاسخ نداد (Timeout). در صورت استفاده از VPN یا سرور خارج از ایران، آن را خاموش کنید یا یک پروکسی با آی‌پی ایران در تنظیمات وارد نمایید؛ همچنین از پایداری اینترنت و در دسترس بودن codal.ir اطمینان حاصل کنید.';
}

function createProxyAgent(proxyUrl: string): http.Agent | undefined {
  if (!proxyUrl) return undefined;
  const parsed = new URL(proxyUrl);
  if (parsed.protocol.startsWith('socks')) {
    return new SocksProxyAgent(proxyUrl);
  }
  return new HttpsProxyAgent(proxyUrl);
}

interface RawHttpResult {
  status: number;
  headers: Record<string, string>;
  rawHeaders: http.IncomingHttpHeaders;
  buffer: Buffer;
}

function decompressBody(buffer: Buffer, encodingHeader: string | undefined): Buffer {
  const enc = (encodingHeader || '').toLowerCase().trim();
  if (!buffer.length || !enc || enc === 'identity') return buffer;
  try {
    if (enc.includes('br')) return zlib.brotliDecompressSync(buffer);
    if (enc.includes('gzip')) return zlib.gunzipSync(buffer);
    if (enc.includes('deflate')) return zlib.inflateSync(buffer);
  } catch {
    // Fallback to raw buffer if upstream mislabeled Content-Encoding
    return buffer;
  }
  return buffer;
}

async function performSingleCodalRequest(
  targetUrl: string,
  extraHeaders: Record<string, string>,
  timeoutMs: number,
  proxyUrl: string,
  redirectDepth = 0
): Promise<RawHttpResult> {
  const parsedUrl = assertSafeExternalUrl(targetUrl, CODAL_ALLOWED_HOSTS);
  const agent = createProxyAgent(proxyUrl);
  const client = parsedUrl.protocol === 'http:' ? http : https;

  return new Promise<RawHttpResult>((resolve, reject) => {
    let settled = false;
    const finishReject = (err: unknown) => {
      if (settled) return;
      settled = true;
      reject(err);
    };
    const finishResolve = (val: RawHttpResult) => {
      if (settled) return;
      settled = true;
      resolve(val);
    };

    const req = client.request(
      parsedUrl,
      {
        method: 'GET',
        agent,
        headers: {
          ...BROWSER_HEADERS,
          ...extraHeaders,
        },
        timeout: timeoutMs,
      },
      (res) => {
        const status = res.statusCode || 0;
        const safeHeaders = sanitizeHeaders(res.headers);

        // Follow redirects safely while re-checking CODAL_ALLOWED_HOSTS
        if (
          (status === 301 || status === 302 || status === 303 || status === 307 || status === 308) &&
          res.headers.location &&
          redirectDepth < MAX_REDIRECTS
        ) {
          res.resume();
          const nextUrl = new URL(res.headers.location, parsedUrl).toString();
          performSingleCodalRequest(nextUrl, extraHeaders, timeoutMs, proxyUrl, redirectDepth + 1)
            .then(finishResolve)
            .catch(finishReject);
          return;
        }

        const chunks: Buffer[] = [];
        let totalBytes = 0;

        res.on('data', (chunk: Buffer) => {
          totalBytes += chunk.length;
          if (totalBytes > MAX_RESPONSE_BYTES) {
            req.destroy(new Error('حجم پاسخ دریافتی از کدال بیش از حد مجاز (۲۵ مگابایت) است.'));
            return;
          }
          chunks.push(chunk);
        });

        res.on('end', () => {
          const rawBuf = Buffer.concat(chunks);
          const encoding = Array.isArray(res.headers['content-encoding'])
            ? res.headers['content-encoding'][0]
            : res.headers['content-encoding'];
          const decodedBuf = decompressBody(rawBuf, encoding);
          finishResolve({
            status,
            headers: safeHeaders,
            rawHeaders: res.headers,
            buffer: decodedBuf,
          });
        });

        res.on('error', (err) => finishReject(err));
      }
    );

    const hardTimer = setTimeout(() => {
      const timeoutErr = new Error(`ETIMEDOUT: Request timed out after ${timeoutMs}ms`);
      (timeoutErr as NodeJS.ErrnoException).code = 'ETIMEDOUT';
      req.destroy(timeoutErr);
    }, timeoutMs + 200);

    req.on('timeout', () => {
      const timeoutErr = new Error(`ETIMEDOUT: Socket timeout after ${timeoutMs}ms`);
      (timeoutErr as NodeJS.ErrnoException).code = 'ETIMEDOUT';
      req.destroy(timeoutErr);
    });

    req.on('error', (err) => {
      clearTimeout(hardTimer);
      finishReject(err);
    });

    req.on('close', () => {
      clearTimeout(hardTimer);
    });

    req.end();
  });
}

function classifyNetworkException(
  err: unknown,
  proxyUrl: string,
  timeoutMs: number,
  env: CodalExecutionEnv
): CodalFetchError {
  if (err instanceof CodalFetchError) return err;

  const nodeErr = err as NodeJS.ErrnoException & { cause?: NodeJS.ErrnoException };
  const code = String(nodeErr?.code || nodeErr?.cause?.code || '').toUpperCase();
  const rawMsg = String(nodeErr?.message || '');
  const lowerMsg = rawMsg.toLowerCase();
  const hasProxy = Boolean(proxyUrl);

  // Proxy-specific failures
  if (
    hasProxy &&
    (lowerMsg.includes('socks') ||
      lowerMsg.includes('proxy') ||
      lowerMsg.includes('407') ||
      code === 'ECONNREFUSED')
  ) {
    return new CodalFetchError({
      message: `اتصال به پروکسی کدال (${maskProxyUrl(proxyUrl)}) برقرار نشد${
        code ? ` (${code})` : ''
      }.`,
      category: 'proxy_error',
      rootCauseHintFa:
        'نشانی، پورت، نوع پروتکل (HTTP/SOCKS5) یا نام کاربری و رمز عبور پروکسی را در بخش «تنظیمات و بکاپ» یا متغیر CODAL_PROXY_URL بررسی کنید.',
      isSystemicNetworkBlock: true,
    });
  }

  // DNS failures
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN' || code === 'EAI_NONAME') {
    return new CodalFetchError({
      message: `خطای DNS در یافتن نشانی سرور کدال (${code}).`,
      category: 'dns_error',
      rootCauseHintFa:
        'تنظیمات DNS سیستم یا اتصال اینترنت سرور را بررسی کنید؛ دامنه search.codal.ir قابل ترجمه به آی‌پی نبود.',
      isSystemicNetworkBlock: true,
    });
  }

  // TLS/SSL certificate or handshake errors
  if (
    code.startsWith('CERT_') ||
    code.startsWith('ERR_TLS_') ||
    code === 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' ||
    code === 'DEPTH_ZERO_SELF_SIGNED_CERT' ||
    code === 'SELF_SIGNED_CERT_IN_CHAIN' ||
    lowerMsg.includes('certificate') ||
    lowerMsg.includes('tls') ||
    lowerMsg.includes('ssl')
  ) {
    return new CodalFetchError({
      message: `خطای امنیتی TLS/SSL در اتصال به کدال (${code || 'TLS_ERROR'}).`,
      category: 'tls_error',
      rootCauseHintFa:
        'ساعت سیستم، گواهی‌های ریشه (CA) یا فیلترینگ/پروکسی میانی که گواهی HTTPS را تغییر می‌دهد بررسی کنید.',
      isSystemicNetworkBlock: false,
    });
  }

  // Timeout / packet drop (classic Codal geo-block signature from non-Iran IPs)
  if (
    code === 'ETIMEDOUT' ||
    code === 'ESOCKETTIMEDOUT' ||
    code === 'UND_ERR_CONNECT_TIMEOUT' ||
    nodeErr?.name === 'AbortError' ||
    lowerMsg.includes('timed out') ||
    lowerMsg.includes('timeout')
  ) {
    return new CodalFetchError({
      message: `مهلت پاسخ‌دهی سرور کدال (${Math.round(timeoutMs / 1000)} ثانیه) به پایان رسید — احتمال محدودیت آی‌پی غیرایرانی یا قطع ارتباط.`,
      category: 'geo_blocked_or_timeout',
      rootCauseHintFa: buildGeoBlockHintFa(env, hasProxy),
      isSystemicNetworkBlock: true,
    });
  }

  if (code === 'ECONNRESET' || code === 'EPIPE' || code === 'ECONNREFUSED') {
    return new CodalFetchError({
      message: `اتصال به سرور کدال توسط سرور مقصد یا شبکه قطع شد (${code}).`,
      category: 'geo_blocked_or_timeout',
      rootCauseHintFa: buildGeoBlockHintFa(env, hasProxy),
      isSystemicNetworkBlock: true,
    });
  }

  return new CodalFetchError({
    message: `خطای شبکه در اتصال به کدال: ${rawMsg || 'خطای نامشخص'}`,
    category: 'network_error',
    rootCauseHintFa:
      'اتصال اینترنت سرور و دسترسی به codal.ir را بررسی کنید یا از دکمه «تست اتصال کدال» برای جزئیات بیشتر استفاده نمایید.',
    isSystemicNetworkBlock: false,
  });
}

function classifyHttpStatusFailure(
  status: number,
  headers: Record<string, string>,
  bodyText: string,
  env: CodalExecutionEnv,
  hasProxy: boolean
): CodalFetchError {
  const snippet = sanitizeSnippet(bodyText);

  if (status === 407) {
    return new CodalFetchError({
      message: 'پروکسی کدال نیاز به احراز هویت دارد (HTTP 407).',
      category: 'proxy_error',
      httpStatus: status,
      sanitizedHeaders: headers,
      responseSnippet: snippet,
      rootCauseHintFa:
        'نام کاربری و رمز عبور پروکسی را به شکل http://user:pass@host:port در تنظیمات وارد کنید.',
      isSystemicNetworkBlock: true,
    });
  }

  if (status === 429) {
    const retryAfter = headers['retry-after'];
    return new CodalFetchError({
      message: `محدودیت نرخ درخواست از سوی کدال (HTTP 429)${
        retryAfter ? ` — انتظار پیشنهادی: ${retryAfter} ثانیه` : ''
      }.`,
      category: 'rate_limited',
      httpStatus: status,
      sanitizedHeaders: headers,
      responseSnippet: snippet,
      rootCauseHintFa:
        'تعداد درخواست‌های پیاپی به کدال بیش از حد مجاز بوده است. چند دقیقه صبر کنید یا تعداد نمادهای همگام‌سازی را محدودتر انتخاب نمایید.',
      isSystemicNetworkBlock: false,
    });
  }

  if (looksLikeWafChallenge(status, headers, bodyText)) {
    return new CodalFetchError({
      message: `دسترسی توسط فایروال یا چالش امنیتی کدال مسدود شد (HTTP ${status}).`,
      category: 'waf_or_forbidden',
      httpStatus: status,
      sanitizedHeaders: headers,
      responseSnippet: snippet,
      rootCauseHintFa:
        (env === 'cloud_sandbox' || env === 'liara_cloud') && !hasProxy
          ? buildGeoBlockHintFa(env, false)
          : 'فایروال کدال درخواست را مسدود کرده است (WAF/403). از آی‌پی ایرانی مطمئن شوید و در صورت استفاده از VPN آن را غیرفعال کنید.',
      isSystemicNetworkBlock: status === 403,
    });
  }

  if (status >= 500) {
    return new CodalFetchError({
      message: `خطای داخلی سرور کدال (HTTP ${status}).`,
      category: 'server_error',
      httpStatus: status,
      sanitizedHeaders: headers,
      responseSnippet: snippet,
      rootCauseHintFa:
        'سرور سامانه کدال موقتاً با اختلال مواجه است. چند دقیقه دیگر مجدداً تلاش کنید.',
      isSystemicNetworkBlock: false,
    });
  }

  return new CodalFetchError({
    message: `پاسخ ناموفق سرور کدال (HTTP ${status}).`,
    category: 'malformed_response',
    httpStatus: status,
    sanitizedHeaders: headers,
    responseSnippet: snippet,
    rootCauseHintFa:
      'ساختار درخواست یا پاسخ سرور کدال غیرمنتظره بود. از دکمه «تست اتصال کدال» جزئیات پاسخ را بررسی کنید.',
    isSystemicNetworkBlock: false,
  });
}

async function fetchCodalWithRetry(
  url: string,
  options: {
    extraHeaders?: Record<string, string>;
    retries?: number;
    overrideProxy?: string;
    overrideTimeoutMs?: number;
  } = {}
): Promise<RawHttpResult> {
  const cfg = resolveCodalNetworkConfig(options.overrideProxy, options.overrideTimeoutMs);
  const retries = options.retries ?? 2;
  let lastError: CodalFetchError | null = null;

  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const result = await performSingleCodalRequest(
        url,
        options.extraHeaders || {},
        cfg.timeoutMs,
        cfg.proxyUrl
      );

      if (result.status >= 200 && result.status < 300) {
        return result;
      }

      const bodyPreview = result.buffer.toString('utf8', 0, Math.min(result.buffer.length, 4096));
      const classified = classifyHttpStatusFailure(
        result.status,
        result.headers,
        bodyPreview,
        cfg.executionEnvironment,
        Boolean(cfg.proxyUrl)
      );

      // Retry ONLY on 429 or 5xx
      const retryableStatus = result.status === 429 || result.status >= 500;
      if (retryableStatus && attempt < retries) {
        const retryAfterSec = Number(result.headers['retry-after'] || 0);
        const jitter = Math.floor(Math.random() * 450);
        const delayMs =
          retryAfterSec > 0
            ? Math.min(10000, retryAfterSec * 1000)
            : 800 * Math.pow(2, attempt) + jitter;
        await sleep(delayMs);
        lastError = classified;
        continue;
      }

      throw classified;
    } catch (err) {
      const classified = classifyNetworkException(
        err,
        cfg.proxyUrl,
        cfg.timeoutMs,
        cfg.executionEnvironment
      );
      lastError = classified;

      // Do not burn retries on deterministic DNS / proxy / WAF errors
      const nonRetryable =
        classified.category === 'dns_error' ||
        classified.category === 'proxy_error' ||
        classified.category === 'waf_or_forbidden' ||
        classified.category === 'tls_error';

      if (nonRetryable || attempt >= retries) {
        throw classified;
      }

      const jitter = Math.floor(Math.random() * 450);
      await sleep(800 * Math.pow(2, attempt) + jitter);
    }
  }

  throw (
    lastError ||
    new CodalFetchError({
      message: 'خطای نامشخص در اتصال به سرور کدال.',
      category: 'network_error',
      rootCauseHintFa: 'تست اتصال کدال را اجرا کنید.',
    })
  );
}

async function probeTcpReachability(host: string, port: number, timeoutMs = 4500): Promise<boolean> {
  return new Promise((resolve) => {
    let done = false;
    const finish = (ok: boolean) => {
      if (done) return;
      done = true;
      resolve(ok);
    };
    const socket = net.connect({ host, port, timeout: timeoutMs }, () => {
      socket.destroy();
      finish(true);
    });
    socket.on('timeout', () => {
      socket.destroy();
      finish(false);
    });
    socket.on('error', () => {
      socket.destroy();
      finish(false);
    });
  });
}

/**
 * Live diagnostic action ("تست اتصال کدال") — checks DNS, TCP reachability (if direct),
 * and live search API response, returning sanitized headers, snippet, and exact root-cause hint.
 */
export async function testCodalConnection(options?: {
  test_symbol?: string;
  override_proxy_url?: string;
  timeout_ms?: number;
}): Promise<CodalDiagnosticResult> {
  const startedAt = Date.now();
  const env = detectExecutionEnvironment();

  let cfg: ReturnType<typeof resolveCodalNetworkConfig>;
  try {
    cfg = resolveCodalNetworkConfig(options?.override_proxy_url, options?.timeout_ms);
  } catch (err) {
    return {
      ok: false,
      diagnostic_code: toCanonicalDiagnosticCode('proxy_error'),
      category: 'proxy_error',
      category_label_fa: CATEGORY_LABELS_FA.proxy_error,
      http_status: null,
      latency_ms: Date.now() - startedAt,
      dns_resolved_ips: [],
      dns_ms: null,
      tcp_reachable: null,
      proxy_used: maskProxyUrl(options?.override_proxy_url),
      proxy_source: options?.override_proxy_url ? 'override' : 'none',
      execution_environment: env,
      sanitized_headers: {},
      response_snippet: null,
      letters_sample_count: null,
      summary_fa: err instanceof Error ? err.message : 'نشانی پروکسی نامعتبر است.',
      root_cause_hint_fa:
        'فرمت پروکسی را به صورت http://host:port یا socks5://host:port اصلاح کرده و مجدداً تست کنید.',
    };
  }

  const proxyMasked = maskProxyUrl(cfg.proxyUrl);
  let dnsIps: string[] = [];
  let dnsMs: number | null = null;
  let tcpReachable: boolean | null = null;

  // Step 1: DNS resolution check (informational even when proxy is enabled; authoritative when direct)
  const dnsStart = Date.now();
  try {
    const records = await dns.lookup('search.codal.ir', { all: true });
    dnsMs = Date.now() - dnsStart;
    dnsIps = records.map((r) => r.address);
  } catch (dnsErr) {
    dnsMs = Date.now() - dnsStart;
    if (!cfg.proxyUrl) {
      const code = (dnsErr as NodeJS.ErrnoException)?.code || 'DNS_ERROR';
      return {
        ok: false,
        diagnostic_code: toCanonicalDiagnosticCode('dns_error'),
        category: 'dns_error',
        category_label_fa: CATEGORY_LABELS_FA.dns_error,
        http_status: null,
        latency_ms: Date.now() - startedAt,
        dns_resolved_ips: [],
        dns_ms: dnsMs,
        tcp_reachable: false,
        proxy_used: null,
        proxy_source: cfg.proxySource,
        execution_environment: env,
        sanitized_headers: {},
        response_snippet: null,
        letters_sample_count: null,
        summary_fa: `دامنه search.codal.ir در DNS یافت نشد (${code}).`,
        root_cause_hint_fa:
          'اتصال اینترنت و DNS سرور را بررسی کنید یا در صورت نیاز از پروکسی معتبر استفاده نمایید.',
      };
    }
  }

  // Step 2: Fast direct TCP:443 reachability check when NO proxy is configured
  if (!cfg.proxyUrl && dnsIps.length > 0) {
    tcpReachable = await probeTcpReachability('search.codal.ir', 443, Math.min(5000, cfg.timeoutMs));
    if (!tcpReachable) {
      return {
        ok: false,
        diagnostic_code: 'geo_or_waf_block',
        category: 'geo_blocked_or_timeout',
        category_label_fa: CATEGORY_LABELS_FA.geo_blocked_or_timeout,
        http_status: null,
        latency_ms: Date.now() - startedAt,
        dns_resolved_ips: dnsIps,
        dns_ms: dnsMs,
        tcp_reachable: false,
        proxy_used: null,
        proxy_source: 'none',
        execution_environment: env,
        sanitized_headers: {},
        response_snippet: null,
        letters_sample_count: null,
        summary_fa: `دامنه search.codal.ir به آی‌پی ${dnsIps[0]} ترجمه شد، اما اتصال TCP به پورت ۴۴۳ بدون پاسخ مسدود شد (Packet Drop / Timeout).`,
        root_cause_hint_fa: buildGeoBlockHintFa(env, false),
      };
    }
  }

  // Step 3: Live Codal Search API v2 test query
  const sampleSymbol = normalizePersianText(options?.test_symbol || 'فولاد') || 'فولاد';
  const params = new URLSearchParams({
    PageNumber: '1',
    Symbol: sampleSymbol,
    Childs: 'true',
    Mains: 'true',
    Publisher: 'false',
    Audited: 'true',
    NotAudited: 'true',
    IsNotAudited: 'false',
    search: 'true',
    LetterType: '-1',
    CompanyState: '-1',
    CompanyType: '-1',
    Length: '-1',
    Category: '-1',
  });
  const testUrl = `${CODAL_SEARCH_URL}?${params.toString()}`;

  try {
    const res = await fetchCodalWithRetry(testUrl, {
      retries: 0,
      overrideProxy: options?.override_proxy_url,
      overrideTimeoutMs: Math.min(cfg.timeoutMs, 15000),
    });

    const bodyText = res.buffer.toString('utf8');
    const snippet = sanitizeSnippet(bodyText);

    if (looksLikeWafChallenge(res.status, res.headers, bodyText)) {
      return {
        ok: false,
        diagnostic_code: 'geo_or_waf_block',
        category: 'waf_or_forbidden',
        category_label_fa: CATEGORY_LABELS_FA.waf_or_forbidden,
        http_status: res.status,
        latency_ms: Date.now() - startedAt,
        dns_resolved_ips: dnsIps,
        dns_ms: dnsMs,
        tcp_reachable: tcpReachable ?? true,
        proxy_used: proxyMasked,
        proxy_source: cfg.proxySource,
        execution_environment: env,
        sanitized_headers: res.headers,
        response_snippet: snippet,
        letters_sample_count: null,
        summary_fa: 'سرور کدال به جای داده JSON، صفحه چالش امنیتی یا فایروال (WAF) برگرداند.',
        root_cause_hint_fa: buildGeoBlockHintFa(env, Boolean(cfg.proxyUrl)),
      };
    }

    let parsed: { Letters?: unknown; Total?: number; Page?: number } | null = null;
    try {
      parsed = JSON.parse(bodyText) as { Letters?: unknown; Total?: number; Page?: number };
    } catch {
      return {
        ok: false,
        diagnostic_code: 'parse_error',
        category: 'malformed_response',
        category_label_fa: CATEGORY_LABELS_FA.malformed_response,
        http_status: res.status,
        latency_ms: Date.now() - startedAt,
        dns_resolved_ips: dnsIps,
        dns_ms: dnsMs,
        tcp_reachable: tcpReachable ?? true,
        proxy_used: proxyMasked,
        proxy_source: cfg.proxySource,
        execution_environment: env,
        sanitized_headers: res.headers,
        response_snippet: snippet,
        letters_sample_count: null,
        summary_fa: `کدال با کد HTTP ${res.status} پاسخ داد اما بدنه آن JSON معتبر نبود.`,
        root_cause_hint_fa:
          'ممکن است صفحه خطا، تعمیرات موقت کدال یا چالش شبکه بازگشته باشد. بخش خلاصه پاسخ را بررسی کنید.',
      };
    }

    if (!parsed || !Array.isArray(parsed.Letters)) {
      return {
        ok: false,
        diagnostic_code: 'parse_error',
        category: 'malformed_response',
        category_label_fa: CATEGORY_LABELS_FA.malformed_response,
        http_status: res.status,
        latency_ms: Date.now() - startedAt,
        dns_resolved_ips: dnsIps,
        dns_ms: dnsMs,
        tcp_reachable: tcpReachable ?? true,
        proxy_used: proxyMasked,
        proxy_source: cfg.proxySource,
        execution_environment: env,
        sanitized_headers: res.headers,
        response_snippet: snippet,
        letters_sample_count: null,
        summary_fa: 'پاسخ JSON دریافت شد اما ساختار استاندارد کدال (آرایه Letters) در آن وجود ندارد.',
        root_cause_hint_fa:
          'ساختار API کدال ممکن است تغییر کرده باشد یا پاسخ خطای میانی بازگشته است.',
      };
    }

    return {
      ok: true,
      diagnostic_code: 'ok',
      category: 'ok',
      category_label_fa: CATEGORY_LABELS_FA.ok,
      http_status: res.status,
      latency_ms: Date.now() - startedAt,
      dns_resolved_ips: dnsIps,
      dns_ms: dnsMs,
      tcp_reachable: true,
      proxy_used: proxyMasked,
      proxy_source: cfg.proxySource,
      execution_environment: env,
      sanitized_headers: res.headers,
      response_snippet: snippet,
      letters_sample_count: parsed.Letters.length,
      summary_fa: `اتصال زنده به سامانه کدال با موفقیت برقرار شد (${parsed.Letters.length} اطلاعیه نمونه برای نماد «${sampleSymbol}» دریافت شد).`,
      root_cause_hint_fa: 'همه مسیرهای دریافت کدال آماده همگام‌سازی زنده هستند.',
    };
  } catch (err) {
    const classified =
      err instanceof CodalFetchError
        ? err
        : classifyNetworkException(err, cfg.proxyUrl, cfg.timeoutMs, env);
    return {
      ok: false,
      diagnostic_code: toCanonicalDiagnosticCode(classified.category),
      category: classified.category,
      category_label_fa: classified.categoryLabelFa,
      http_status: classified.httpStatus,
      latency_ms: Date.now() - startedAt,
      dns_resolved_ips: dnsIps,
      dns_ms: dnsMs,
      tcp_reachable: tcpReachable,
      proxy_used: proxyMasked,
      proxy_source: cfg.proxySource,
      execution_environment: env,
      sanitized_headers: classified.sanitizedHeaders,
      response_snippet: classified.responseSnippet,
      letters_sample_count: null,
      summary_fa: classified.message,
      root_cause_hint_fa: classified.rootCauseHintFa,
    };
  }
}

interface WatchlistRow {
  id: number;
  symbol: string;
  company_name_fa: string;
  is_core: number;
  is_active: number;
}

interface CodalRawLetter {
  TracingNo?: string | number;
  Symbol?: string;
  CompanyName?: string;
  Title?: string;
  LetterCode?: string;
  PublishDateTime?: string;
  SentDateTime?: string;
  Url?: string;
  HasHtml?: boolean;
  HasPdf?: boolean;
  HasExcel?: boolean;
  PdfUrl?: string;
  ExcelUrl?: string;
  AttachmentUrl?: string;
  [key: string]: unknown;
}

export function startCodalSyncRange(
  fromDateRaw: string,
  toDateRaw: string,
  symbolIds: number[] | undefined,
  mode: 'date_range' | 'manual_update',
  actor: string
): { run_id: number; status: string; from_date_jalali: string; to_date_jalali: string } {
  const fromDate = normalizeJalaliDate(fromDateRaw);
  const toDate = normalizeJalaliDate(toDateRaw);
  if (!fromDate || !toDate) {
    throw new Error('فرمت تاریخ شمسی نامعتبر است. فرمت صحیح: YYYY/MM/DD');
  }
  if (fromDate > toDate) {
    throw new Error('تاریخ شروع نمی‌تواند بزرگ‌تر از تاریخ پایان باشد.');
  }

  let targets: WatchlistRow[];
  if (symbolIds && symbolIds.length > 0) {
    const placeholders = symbolIds.map(() => '?').join(',');
    targets = db
      .prepare(
        `SELECT id, symbol, company_name_fa, is_core, is_active
         FROM watchlist_symbols
         WHERE id IN (${placeholders})
         ORDER BY is_core DESC, id ASC`
      )
      .all(...symbolIds) as unknown as WatchlistRow[];
  } else {
    targets = db
      .prepare(
        `SELECT id, symbol, company_name_fa, is_core, is_active
         FROM watchlist_symbols
         WHERE is_active = 1
         ORDER BY is_core DESC, id ASC`
      )
      .all() as unknown as WatchlistRow[];
  }

  if (targets.length === 0) {
    throw new Error('هیچ نماد فعالی در واچ‌لیست برای همگام‌سازی انتخاب نشده است.');
  }

  const now = new Date().toISOString();
  const labels = targets.map((t) => (t.symbol?.trim() ? t.symbol.trim() : t.company_name_fa));
  const result = db
    .prepare(
      `INSERT INTO codal_sync_runs
       (mode, from_date_jalali, to_date_jalali, symbols_requested_json, status, total_symbols, processed_symbols, current_symbol, new_items_count, duplicate_items_count, failed_symbols_count, error_log_json, started_at)
       VALUES (?, ?, ?, ?, 'running', ?, 0, ?, 0, 0, 0, '[]', ?)`
    )
    .run(mode, fromDate, toDate, JSON.stringify(labels), targets.length, labels[0] || null, now);

  const runId = Number(result.lastInsertRowid);
  writeAuditLog(
    actor,
    'codal_sync_started',
    `شروع دریافت زنده از کدال (${mode === 'manual_update' ? 'آپدیت سریع' : 'بازه انتخابی'}) از ${fromDate} تا ${toDate} برای ${targets.length} نماد`
  );

  // Run asynchronously without blocking HTTP response
  void executeCodalSyncRun(runId, targets, fromDate, toDate, actor);

  return {
    run_id: runId,
    status: 'running',
    from_date_jalali: fromDate,
    to_date_jalali: toDate,
  };
}

export function startCodalManualUpdate(
  symbolIds: number[] | undefined,
  actor: string
): { run_id: number; status: string; from_date_jalali: string; to_date_jalali: string } {
  const todayJalali = getTodayJalali();
  const latestRow = db
    .prepare(
      `SELECT publish_date_jalali FROM codal_announcements
       WHERE publish_date_jalali != ''
       ORDER BY publish_date_iso DESC, id DESC LIMIT 1`
    )
    .get() as { publish_date_jalali?: string } | undefined;

  let fromDate: string;
  if (latestRow?.publish_date_jalali) {
    const latestNorm = normalizeJalaliDate(latestRow.publish_date_jalali);
    fromDate = latestNorm ? addDaysToJalali(latestNorm, -1) : addDaysToJalali(todayJalali, -7);
  } else {
    fromDate = addDaysToJalali(todayJalali, -7);
  }

  if (fromDate > todayJalali) {
    fromDate = addDaysToJalali(todayJalali, -1);
  }

  return startCodalSyncRange(fromDate, todayJalali, symbolIds, 'manual_update', actor);
}

interface SyncErrorEntry {
  symbol: string;
  error: string;
  category?: CodalErrorCategory | 'warning';
  category_label_fa?: string;
  http_status?: number | null;
  hint_fa?: string;
}

async function executeCodalSyncRun(
  runId: number,
  targets: WatchlistRow[],
  fromDate: string,
  toDate: string,
  actor: string
): Promise<void> {
  let processed = 0;
  let newCount = 0;
  let duplicateCount = 0;
  let failedSymbols = 0;
  let consecutiveSystemicFailures = 0;
  const errorLog: SyncErrorEntry[] = [];

  const checkExisting = db.prepare('SELECT id FROM codal_announcements WHERE tracing_no = ?');
  const insertAnnouncement = db.prepare(
    `INSERT INTO codal_announcements (
      tracing_no, watchlist_symbol_id, symbol, company_name_fa, title, letter_code,
      publish_date_jalali, sent_date_jalali, publish_date_iso, codal_url,
      has_html, has_pdf, has_excel, pdf_url, excel_url, attachment_url,
      raw_metadata_json, content_status, summary_status, fetched_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'not_fetched', 'pending', ?)`
  );

  // Fast pre-flight TCP check when direct (no proxy) to fail fast if foreign/cloud IP is geo-blocked
  let preflightAborted = false;
  try {
    const cfg = resolveCodalNetworkConfig();
    if (!cfg.proxyUrl) {
      const reachable = await probeTcpReachability('search.codal.ir', 443, 4500);
      if (!reachable) {
        preflightAborted = true;
        failedSymbols = targets.length;
        processed = targets.length;
        errorLog.push({
          symbol: 'اتصال شبکه کدال (پیش‌بررسی)',
          error:
            'دسترسی مستقیم به search.codal.ir:443 با Timeout/Packet Drop مواجه شد. همگام‌سازی متوقف شد تا از انتظار طولانی جلوگیری شود (آرشیو محلی دست‌نخورده باقی ماند).',
          category: 'geo_blocked_or_timeout',
          category_label_fa: CATEGORY_LABELS_FA.geo_blocked_or_timeout,
          http_status: null,
          hint_fa: buildGeoBlockHintFa(cfg.executionEnvironment, false),
        });
      }
    }
  } catch (cfgErr) {
    preflightAborted = true;
    failedSymbols = targets.length;
    processed = targets.length;
    errorLog.push({
      symbol: 'پیکربندی پروکسی کدال',
      error: cfgErr instanceof Error ? cfgErr.message : 'تنظیمات پروکسی کدال نامعتبر است.',
      category: 'proxy_error',
      category_label_fa: CATEGORY_LABELS_FA.proxy_error,
      http_status: null,
      hint_fa: 'نشانی پروکسی کدال را در صفحه «تنظیمات و بکاپ» بررسی و اصلاح کنید.',
    });
  }

  if (!preflightAborted) {
    for (let idx = 0; idx < targets.length; idx++) {
      const target = targets[idx];
      const hasSymbol = Boolean(target.symbol && target.symbol.trim().length > 0);
      const displayLabel = hasSymbol ? target.symbol.trim() : target.company_name_fa;

      db.prepare('UPDATE codal_sync_runs SET current_symbol = ? WHERE id = ?').run(
        displayLabel,
        runId
      );

      try {
        let page = 1;
        let totalPages = 1;
        let totalFoundForTarget = 0;

        while (page <= totalPages && page <= MAX_PAGES_PER_SYMBOL) {
          const params = new URLSearchParams({
            FromDate: toAsciiDigits(fromDate),
            ToDate: toAsciiDigits(toDate),
            PageNumber: String(page),
            Childs: 'true',
            Mains: 'true',
            Publisher: 'false',
            Audited: 'true',
            NotAudited: 'true',
            IsNotAudited: 'false',
            search: 'true',
            LetterType: '-1',
            CompanyState: '-1',
            CompanyType: '-1',
            Length: '-1',
            Category: '-1',
          });

          if (hasSymbol) {
            params.set('Symbol', normalizePersianText(target.symbol));
          } else {
            params.set('CompanyName', normalizePersianText(target.company_name_fa));
          }

          const url = `${CODAL_SEARCH_URL}?${params.toString()}`;
          const res = await fetchCodalWithRetry(url, { retries: 2 });
          const bodyText = res.buffer.toString('utf8');

          if (looksLikeWafChallenge(res.status, res.headers, bodyText)) {
            throw new CodalFetchError({
              message: 'سرور کدال به جای فهرست اطلاعیه‌ها، صفحه فایروال یا چالش امنیتی برگرداند.',
              category: 'waf_or_forbidden',
              httpStatus: res.status,
              sanitizedHeaders: res.headers,
              responseSnippet: sanitizeSnippet(bodyText),
              rootCauseHintFa: buildGeoBlockHintFa(
                detectExecutionEnvironment(),
                Boolean(resolveCodalNetworkConfig().proxyUrl)
              ),
              isSystemicNetworkBlock: true,
            });
          }

          let payload: {
            Page?: number;
            Total?: number;
            Letters?: CodalRawLetter[];
          };
          try {
            payload = JSON.parse(bodyText) as {
              Page?: number;
              Total?: number;
              Letters?: CodalRawLetter[];
            };
          } catch {
            throw new CodalFetchError({
              message: `پاسخ دریافتی از کدال JSON معتبر نیست (HTTP ${res.status}).`,
              category: 'malformed_response',
              httpStatus: res.status,
              sanitizedHeaders: res.headers,
              responseSnippet: sanitizeSnippet(bodyText),
              rootCauseHintFa:
                'کدال ممکن است موقتاً در حال به‌روزرسانی باشد یا صفحه خطای HTML برگردانده باشد. دکمه «تست اتصال کدال» را بزنید.',
            });
          }

          if (!payload || !Array.isArray(payload.Letters)) {
            throw new CodalFetchError({
              message: 'ساختار پاسخ JSON کدال فاقد فهرست اطلاعیه‌ها (Letters) است.',
              category: 'malformed_response',
              httpStatus: res.status,
              sanitizedHeaders: res.headers,
              responseSnippet: sanitizeSnippet(bodyText),
              rootCauseHintFa:
                'فرمت پاسخ API جستجوی کدال غیرمنتظره بود؛ از بخش «تست اتصال کدال» وضعیت پاسخ را بررسی کنید.',
            });
          }

          consecutiveSystemicFailures = 0;
          totalPages = Math.max(1, Math.min(Number(payload.Page || 1), MAX_PAGES_PER_SYMBOL));
          const letters = payload.Letters;
          totalFoundForTarget += letters.length;

          const fetchedAt = new Date().toISOString();
          for (const item of letters) {
            const tracingNo =
              item.TracingNo !== undefined && item.TracingNo !== null
                ? toAsciiDigits(String(item.TracingNo)).trim()
                : '';
            if (!tracingNo) continue;

            const exists = checkExisting.get(tracingNo) as { id: number } | undefined;
            if (exists) {
              duplicateCount += 1;
              continue;
            }

            const sym = normalizePersianText(item.Symbol || target.symbol || '');
            const comp = normalizePersianText(item.CompanyName || target.company_name_fa || '');
            const title = normalizePersianText(item.Title || '');
            const letterCode = item.LetterCode
              ? normalizePersianText(String(item.LetterCode))
              : null;
            const pubJalali = toAsciiDigits(String(item.PublishDateTime || '')).trim();
            const sentJalali = item.SentDateTime
              ? toAsciiDigits(String(item.SentDateTime)).trim()
              : null;
            const pubIso = jalaliDateTimeToIso(pubJalali);
            const codalUrl = buildAbsoluteCodalUrl(item.Url);
            const pdfUrl = item.PdfUrl ? buildAbsoluteCodalUrl(item.PdfUrl) : null;
            const excelUrl = item.ExcelUrl ? buildAbsoluteCodalUrl(item.ExcelUrl) : null;
            const attachmentUrl = item.AttachmentUrl
              ? buildAbsoluteCodalUrl(item.AttachmentUrl)
              : null;

            insertAnnouncement.run(
              tracingNo,
              target.id,
              sym,
              comp,
              title,
              letterCode,
              pubJalali,
              sentJalali,
              pubIso,
              codalUrl,
              item.HasHtml ? 1 : 0,
              item.HasPdf ? 1 : 0,
              item.HasExcel ? 1 : 0,
              pdfUrl,
              excelUrl,
              attachmentUrl,
              JSON.stringify(item),
              fetchedAt
            );
            newCount += 1;
          }

          page += 1;
          if (page <= totalPages) {
            await sleep(400);
          }
        }

        if (!hasSymbol && totalFoundForTarget === 0) {
          errorLog.push({
            symbol: displayLabel,
            category: 'warning',
            category_label_fa: 'هشدار جستجو',
            error:
              'اطلاعیه‌ای با نام شرکت یافت نشد. توصیه می‌شود نماد دقیق کدالی شرکت را در صفحه «واچ‌لیست نمادها» ثبت کنید.',
          });
        }
      } catch (err) {
        failedSymbols += 1;
        const classified =
          err instanceof CodalFetchError
            ? err
            : new CodalFetchError({
                message: err instanceof Error ? err.message : 'خطای نامشخص هنگام دریافت از کدال',
                category: 'network_error',
                rootCauseHintFa: 'از دکمه «تست اتصال کدال» برای بررسی دقیق علت استفاده کنید.',
              });

        errorLog.push({
          symbol: displayLabel,
          error: classified.message,
          category: classified.category,
          category_label_fa: classified.categoryLabelFa,
          http_status: classified.httpStatus,
          hint_fa: classified.rootCauseHintFa,
        });

        if (classified.isSystemicNetworkBlock) {
          consecutiveSystemicFailures += 1;
        } else {
          consecutiveSystemicFailures = 0;
        }

        // Circuit breaker: stop immediately after 2 consecutive systemic blocks to avoid hanging all remaining symbols
        if (consecutiveSystemicFailures >= 2 && idx + 1 < targets.length) {
          const skippedCount = targets.length - (idx + 1);
          failedSymbols += skippedCount;
          processed = targets.length;
          errorLog.push({
            symbol: `توقف هوشمند (${skippedCount} نماد باقیمانده)`,
            error:
              'به دلیل خطای سراسری در اتصال شبکه/پروکسی به کدال، ادامه همگام‌سازی متوقف شد تا از انتظار بی‌مورد جلوگیری شود.',
            category: classified.category,
            category_label_fa: classified.categoryLabelFa,
            hint_fa: classified.rootCauseHintFa,
          });
          break;
        }
      }

      processed += 1;
      db.prepare(
        `UPDATE codal_sync_runs
         SET processed_symbols = ?, new_items_count = ?, duplicate_items_count = ?, failed_symbols_count = ?, error_log_json = ?
         WHERE id = ?`
      ).run(processed, newCount, duplicateCount, failedSymbols, JSON.stringify(errorLog), runId);

      if (processed < targets.length) {
        await sleep(400);
      }
    }
  }

  let finalStatus: 'completed' | 'partial_error' | 'failed' = 'completed';
  if (failedSymbols >= targets.length) {
    finalStatus = 'failed';
  } else if (failedSymbols > 0) {
    finalStatus = 'partial_error';
  }

  db.prepare(
    `UPDATE codal_sync_runs
     SET status = ?, processed_symbols = ?, new_items_count = ?, duplicate_items_count = ?, failed_symbols_count = ?, current_symbol = NULL, finished_at = ?, error_log_json = ?
     WHERE id = ?`
  ).run(
    finalStatus,
    processed,
    newCount,
    duplicateCount,
    failedSymbols,
    new Date().toISOString(),
    JSON.stringify(errorLog),
    runId
  );

  writeAuditLog(
    actor,
    'codal_sync_finished',
    `پایان همگام‌سازی کدال (#${runId}): وضعیت ${finalStatus}، جدید: ${newCount}، تکراری: ${duplicateCount}، خطادار: ${failedSymbols}`
  );
}

/**
 * Extract readable Persian text and structured rows from Codal's inline `var datasource = {...};` JS object
 * in addition to visible HTML tables and paragraphs.
 */
function flattenDatasourceJson(rawHtml: string): { text: string; parseWarning: string | null } {
  const match = rawHtml.match(/var\s+datasource\s*=\s*(\{[\s\S]*?\})\s*;/);
  if (!match) return { text: '', parseWarning: null };
  try {
    const parsed = JSON.parse(match[1]) as {
      sheets?: Array<{
        title_Fa?: string;
        tables?: Array<{
          title_Fa?: string;
          cells?: Array<{
            rowCode?: number;
            columnCode?: number;
            value?: string;
            address?: string;
          }>;
        }>;
      }>;
    };

    const lines: string[] = [];
    const sheets = Array.isArray(parsed.sheets) ? parsed.sheets : [];
    for (const sheet of sheets) {
      if (sheet.title_Fa) {
        lines.push(`=== ${normalizePersianText(sheet.title_Fa)} ===`);
      }
      const tables = Array.isArray(sheet.tables) ? sheet.tables : [];
      for (const tbl of tables) {
        if (tbl.title_Fa) {
          lines.push(`--- ${normalizePersianText(tbl.title_Fa)} ---`);
        }
        const cells = Array.isArray(tbl.cells) ? tbl.cells : [];
        const byRow = new Map<number, Array<{ col: number; val: string }>>();
        for (const c of cells) {
          const val = normalizePersianText(String(c.value ?? ''));
          if (!val) continue;
          const r = Number(c.rowCode ?? 0);
          const col = Number(c.columnCode ?? 0);
          if (!byRow.has(r)) byRow.set(r, []);
          byRow.get(r)!.push({ col, val });
        }
        const sortedRows = [...byRow.entries()].sort((a, b) => a[0] - b[0]);
        for (const [, rowCells] of sortedRows) {
          rowCells.sort((a, b) => a.col - b.col);
          lines.push(rowCells.map((x) => x.val).join(' | '));
        }
      }
    }
    return { text: lines.join('\n').trim(), parseWarning: null };
  } catch {
    return {
      text: '',
      parseWarning: 'ساختار جداول درون‌خطی (datasource) این صفحه کدال قابل تجزیه JSON نبود؛ از متن HTML استفاده شد.',
    };
  }
}

function extractReadableHtmlText(rawHtml: string): { text: string; parseWarning: string | null } {
  const { text: datasourceText, parseWarning } = flattenDatasourceJson(rawHtml);
  const $ = cheerio.load(rawHtml);
  $('script, style, noscript, iframe, svg').remove();

  const sections: string[] = [];

  // Extract visible tables with pipe delimiters
  $('table').each((_, tbl) => {
    const tableLines: string[] = [];
    $(tbl)
      .find('tr')
      .each((__, tr) => {
        const cols: string[] = [];
        $(tr)
          .find('th, td')
          .each((___, cell) => {
            const txt = normalizePersianText($(cell).text());
            if (txt) cols.push(txt);
          });
        if (cols.length > 0) {
          tableLines.push(cols.join(' | '));
        }
      });
    if (tableLines.length > 0) {
      sections.push(tableLines.join('\n'));
    }
  });

  // Also grab general body prose
  $('table').remove();
  const bodyProse = $('body')
    .text()
    .split(/\r?\n/)
    .map((line) => normalizePersianText(line))
    .filter((line) => line.length > 0)
    .join('\n');

  const combined = [bodyProse, ...sections, datasourceText]
    .filter((part) => part && part.trim().length > 0)
    .join('\n\n')
    .trim();

  return { text: combined, parseWarning };
}

export async function fetchAnnouncementContent(
  announcementId: number,
  actor = 'admin'
): Promise<{
  id: number;
  content_status: string;
  extracted_text: string | null;
  local_file_path: string | null;
  content_error: string | null;
}> {
  const row = db
    .prepare('SELECT * FROM codal_announcements WHERE id = ?')
    .get(announcementId) as
    | {
        id: number;
        tracing_no: string;
        codal_url: string;
        has_html: number;
        has_pdf: number;
        pdf_url: string | null;
      }
    | undefined;

  if (!row) {
    throw new Error('اطلاعیه کدال مورد نظر یافت نشد.');
  }

  const safeTracing = row.tracing_no.replace(/[^a-zA-Z0-9_-]/g, '');
  const targetDir = path.resolve(CODAL_FILES_DIR, safeTracing || String(row.id));
  if (!targetDir.startsWith(CODAL_FILES_DIR + path.sep)) {
    throw new Error('مسیر ذخیره‌سازی نامعتبر است.');
  }
  fs.mkdirSync(targetDir, { recursive: true });

  let extractedText = '';
  let localRelPath: string | null = null;
  const errors: string[] = [];

  try {
    // 1. Try HTML if available
    if (row.has_html && row.codal_url) {
      try {
        const res = await fetchCodalWithRetry(row.codal_url, {
          extraHeaders: { Accept: 'text/html,application/xhtml+xml,*/*' },
          retries: 2,
        });
        const html = res.buffer.toString('utf8');
        if (looksLikeWafChallenge(res.status, res.headers, html)) {
          throw new CodalFetchError({
            message: 'دریافت صفحه HTML توسط فایروال یا چالش امنیتی کدال مسدود شد.',
            category: 'waf_or_forbidden',
            httpStatus: res.status,
            sanitizedHeaders: res.headers,
            responseSnippet: sanitizeSnippet(html),
            rootCauseHintFa: buildGeoBlockHintFa(
              detectExecutionEnvironment(),
              Boolean(resolveCodalNetworkConfig().proxyUrl)
            ),
          });
        }
        const htmlFile = path.join(targetDir, 'announcement.html');
        fs.writeFileSync(htmlFile, html, 'utf8');
        localRelPath = path.relative(DATA_DIR, htmlFile).replace(/\\/g, '/');
        const extracted = extractReadableHtmlText(html);
        extractedText = extracted.text;
        if (extracted.parseWarning) {
          errors.push(extracted.parseWarning);
        }
      } catch (err) {
        if (err instanceof CodalFetchError) {
          errors.push(`${err.message} (${err.rootCauseHintFa})`);
        } else {
          errors.push(err instanceof Error ? err.message : 'خطا در دریافت HTML کدال');
        }
      }
    }

    // 2. If HTML yielded little/no text OR has_html is false, try PDF if available
    if (extractedText.replace(/\s+/g, '').length < 100 && row.has_pdf && row.pdf_url) {
      try {
        const res = await fetchCodalWithRetry(row.pdf_url, {
          extraHeaders: { Accept: 'application/pdf,*/*' },
          retries: 2,
        });
        const pdfBuf = res.buffer;
        const headerMagic = pdfBuf.subarray(0, 5).toString('ascii');
        const contentType = (res.headers['content-type'] || '').toLowerCase();
        const isLikelyPdf = headerMagic === '%PDF-' || contentType.includes('application/pdf');
        if (!isLikelyPdf) {
          const textPreview = pdfBuf.toString('utf8', 0, Math.min(pdfBuf.length, 2048));
          const isWaf = looksLikeWafChallenge(res.status, res.headers, textPreview);
          throw new CodalFetchError({
            message: isWaf
              ? 'دریافت فایل PDF توسط فایروال کدال مسدود شد (صفحه چالش به جای PDF بازگشت).'
              : `پاسخ دریافتی از نشانی PDF معتبر نبود (نوع محتوا: ${contentType || 'نامشخص'}).`,
            category: isWaf ? 'waf_or_forbidden' : 'malformed_response',
            httpStatus: res.status,
            sanitizedHeaders: res.headers,
            responseSnippet: sanitizeSnippet(textPreview),
            rootCauseHintFa: isWaf
              ? buildGeoBlockHintFa(
                  detectExecutionEnvironment(),
                  Boolean(resolveCodalNetworkConfig().proxyUrl)
                )
              : 'لینک PDF در سامانه کدال ممکن است منقضی یا نیازمند دریافت مستقیم از صفحه اطلاعیه باشد.',
          });
        }

        const pdfBytes = new Uint8Array(pdfBuf);
        const pdfFile = path.join(targetDir, 'announcement.pdf');
        fs.writeFileSync(pdfFile, pdfBuf);
        localRelPath = path.relative(DATA_DIR, pdfFile).replace(/\\/g, '/');

        try {
          const pdfResult = await extractText(pdfBytes, { mergePages: true });
          const pdfText = normalizePersianText(
            Array.isArray(pdfResult.text)
              ? pdfResult.text.join('\n')
              : String(pdfResult.text || '')
          );
          if (pdfText.length > extractedText.length) {
            extractedText = pdfText;
          }
        } catch (pdfErr) {
          // Scanned PDFs may fail text extraction; keep PDF locally so Gemini multimodal can read it
          errors.push(
            `فایل PDF ذخیره شد اما استخراج متن مستقیم ممکن نبود (احتمالاً اسکن‌شده): ${
              pdfErr instanceof Error ? pdfErr.message : 'خطای خواندن PDF'
            }`
          );
        }
      } catch (err) {
        if (err instanceof CodalFetchError) {
          errors.push(`${err.message} (${err.rootCauseHintFa})`);
        } else {
          errors.push(err instanceof Error ? err.message : 'خطا در دریافت PDF کدال');
        }
      }
    }

    if (!localRelPath && !extractedText) {
      const errText =
        errors.length > 0
          ? errors.join(' | ')
          : 'این اطلاعیه فاقد نسخه HTML یا PDF قابل دریافت در کدال است.';
      db.prepare(
        `UPDATE codal_announcements
         SET content_status = 'failed', content_error = ?
         WHERE id = ?`
      ).run(errText, row.id);
      return {
        id: row.id,
        content_status: 'failed',
        extracted_text: null,
        local_file_path: null,
        content_error: errText,
      };
    }

    const contentErr = errors.length > 0 ? errors.join(' | ') : null;
    db.prepare(
      `UPDATE codal_announcements
       SET content_status = 'fetched', extracted_text = ?, local_file_path = ?, content_error = ?
       WHERE id = ?`
    ).run(extractedText || '', localRelPath, contentErr, row.id);

    writeAuditLog(
      actor,
      'codal_content_fetched',
      `متن/فایل اطلاعیه کدال #${row.id} (شماره پیگیری ${row.tracing_no}) به صورت محلی کش شد.`
    );

    return {
      id: row.id,
      content_status: 'fetched',
      extracted_text: extractedText || '',
      local_file_path: localRelPath,
      content_error: contentErr,
    };
  } catch (err) {
    const errMsg =
      err instanceof CodalFetchError
        ? `${err.message} (${err.rootCauseHintFa})`
        : err instanceof Error
          ? err.message
          : 'خطای غیرمنتظره در دریافت محتوای اطلاعیه';
    db.prepare(
      `UPDATE codal_announcements SET content_status = 'failed', content_error = ? WHERE id = ?`
    ).run(errMsg, row.id);
    return {
      id: row.id,
      content_status: 'failed',
      extracted_text: null,
      local_file_path: localRelPath,
      content_error: errMsg,
    };
  }
}
