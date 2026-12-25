import fs from 'node:fs';
import path from 'node:path';
import dns from 'node:dns/promises';
import net from 'node:net';
import { GoogleGenAI } from '@google/genai';
import { DATA_DIR, db, getRawDbSetting, getSetting, writeAuditLog } from './db.ts';
import { fetchAnnouncementContent } from './codalService.ts';
import { cleanSmsForFeaturePhone } from './persian.ts';

const MAX_INPUT_CHARS = 120_000;
const ALLOWED_DEFAULT_GEMINI_MODEL = 'gemini-helium';
const AI_REQUEST_TIMEOUT_MS = 65_000;
const AI_TEST_TIMEOUT_MS = 20_000;

export type AiProviderType = 'gemini' | 'openai_compatible';

export type AiErrorCode =
  | 'ok'
  | 'config_error'
  | 'auth_error'
  | 'model_not_found'
  | 'rate_limit_or_quota'
  | 'geo_or_network_block'
  | 'bad_gateway_or_upstream'
  | 'parse_error'
  | 'unknown';

export interface AiRuntimeStatus {
  provider: AiProviderType;
  provider_label_fa: string;
  model_name: string;
  base_url: string | null;
  is_configured: boolean;
  gemini_env_key_configured: boolean;
  custom_env_key_configured: boolean;
  custom_env_base_url: string | null;
  custom_env_model: string | null;
}

export interface AiConfigOverrides {
  ai_provider?: string;
  ai_base_url?: string;
  ai_api_key?: string;
  ai_model?: string;
}

class AiServiceError extends Error {
  code: AiErrorCode;
  httpStatus: number | null;
  constructor(message: string, code: AiErrorCode, httpStatus: number | null = null) {
    super(message);
    this.name = 'AiServiceError';
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

const EXTRACTION_SYSTEM_INSTRUCTION = `شما یک سامانه دقیق استخراج و ساختاردهی واقعی اطلاعیه‌های رسمی بازار سرمایه ایران (کدال) و اطلاعیه‌های شرکتی برای «شرکت سرمایه‌گذاری توسعه خوزستان» هستید.

قوانین اکید و غیرقابل تخطی:
1. خروجی باید ۱۰۰ درصد به زبان فارسی طبیعی، رسمی، شفاف و قابل فهم برای عموم سهامداران باشد.
2. اکیداً بدون هرگونه تحلیل سرمایه‌گذاری، بدون توصیه خرید یا فروش، بدون قضاوت مثبت/منفی درباره بازار، بدون پیش‌بینی قیمت و بدون هرگونه گمانه‌زنی یا افزودن اطلاعات خارج از متن منبع.
3. نوع اطلاعیه را دقیقاً تشخیص دهید (مانند: «آگهی دعوت به مجمع عمومی»، «تصمیمات مجمع / تقسیم سود»، «افزایش سرمایه»، «گزارش فعالیت ماهانه»، «صورت‌های مالی»، «افشای اطلاعات بااهمیت»، «شفاف‌سازی»، «اطلاعیه داخلی شرکت»، «سایر»).
4. هیچ داده حیاتی را حذف نکنید! خلاصه‌سازی صرفاً با حذف جملات کلیشه‌ای و تکراری قانونی انجام شود و تمام اعداد، درصدها، مبالغ سود هر سهم (DPS)، سرمایه فعلی و جدید، محل تأمین افزایش سرمایه، تاریخ‌ها و ساعت‌های شمسی، نشانی دقیق برگزاری مجمع، دستور جلسه، مهلت‌ها و شرایط باید عیناً حفظ شوند.
5. واحدهای عددی (ریال، میلیون ریال، میلیارد ریال، درصد، سهم) و تاریخ‌های شمسی را عیناً مطابق منبع حفظ کنید.
6. برای فیلد sms_text_fa:
   - کاملاً متن ساده (Plain Text) باشد: بدون هیچ‌گونه علامت Markdown (مانند ** یا # یا * یا backtick)، بدون HTML و بدون ایموجی.
   - مناسب سهامداران مسن و نمایشگر گوشی‌های دکمه‌ای ساده: با نام شرکت/نماد و موضوع آغاز شود، حقایق حیاتی را خط به خط و خوانا بیاورد، لینک‌های طولانی را نیاورد مگر کاملاً ضروری باشد، و هیچ عدد، تاریخ، ساعت یا آدرس مهمی را صرفاً برای کوتاه‌تر شدن حذف نکند.
7. برای فیلد bale_text_fa:
   - پیام مرتب و رسمی برای انتشار در کانال بله: دارای عنوان مشخص (نام شرکت + نماد + نوع اطلاعیه)، تاریخ انتشار شمسی، فهرست مرتب حقایق کلیدی و لینک رسمی کدال در انتها (در صورت وجود).
8. اگر عددی در متن منبع ناخوانا، ناقص یا نیازمند بررسی فایل پیوست بود، آن را حدس نزنید و دقیقاً در آرایه warnings ذکر کنید.`;

const OPENAI_JSON_FORMAT_ADDENDUM = `

قالب خروجی الزامی:
خروجی شما باید صرفاً یک شیء JSON معتبر (بدون هیچ متن اضافه‌ای قبل یا بعد از JSON) با دقیقاً این کلیدها باشد:
{
  "announcement_type_fa": "دسته‌بندی فارسی اطلاعیه",
  "headline_fa": "تیتر واقعی، دقیق و بدون تحلیل به زبان فارسی",
  "key_facts": [{ "label": "عنوان شاخص/حقیقت", "value": "مقدار دقیق با واحد" }],
  "sms_text_fa": "متن پیامک ساده بدون Markdown و ایموجی مناسب گوشی دکمه‌ای",
  "bale_text_fa": "متن ساختاریافته آماده انتشار در کانال بله",
  "warnings": ["هشدارها یا موارد ناقص/ناخوانا در منبع اصلی"]
}`;

const SUMMARY_JSON_SCHEMA = {
  type: 'object',
  properties: {
    announcement_type_fa: {
      type: 'string',
      description: 'دسته‌بندی فارسی اطلاعیه',
    },
    headline_fa: {
      type: 'string',
      description: 'تیتر واقعی، دقیق و بدون تحلیل به زبان فارسی',
    },
    key_facts: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          label: { type: 'string' },
          value: { type: 'string' },
        },
        required: ['label', 'value'],
      },
      description: 'فهرست حقایق کلیدی استخراج‌شده با حفظ واحدها و تاریخ‌ها',
    },
    sms_text_fa: {
      type: 'string',
      description: 'متن پیامک ساده بدون Markdown و ایموجی مناسب گوشی دکمه‌ای',
    },
    bale_text_fa: {
      type: 'string',
      description: 'متن ساختاریافته آماده انتشار در کانال بله',
    },
    warnings: {
      type: 'array',
      items: { type: 'string' },
      description: 'هشدارها یا موارد ناقص/ناخوانا در منبع اصلی',
    },
  },
  required: [
    'announcement_type_fa',
    'headline_fa',
    'key_facts',
    'sms_text_fa',
    'bale_text_fa',
    'warnings',
  ],
};

function isPrivateOrReservedIp(ip: string): boolean {
  const normalized = ip.toLowerCase().replace(/^::ffff:/, '');
  if (net.isIPv4(normalized)) {
    const parts = normalized.split('.').map(Number);
    if (parts.length !== 4 || parts.some(Number.isNaN)) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true;
    return false;
  }
  if (net.isIPv6(normalized)) {
    if (
      normalized === '::' ||
      normalized === '::1' ||
      normalized.startsWith('fc') ||
      normalized.startsWith('fd') ||
      normalized.startsWith('fe8') ||
      normalized.startsWith('fe9') ||
      normalized.startsWith('fea') ||
      normalized.startsWith('feb')
    ) {
      return true;
    }
    return false;
  }
  return false;
}

export function validateAiBaseUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    throw new AiServiceError(
      'نشانی سرویس هوش مصنوعی (AI_BASE_URL) وارد نشده است.',
      'config_error'
    );
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new AiServiceError(
      'نشانی Base URL سرویس هوش مصنوعی معتبر نیست. مثال معتبر: https://ai.liara.ir/api/v1/...',
      'config_error'
    );
  }
  if (parsed.protocol !== 'https:') {
    throw new AiServiceError(
      'نشانی Base URL سرویس هوش مصنوعی باید با https:// آغاز شود.',
      'config_error'
    );
  }
  if (parsed.username || parsed.password) {
    throw new AiServiceError(
      'نشانی Base URL نباید شامل نام کاربری یا رمز عبور داخل URL باشد.',
      'config_error'
    );
  }
  const hostname = parsed.hostname.toLowerCase();
  if (
    !hostname ||
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal') ||
    hostname === 'metadata.google.internal' ||
    isPrivateOrReservedIp(hostname)
  ) {
    throw new AiServiceError(
      'نشانی Base URL نمی‌تواند به آدرس‌های داخلی یا محلی اشاره کند.',
      'config_error'
    );
  }
  return parsed.toString().replace(/\/+$/, '');
}

async function assertPublicHostResolution(urlStr: string): Promise<void> {
  const parsed = new URL(urlStr);
  const hostname = parsed.hostname.toLowerCase();
  if (net.isIP(hostname)) {
    if (isPrivateOrReservedIp(hostname)) {
      throw new AiServiceError(
        'دسترسی به آدرس‌های شبکه داخلی برای سرویس هوش مصنوعی مجاز نیست.',
        'config_error'
      );
    }
    return;
  }
  let records: Array<{ address: string }>;
  try {
    records = await dns.lookup(hostname, { all: true });
  } catch {
    throw new AiServiceError(
      `نام دامنه سرویس هوش مصنوعی (${hostname}) قابل ترجمه (DNS) نیست. نشانی Base URL و اتصال شبکه سرور را بررسی کنید.`,
      'geo_or_network_block'
    );
  }
  if (records.length === 0 || records.some((r) => isPrivateOrReservedIp(r.address))) {
    throw new AiServiceError(
      'دامنه سرویس هوش مصنوعی به یک آدرس شبکه خصوصی یا غیرمجاز اشاره می‌کند.',
      'config_error'
    );
  }
}

function buildChatCompletionsUrl(baseUrl: string): string {
  const clean = baseUrl.replace(/\/+$/, '');
  if (/\/chat\/completions$/i.test(clean)) {
    return clean;
  }
  return `${clean}/chat/completions`;
}

function normalizeProvider(raw: string): AiProviderType | null {
  const v = raw.trim().toLowerCase();
  if (v === 'gemini' || v === 'google') return 'gemini';
  if (
    v === 'openai_compatible' ||
    v === 'openai-compatible' ||
    v === 'openai' ||
    v === 'liara' ||
    v === 'liara_ai' ||
    v === 'proxy' ||
    v === 'custom'
  ) {
    return 'openai_compatible';
  }
  return null;
}

function hasValidGeminiEnvKey(): boolean {
  const key = (process.env.GEMINI_API_KEY || '').trim();
  return Boolean(key && key !== 'MY_GEMINI_API_KEY');
}

interface ResolvedAiConfig {
  provider: AiProviderType;
  modelName: string;
  baseUrl: string | null;
  apiKey: string;
}

function resolveAiConfig(overrides?: AiConfigOverrides): ResolvedAiConfig {
  const overrideProvider =
    overrides?.ai_provider !== undefined ? normalizeProvider(overrides.ai_provider) : null;
  const dbProvider = normalizeProvider(getRawDbSetting('ai_provider'));
  const envProvider = normalizeProvider(process.env.AI_PROVIDER || '');

  const overrideBaseUrl =
    overrides?.ai_base_url !== undefined ? overrides.ai_base_url.trim() : null;
  const effectiveBaseUrl =
    overrideBaseUrl !== null ? overrideBaseUrl : getSetting('ai_base_url').trim();

  const overrideApiKeyRaw =
    overrides?.ai_api_key !== undefined ? overrides.ai_api_key.trim() : null;
  const effectiveCustomApiKey =
    overrideApiKeyRaw !== null && !overrideApiKeyRaw.includes('•')
      ? overrideApiKeyRaw
      : getSetting('ai_api_key').trim();

  let provider: AiProviderType;
  if (overrideProvider) {
    provider = overrideProvider;
  } else if (dbProvider) {
    provider = dbProvider;
  } else if (envProvider) {
    provider = envProvider;
  } else if (effectiveBaseUrl && (effectiveCustomApiKey || !hasValidGeminiEnvKey())) {
    provider = 'openai_compatible';
  } else {
    provider = 'gemini';
  }

  const overrideModel =
    overrides?.ai_model !== undefined ? overrides.ai_model.trim() : null;
  const dbModel = getRawDbSetting('ai_model').trim();
  const envAiModel = (process.env.AI_MODEL || '').trim();
  const envGeminiModel = (process.env.GEMINI_MODEL || '').trim();

  let modelName = '';
  if (overrideModel !== null && overrideModel.length > 0) {
    modelName = overrideModel;
  } else if (
    provider === 'openai_compatible' &&
    dbModel === ALLOWED_DEFAULT_GEMINI_MODEL &&
    envAiModel.length > 0
  ) {
    // Avoid legacy seeded Gemini default overriding an explicit AI_MODEL env var on OpenAI-compatible gateways
    modelName = envAiModel;
  } else if (dbModel.length > 0) {
    modelName = dbModel;
  } else if (envAiModel.length > 0) {
    modelName = envAiModel;
  } else if (envGeminiModel.length > 0) {
    modelName = envGeminiModel;
  } else if (provider === 'gemini') {
    modelName = ALLOWED_DEFAULT_GEMINI_MODEL;
  }

  const apiKey =
    provider === 'gemini'
      ? (process.env.GEMINI_API_KEY || '').trim()
      : effectiveCustomApiKey;

  return {
    provider,
    modelName,
    baseUrl: provider === 'openai_compatible' ? effectiveBaseUrl || null : null,
    apiKey,
  };
}

export function getAiRuntimeStatus(): AiRuntimeStatus {
  const cfg = resolveAiConfig();
  const geminiEnvOk = hasValidGeminiEnvKey();
  const customEnvKey = (process.env.AI_API_KEY || '').trim();
  const customEnvBaseUrl = (process.env.AI_BASE_URL || '').trim() || null;
  const customEnvModel = (process.env.AI_MODEL || process.env.GEMINI_MODEL || '').trim() || null;

  const isConfigured =
    cfg.provider === 'gemini'
      ? geminiEnvOk
      : Boolean(cfg.baseUrl && cfg.apiKey && cfg.modelName);

  return {
    provider: cfg.provider,
    provider_label_fa:
      cfg.provider === 'gemini'
        ? 'Google Gemini (مستقیم)'
        : 'سرویس سازگار با OpenAI / لیارا AI',
    model_name: cfg.modelName || (cfg.provider === 'gemini' ? ALLOWED_DEFAULT_GEMINI_MODEL : ''),
    base_url: cfg.baseUrl,
    is_configured: isConfigured,
    gemini_env_key_configured: geminiEnvOk,
    custom_env_key_configured: Boolean(customEnvKey),
    custom_env_base_url: customEnvBaseUrl,
    custom_env_model: customEnvModel,
  };
}

export function isAiConfigured(): boolean {
  return getAiRuntimeStatus().is_configured;
}

function stripHtmlAndTruncate(raw: string, maxLen = 220): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (/<(!doctype|html|head|body|title)\b/i.test(trimmed)) {
    return '';
  }
  return trimmed.replace(/\s+/g, ' ').slice(0, maxLen);
}

function extractStatusCodeFromError(err: unknown): number | null {
  if (err instanceof AiServiceError) return err.httpStatus;
  if (err && typeof err === 'object') {
    const e = err as Record<string, unknown>;
    const candidate = e.status ?? e.statusCode ?? e.code;
    if (typeof candidate === 'number' && candidate >= 100 && candidate <= 599) {
      return candidate;
    }
  }
  const msg = err instanceof Error ? err.message : String(err);
  const match = msg.match(/\b(400|401|403|404|429|500|502|503|504)\b/);
  return match ? Number(match[1]) : null;
}

function classifyAiError(
  err: unknown,
  context: { provider: AiProviderType; modelName: string }
): { code: AiErrorCode; message_fa: string; http_status: number | null } {
  if (err instanceof AiServiceError) {
    return {
      code: err.code,
      message_fa: err.message,
      http_status: err.httpStatus,
    };
  }

  const raw = err instanceof Error ? err.message : String(err);
  const status = extractStatusCodeFromError(err);
  const safeSnippet = stripHtmlAndTruncate(raw);

  // 1. Geo-block / Region restriction (must check BEFORE 403 auth because Google/OpenAI return 403/400 for geo-blocks)
  if (
    /user location is not supported|country,\s*region,\s*or territory not supported|region not supported|not available in your country|FAILED_PRECONDITION|unsupported_country_region_territory/i.test(
      raw
    )
  ) {
    return {
      code: 'geo_or_network_block',
      http_status: status,
      message_fa:
        context.provider === 'gemini'
          ? 'دسترسی مستقیم به سرویس Google Gemini از موقعیت جغرافیایی (IP) این سرور محدود شده است (Geo-Block). در سرورهای داخل ایران (مانند لیارا)، ارائه‌دهنده هوش مصنوعی را روی «سرویس سازگار با OpenAI / لیارا AI» قرار داده و Base URL، کلید API و نام مدل را تنظیم کنید.'
          : 'دسترسی به سرویس هوش مصنوعی از موقعیت جغرافیایی (IP) این سرور محدود شده است (Geo-Block). از یک Endpoint یا سرویس‌دهنده بدون محدودیت منطقه‌ای (مانند لیارا AI) استفاده کنید.',
    };
  }

  // 2. Network / DNS / TLS / Timeout failures
  if (
    /fetch failed|ECONNREFUSED|ENOTFOUND|ETIMEDOUT|ECONNRESET|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH|socket hang up|AbortError|TimeoutError|aborted due to timeout|UND_ERR_|CERT_|SSL|TLS/i.test(
      raw
    )
  ) {
    return {
      code: 'geo_or_network_block',
      http_status: status,
      message_fa:
        'ارتباط شبکه‌ای با سرور هوش مصنوعی برقرار نشد یا زمان درخواست به پایان رسید (Timeout / Network Block). نشانی Base URL، دسترسی اینترنت خروجی سرور یا محدودیت جغرافیایی/فایروال را بررسی کنید.',
    };
  }

  // 3. 429 Quota / Rate limit
  if (
    status === 429 ||
    /RESOURCE_EXHAUSTED|insufficient_quota|rate_limit|too many requests|quota exceeded/i.test(raw)
  ) {
    return {
      code: 'rate_limit_or_quota',
      http_status: status ?? 429,
      message_fa:
        'سقف مجاز درخواست‌ها یا اعتبار سرویس هوش مصنوعی تکمیل شده است (خطای ۴۲۹ — Rate Limit / Quota). لطفاً اعتبار/سهمیه حساب را بررسی کنید یا دقایقی دیگر مجدداً تلاش نمایید.',
    };
  }

  // 4. 404 Model or Endpoint Not Found
  if (
    status === 404 ||
    /NOT_FOUND|model_not_found|does not exist|is not found for API version|no such model/i.test(raw)
  ) {
    return {
      code: 'model_not_found',
      http_status: status ?? 404,
      message_fa:
        context.provider === 'gemini'
          ? `مدل انتخاب‌شده («${context.modelName || 'نامشخص'}») در سرویس Gemini یافت نشد (خطای ۴۰۴). لطفاً نام مدل را بررسی کرده یا روی gemini-helium تنظیم کنید.`
          : `مدل یا نشانی Endpoint انتخاب‌شده («${context.modelName || 'نامشخص'}») یافت نشد (خطای ۴۰۴). نام دقیق مدل و نشانی Base URL ارائه‌دهنده را بررسی کنید.`,
    };
  }

  // 5. 401 / 403 Authentication / Authorization
  if (
    status === 401 ||
    status === 403 ||
    /API_KEY_INVALID|PERMISSION_DENIED|invalid_api_key|incorrect api key|unauthorized|authentication failed|invalid x-api-key|invalid token/i.test(
      raw
    )
  ) {
    return {
      code: 'auth_error',
      http_status: status ?? 401,
      message_fa:
        context.provider === 'gemini'
          ? 'احراز هویت با سرویس Gemini ناموفق بود (خطای ۴۰۱/۴۰۳). مقدار GEMINI_API_KEY در متغیرهای محیطی سرور نامعتبر است یا مجوز لازم را ندارد.'
          : 'احراز هویت با سرویس هوش مصنوعی ناموفق بود (خطای ۴۰۱/۴۰۳). کلید API واردشده (AI_API_KEY) نامعتبر است، منقضی شده یا دسترسی به این مدل را ندارد.',
    };
  }

  // 6. 500 / 502 / 503 / 504 Upstream / HTML Gateway Errors
  if (
    (status !== null && status >= 500) ||
    /<(!doctype|html|head|body)\b/i.test(raw) ||
    /bad gateway|service unavailable|gateway timeout/i.test(raw)
  ) {
    return {
      code: 'bad_gateway_or_upstream',
      http_status: status ?? 502,
      message_fa: `سرویس‌دهنده هوش مصنوعی موقتاً خطای درگاه یا سرور (${status ? `HTTP ${status}` : '۵۰۲/۵۰۳'}) بازگرداند. لطفاً چند لحظه دیگر مجدداً تلاش کنید.`,
    };
  }

  // 7. JSON parse failure
  if (err instanceof SyntaxError || /Unexpected token|JSON\.parse/i.test(raw)) {
    return {
      code: 'parse_error',
      http_status: status,
      message_fa:
        'پاسخ دریافتی از مدل هوش مصنوعی ساختار JSON معتبر نداشت. لطفاً مدل دیگری انتخاب کنید یا مجدداً تلاش نمایید.',
    };
  }

  return {
    code: 'unknown',
    http_status: status,
    message_fa: safeSnippet
      ? `خطا در ارتباط با موتور هوش مصنوعی${status ? ` (کد ${status})` : ''}: ${safeSnippet}`
      : `خطای غیرمنتظره در ارتباط با موتور هوش مصنوعی${status ? ` (کد ${status})` : ''}.`,
  };
}

function assertProviderReady(cfg: ResolvedAiConfig): {
  provider: AiProviderType;
  modelName: string;
  baseUrl: string | null;
  apiKey: string;
} {
  if (cfg.provider === 'gemini') {
    if (!cfg.apiKey || cfg.apiKey === 'MY_GEMINI_API_KEY') {
      throw new AiServiceError(
        'کلید هوش مصنوعی (GEMINI_API_KEY) روی سرور پیکربندی نشده است. لطفاً GEMINI_API_KEY را در متغیرهای محیطی سرور تنظیم کنید یا ارائه‌دهنده را به «سرویس سازگار با OpenAI / لیارا AI» تغییر دهید.',
        'config_error'
      );
    }
    return {
      provider: 'gemini',
      modelName: cfg.modelName || ALLOWED_DEFAULT_GEMINI_MODEL,
      baseUrl: null,
      apiKey: cfg.apiKey,
    };
  }

  if (!cfg.baseUrl) {
    throw new AiServiceError(
      'نشانی Base URL سرویس هوش مصنوعی (AI_BASE_URL) تنظیم نشده است. آن را در تنظیمات یا متغیرهای محیطی سرور وارد کنید.',
      'config_error'
    );
  }
  const validatedBaseUrl = validateAiBaseUrl(cfg.baseUrl);

  if (!cfg.apiKey) {
    throw new AiServiceError(
      'کلید دسترسی سرویس هوش مصنوعی (AI_API_KEY) تنظیم نشده است. آن را در تنظیمات یا متغیرهای محیطی سرور وارد کنید.',
      'config_error'
    );
  }
  if (!cfg.modelName) {
    throw new AiServiceError(
      'نام مدل هوش مصنوعی (AI_MODEL) مشخص نشده است. نام دقیق مدل ارائه‌دهنده را در تنظیمات یا متغیرهای محیطی وارد کنید.',
      'config_error'
    );
  }

  return {
    provider: 'openai_compatible',
    modelName: cfg.modelName,
    baseUrl: validatedBaseUrl,
    apiKey: cfg.apiKey,
  };
}

function extractOpenAiErrorDetail(bodyText: string): string {
  const trimmed = bodyText.trim();
  if (!trimmed) return '';
  if (/<(!doctype|html|head|body)\b/i.test(trimmed)) {
    return trimmed;
  }
  try {
    const parsed = JSON.parse(trimmed) as {
      error?: { message?: string; code?: string; type?: string } | string;
      message?: string;
      detail?: string;
    };
    if (typeof parsed.error === 'string') return parsed.error;
    if (parsed.error && typeof parsed.error === 'object') {
      return [parsed.error.code, parsed.error.type, parsed.error.message]
        .filter(Boolean)
        .join(' - ');
    }
    if (parsed.message) return parsed.message;
    if (parsed.detail) return parsed.detail;
  } catch {
    // Plain text response
  }
  return trimmed.slice(0, 300);
}

function extractOpenAiMessageText(payload: Record<string, unknown>): string {
  const choices = payload.choices as Array<{
    message?: { content?: unknown };
    text?: string;
  }> | undefined;
  const first = choices?.[0];
  if (!first) return '';
  if (typeof first.text === 'string') return first.text;
  const content = first.message?.content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === 'string') return part;
        if (part && typeof part === 'object' && 'text' in part) {
          return String((part as { text?: unknown }).text || '');
        }
        return '';
      })
      .join('');
  }
  return '';
}

async function callOpenAiCompatible(params: {
  baseUrl: string;
  apiKey: string;
  modelName: string;
  systemInstruction: string;
  userPrompt: string;
  expectJson: boolean;
  timeoutMs: number;
}): Promise<{
  text: string;
  promptTokens: number | null;
  outputTokens: number | null;
}> {
  const endpointUrl = buildChatCompletionsUrl(params.baseUrl);
  await assertPublicHostResolution(endpointUrl);

  const execute = async (useResponseFormat: boolean) => {
    const bodyPayload: Record<string, unknown> = {
      model: params.modelName,
      messages: [
        {
          role: 'system',
          content: params.expectJson
            ? `${params.systemInstruction}${OPENAI_JSON_FORMAT_ADDENDUM}`
            : params.systemInstruction,
        },
        {
          role: 'user',
          content: params.userPrompt,
        },
      ],
    };
    if (params.expectJson && useResponseFormat) {
      bodyPayload.response_format = { type: 'json_object' };
    }

    const res = await fetch(endpointUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${params.apiKey}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(bodyPayload),
      signal: AbortSignal.timeout(params.timeoutMs),
    });

    const rawText = await res.text();
    return { res, rawText };
  };

  let { res, rawText } = await execute(params.expectJson);

  // Some OpenAI-compatible gateways/models return 400 when response_format is supplied
  if (
    !res.ok &&
    res.status === 400 &&
    params.expectJson &&
    /response_format|json_object|not supported/i.test(rawText)
  ) {
    ({ res, rawText } = await execute(false));
  }

  if (!res.ok) {
    const detail = extractOpenAiErrorDetail(rawText);
    const err = new Error(detail || `HTTP ${res.status}`) as Error & { status?: number };
    err.status = res.status;
    throw err;
  }

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(rawText) as Record<string, unknown>;
  } catch {
    if (/<(!doctype|html|head|body)\b/i.test(rawText)) {
      throw new AiServiceError(
        'سرویس‌دهنده هوش مصنوعی به‌جای JSON یک صفحه HTML بازگرداند. نشانی Base URL را بررسی کنید (معمولاً باید به /v1 یا /chat/completions ختم شود).',
        'bad_gateway_or_upstream',
        res.status
      );
    }
    throw new AiServiceError(
      'پاسخ دریافتی از Endpoint هوش مصنوعی فرمت JSON معتبر نداشت.',
      'parse_error',
      res.status
    );
  }

  const text = extractOpenAiMessageText(parsed);
  const usage = parsed.usage as
    | { prompt_tokens?: number; completion_tokens?: number }
    | undefined;

  return {
    text,
    promptTokens: typeof usage?.prompt_tokens === 'number' ? usage.prompt_tokens : null,
    outputTokens: typeof usage?.completion_tokens === 'number' ? usage.completion_tokens : null,
  };
}

async function callGeminiDirect(params: {
  apiKey: string;
  modelName: string;
  systemInstruction: string;
  promptText: string;
  pdfBase64?: string | null;
  expectJson: boolean;
}): Promise<{
  text: string;
  promptTokens: number | null;
  outputTokens: number | null;
}> {
  const ai = new GoogleGenAI({
    apiKey: params.apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });

  const interaction = await ai.interactions.create({
    model: params.modelName,
    system_instruction: params.systemInstruction,
    input: params.pdfBase64
      ? [
          {
            type: 'document',
            mime_type: 'application/pdf',
            data: params.pdfBase64,
          },
          {
            type: 'text',
            text: params.promptText,
          },
        ]
      : params.promptText,
    ...(params.expectJson
      ? {
          response_format: {
            type: 'text' as const,
            mime_type: 'application/json' as const,
            schema: SUMMARY_JSON_SCHEMA,
          },
        }
      : {}),
    store: false,
  });

  const usage = (
    interaction as unknown as {
      usage?: { total_input_tokens?: number; total_output_tokens?: number };
    }
  ).usage;

  return {
    text: interaction.output_text || '',
    promptTokens: usage?.total_input_tokens ?? null,
    outputTokens: usage?.total_output_tokens ?? null,
  };
}

export interface SummaryRecord {
  id: number;
  source_type: 'codal' | 'internal';
  source_id: number;
  version: number;
  is_latest: boolean;
  announcement_type_fa: string;
  headline_fa: string;
  key_facts: Array<{ label: string; value: string }>;
  sms_text_fa: string;
  bale_text_fa: string;
  warnings: string[];
  edited_sms_text_fa: string | null;
  edited_bale_text_fa: string | null;
  model_name: string;
  input_mode: 'text' | 'pdf_multimodal';
  prompt_tokens: number | null;
  output_tokens: number | null;
  status: 'generated' | 'failed';
  error_message: string | null;
  created_at: string;
  updated_at: string;
}

export function serializeSummaryRow(row: Record<string, unknown>): SummaryRecord {
  let keyFacts: Array<{ label: string; value: string }> = [];
  let warnings: string[] = [];
  try {
    keyFacts = JSON.parse(String(row.key_facts_json || '[]'));
  } catch {
    keyFacts = [];
  }
  try {
    warnings = JSON.parse(String(row.warnings_json || '[]'));
  } catch {
    warnings = [];
  }
  return {
    id: Number(row.id),
    source_type: row.source_type as 'codal' | 'internal',
    source_id: Number(row.source_id),
    version: Number(row.version),
    is_latest: Boolean(row.is_latest),
    announcement_type_fa: String(row.announcement_type_fa || ''),
    headline_fa: String(row.headline_fa || ''),
    key_facts: Array.isArray(keyFacts) ? keyFacts : [],
    sms_text_fa: String(row.sms_text_fa || ''),
    bale_text_fa: String(row.bale_text_fa || ''),
    warnings: Array.isArray(warnings) ? warnings : [],
    edited_sms_text_fa: row.edited_sms_text_fa ? String(row.edited_sms_text_fa) : null,
    edited_bale_text_fa: row.edited_bale_text_fa ? String(row.edited_bale_text_fa) : null,
    model_name: String(row.model_name || ''),
    input_mode: (row.input_mode as 'text' | 'pdf_multimodal') || 'text',
    prompt_tokens:
      row.prompt_tokens !== null && row.prompt_tokens !== undefined
        ? Number(row.prompt_tokens)
        : null,
    output_tokens:
      row.output_tokens !== null && row.output_tokens !== undefined
        ? Number(row.output_tokens)
        : null,
    status: (row.status as 'generated' | 'failed') || 'generated',
    error_message: row.error_message ? String(row.error_message) : null,
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
  };
}

export function getSummariesForSource(
  sourceType: 'codal' | 'internal',
  sourceId: number
): { latest: SummaryRecord | null; versions: SummaryRecord[] } {
  const rows = db
    .prepare(
      `SELECT * FROM announcement_summaries
       WHERE source_type = ? AND source_id = ?
       ORDER BY version DESC, id DESC`
    )
    .all(sourceType, sourceId) as unknown as Array<Record<string, unknown>>;

  const versions = rows.map(serializeSummaryRow);
  const latest = versions.find((v) => v.is_latest) || versions[0] || null;
  return { latest, versions };
}

function getNextSummaryVersion(sourceType: 'codal' | 'internal', sourceId: number): number {
  const row = db
    .prepare(
      'SELECT COALESCE(MAX(version), 0) as max_ver FROM announcement_summaries WHERE source_type = ? AND source_id = ?'
    )
    .get(sourceType, sourceId) as { max_ver: number };
  return Number(row.max_ver) + 1;
}

function saveSummaryRow(params: {
  source_type: 'codal' | 'internal';
  source_id: number;
  announcement_type_fa: string;
  headline_fa: string;
  key_facts: Array<{ label: string; value: string }>;
  sms_text_fa: string;
  bale_text_fa: string;
  warnings: string[];
  model_name: string;
  input_mode: 'text' | 'pdf_multimodal';
  prompt_tokens: number | null;
  output_tokens: number | null;
  status: 'generated' | 'failed';
  error_message: string | null;
}): SummaryRecord {
  const now = new Date().toISOString();
  const nextVersion = getNextSummaryVersion(params.source_type, params.source_id);

  db.prepare(
    'UPDATE announcement_summaries SET is_latest = 0 WHERE source_type = ? AND source_id = ?'
  ).run(params.source_type, params.source_id);

  const info = db
    .prepare(
      `INSERT INTO announcement_summaries (
        source_type, source_id, version, is_latest, announcement_type_fa, headline_fa,
        key_facts_json, sms_text_fa, bale_text_fa, warnings_json,
        model_name, input_mode, prompt_tokens, output_tokens, status, error_message,
        created_at, updated_at
      ) VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      params.source_type,
      params.source_id,
      nextVersion,
      params.announcement_type_fa,
      params.headline_fa,
      JSON.stringify(params.key_facts),
      params.sms_text_fa,
      params.bale_text_fa,
      JSON.stringify(params.warnings),
      params.model_name,
      params.input_mode,
      params.prompt_tokens,
      params.output_tokens,
      params.status,
      params.error_message,
      now,
      now
    );

  const created = db
    .prepare('SELECT * FROM announcement_summaries WHERE id = ?')
    .get(Number(info.lastInsertRowid)) as unknown as Record<string, unknown>;
  return serializeSummaryRow(created);
}

interface ParsedAiSummary {
  announcement_type_fa: string;
  headline_fa: string;
  key_facts: Array<{ label: string; value: string }>;
  sms_text_fa: string;
  bale_text_fa: string;
  warnings: string[];
}

function parseJsonResponse(rawText: string): ParsedAiSummary {
  let cleaned = rawText
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  if (!cleaned.startsWith('{')) {
    const firstBrace = cleaned.indexOf('{');
    const lastBrace = cleaned.lastIndexOf('}');
    if (firstBrace !== -1 && lastBrace > firstBrace) {
      cleaned = cleaned.slice(firstBrace, lastBrace + 1);
    }
  }

  const obj = JSON.parse(cleaned) as Partial<ParsedAiSummary>;
  return {
    announcement_type_fa: String(obj.announcement_type_fa || 'سایر'),
    headline_fa: String(obj.headline_fa || ''),
    key_facts: Array.isArray(obj.key_facts)
      ? obj.key_facts.map((f) => ({
          label: String(f?.label || ''),
          value: String(f?.value || ''),
        }))
      : [],
    sms_text_fa: cleanSmsForFeaturePhone(String(obj.sms_text_fa || '')),
    bale_text_fa: String(obj.bale_text_fa || ''),
    warnings: Array.isArray(obj.warnings) ? obj.warnings.map((w) => String(w)) : [],
  };
}

export async function summarizeCodalAnnouncement(
  announcementId: number,
  forceRegenerate = false,
  actor = 'admin'
): Promise<SummaryRecord> {
  const existing = getSummariesForSource('codal', announcementId).latest;
  if (!forceRegenerate && existing && existing.status === 'generated') {
    return existing;
  }

  let row = db
    .prepare('SELECT * FROM codal_announcements WHERE id = ?')
    .get(announcementId) as
    | {
        id: number;
        tracing_no: string;
        symbol: string;
        company_name_fa: string;
        title: string;
        letter_code: string | null;
        publish_date_jalali: string;
        codal_url: string;
        content_status: string;
        extracted_text: string | null;
        local_file_path: string | null;
        summary_status: string;
      }
    | undefined;

  if (!row) {
    throw new Error('اطلاعیه کدال مورد نظر یافت نشد.');
  }

  // Ensure local content is ready before AI summarization
  if (row.content_status !== 'fetched') {
    await fetchAnnouncementContent(announcementId, actor);
    row = db
      .prepare('SELECT * FROM codal_announcements WHERE id = ?')
      .get(announcementId) as typeof row;
    if (!row) throw new Error('اطلاعیه کدال یافت نشد.');
  }

  const cfg = assertProviderReady(resolveAiConfig());
  const extraWarnings: string[] = [];
  let textContent = (row.extracted_text || '').trim();
  let inputMode: 'text' | 'pdf_multimodal' = 'text';
  let pdfBase64: string | null = null;

  // Check for scanned PDF multimodal fallback (supported directly by Gemini Interactions API)
  const nonWsLen = textContent.replace(/\s+/g, '').length;
  if (nonWsLen < 120 && row.local_file_path && row.local_file_path.toLowerCase().endsWith('.pdf')) {
    if (cfg.provider === 'gemini') {
      const absPdfPath = path.resolve(DATA_DIR, row.local_file_path);
      if (absPdfPath.startsWith(DATA_DIR + path.sep) && fs.existsSync(absPdfPath)) {
        const stats = fs.statSync(absPdfPath);
        if (stats.size <= 15 * 1024 * 1024) {
          pdfBase64 = fs.readFileSync(absPdfPath).toString('base64');
          inputMode = 'pdf_multimodal';
        } else {
          extraWarnings.push(
            'حجم فایل PDF بیش از ۱۵ مگابایت است و ارسال چندرسانه‌ای مستقیم آن انجام نشد.'
          );
        }
      }
    } else {
      extraWarnings.push(
        'متن قابل استخراج فایل PDF بسیار کم (احتمالاً اسکن‌شده) است؛ پردازش چندرسانه‌ای مستقیم PDF در حالت سرویس سازگار با OpenAI پشتیبانی نمی‌شود. لطفاً فایل اصلی کدال را بررسی کنید.'
      );
    }
  }

  if (textContent.length > MAX_INPUT_CHARS) {
    textContent = textContent.slice(0, MAX_INPUT_CHARS);
    extraWarnings.push(
      `متن استخراج‌شده بیش از ${MAX_INPUT_CHARS.toLocaleString('fa-IR')} کاراکتر بود و برای پردازش کوتاه شد؛ لطفاً جداول انتهایی منبع اصلی را نیز بررسی کنید.`
    );
  }

  const metadataHeader = [
    `نماد: ${row.symbol || 'نامشخص'}`,
    `نام شرکت: ${row.company_name_fa || 'نامشخص'}`,
    `عنوان اطلاعیه در کدال: ${row.title}`,
    `کد اطلاعیه: ${row.letter_code || 'ندارد'}`,
    `شماره پیگیری کدال: ${row.tracing_no}`,
    `تاریخ انتشار (شمسی): ${row.publish_date_jalali}`,
    `لینک رسمی کدال: ${row.codal_url}`,
  ].join('\n');

  const promptText =
    inputMode === 'pdf_multimodal'
      ? `اطلاعات پایه اطلاعیه کدال:\n${metadataHeader}\n\nفایل PDF پیوست این اطلاعیه ضمیمه شده است. تمام حقایق، جداول، اعداد، تاریخ‌ها، آدرس‌ها و شرایط را دقیقاً از فایل بخوانید و بدون هرگونه تحلیل سرمایه‌گذاری ساختاردهی کنید.`
      : `اطلاعات پایه اطلاعیه کدال:\n${metadataHeader}\n\nمتن کامل استخراج‌شده از کدال:\n${
          textContent ||
          '(متن کامل در دسترس نبود؛ صرفاً بر اساس اطلاعات پایه اطلاعیه خلاصه واقعی بدهید و در warnings عدم دسترسی به متن کامل را ذکر کنید.)'
        }`;

  try {
    const result =
      cfg.provider === 'gemini'
        ? await callGeminiDirect({
            apiKey: cfg.apiKey,
            modelName: cfg.modelName,
            systemInstruction: EXTRACTION_SYSTEM_INSTRUCTION,
            promptText,
            pdfBase64,
            expectJson: true,
          })
        : await callOpenAiCompatible({
            baseUrl: cfg.baseUrl!,
            apiKey: cfg.apiKey,
            modelName: cfg.modelName,
            systemInstruction: EXTRACTION_SYSTEM_INSTRUCTION,
            userPrompt: promptText,
            expectJson: true,
            timeoutMs: AI_REQUEST_TIMEOUT_MS,
          });

    if (!result.text.trim()) {
      throw new AiServiceError('پاسخ خالی از سرویس هوش مصنوعی دریافت شد.', 'parse_error');
    }

    const parsed = parseJsonResponse(result.text);

    const saved = saveSummaryRow({
      source_type: 'codal',
      source_id: announcementId,
      announcement_type_fa: parsed.announcement_type_fa,
      headline_fa: parsed.headline_fa || row.title,
      key_facts: parsed.key_facts,
      sms_text_fa: parsed.sms_text_fa,
      bale_text_fa: parsed.bale_text_fa,
      warnings: [...extraWarnings, ...parsed.warnings],
      model_name: cfg.modelName,
      input_mode: inputMode,
      prompt_tokens: result.promptTokens,
      output_tokens: result.outputTokens,
      status: 'generated',
      error_message: null,
    });

    if (row.summary_status !== 'approved' && row.summary_status !== 'sent') {
      db.prepare("UPDATE codal_announcements SET summary_status = 'ready' WHERE id = ?").run(
        announcementId
      );
    }

    writeAuditLog(
      actor,
      'ai_codal_summarized',
      `خلاصه‌سازی هوشمند اطلاعیه کدال #${announcementId} (${row.symbol}) با مدل ${cfg.modelName} (${cfg.provider}) انجام شد.`
    );

    return saved;
  } catch (err) {
    const classified = classifyAiError(err, {
      provider: cfg.provider,
      modelName: cfg.modelName,
    });
    saveSummaryRow({
      source_type: 'codal',
      source_id: announcementId,
      announcement_type_fa: 'خطا در پردازش',
      headline_fa: row.title,
      key_facts: [],
      sms_text_fa: '',
      bale_text_fa: '',
      warnings: [],
      model_name: cfg.modelName,
      input_mode: inputMode,
      prompt_tokens: null,
      output_tokens: null,
      status: 'failed',
      error_message: classified.message_fa,
    });
    writeAuditLog(
      actor,
      'ai_codal_failed',
      `خطا در خلاصه‌سازی اطلاعیه کدال #${announcementId} [${classified.code}]: ${classified.message_fa}`
    );
    throw new AiServiceError(classified.message_fa, classified.code, classified.http_status);
  }
}

export async function formatInternalAnnouncement(
  internalId: number,
  forceRegenerate = true,
  actor = 'admin'
): Promise<SummaryRecord> {
  const existing = getSummariesForSource('internal', internalId).latest;
  if (!forceRegenerate && existing && existing.status === 'generated') {
    return existing;
  }

  const row = db
    .prepare('SELECT * FROM internal_announcements WHERE id = ?')
    .get(internalId) as
    | {
        id: number;
        title: string;
        body_fa: string;
        target_group: string;
        status: string;
      }
    | undefined;

  if (!row) {
    throw new Error('اطلاعیه داخلی مورد نظر یافت نشد.');
  }

  const groupLabel =
    row.target_group === 'shareholders'
      ? 'سهامداران'
      : row.target_group === 'management'
      ? 'مدیریتی'
      : 'همه مخاطبین';

  const cfg = assertProviderReady(resolveAiConfig());
  const promptText = `این یک اطلاعیه داخلی رسمی از سوی «شرکت سرمایه‌گذاری توسعه خوزستان» برای گروه مخاطب «${groupLabel}» است.
تمام حقایق، تاریخ‌ها، ساعت‌ها، اعداد، آدرس‌ها و شرایط را دقیقاً بدون کم و کاست حفظ کنید و دو خروجی استاندارد تولید کنید:
1. پیامک ساده (sms_text_fa) با برند «شرکت سرمایه‌گذاری توسعه خوزستان» و مناسب گوشی دکمه‌ای (بدون Markdown و ایموجی).
2. پیام مرتب برای کانال بله (bale_text_fa).
نوع اطلاعیه را «اطلاعیه داخلی شرکت» قرار دهید.

عنوان اطلاعیه:
${row.title}

متن کامل اطلاعیه:
${row.body_fa}`;

  try {
    const result =
      cfg.provider === 'gemini'
        ? await callGeminiDirect({
            apiKey: cfg.apiKey,
            modelName: cfg.modelName,
            systemInstruction: EXTRACTION_SYSTEM_INSTRUCTION,
            promptText,
            expectJson: true,
          })
        : await callOpenAiCompatible({
            baseUrl: cfg.baseUrl!,
            apiKey: cfg.apiKey,
            modelName: cfg.modelName,
            systemInstruction: EXTRACTION_SYSTEM_INSTRUCTION,
            userPrompt: promptText,
            expectJson: true,
            timeoutMs: AI_REQUEST_TIMEOUT_MS,
          });

    if (!result.text.trim()) {
      throw new AiServiceError('پاسخ خالی از سرویس هوش مصنوعی دریافت شد.', 'parse_error');
    }

    const parsed = parseJsonResponse(result.text);

    const saved = saveSummaryRow({
      source_type: 'internal',
      source_id: internalId,
      announcement_type_fa: parsed.announcement_type_fa || 'اطلاعیه داخلی شرکت',
      headline_fa: parsed.headline_fa || row.title,
      key_facts: parsed.key_facts,
      sms_text_fa: parsed.sms_text_fa,
      bale_text_fa: parsed.bale_text_fa,
      warnings: parsed.warnings,
      model_name: cfg.modelName,
      input_mode: 'text',
      prompt_tokens: result.promptTokens,
      output_tokens: result.outputTokens,
      status: 'generated',
      error_message: null,
    });

    writeAuditLog(
      actor,
      'ai_internal_formatted',
      `قالب‌بندی استاندارد اطلاعیه داخلی #${internalId} با مدل ${cfg.modelName} (${cfg.provider}) انجام شد.`
    );
    return saved;
  } catch (err) {
    const classified = classifyAiError(err, {
      provider: cfg.provider,
      modelName: cfg.modelName,
    });
    saveSummaryRow({
      source_type: 'internal',
      source_id: internalId,
      announcement_type_fa: 'اطلاعیه داخلی شرکت',
      headline_fa: row.title,
      key_facts: [],
      sms_text_fa: '',
      bale_text_fa: '',
      warnings: [],
      model_name: cfg.modelName,
      input_mode: 'text',
      prompt_tokens: null,
      output_tokens: null,
      status: 'failed',
      error_message: classified.message_fa,
    });
    writeAuditLog(
      actor,
      'ai_internal_failed',
      `خطا در قالب‌بندی اطلاعیه داخلی #${internalId} [${classified.code}]: ${classified.message_fa}`
    );
    throw new AiServiceError(classified.message_fa, classified.code, classified.http_status);
  }
}

export function startCodalBatchSummarization(
  announcementIds: number[],
  forceRegenerate: boolean,
  actor: string
): { job_id: number; status: string } {
  const uniqueIds = [
    ...new Set(announcementIds.map(Number).filter((n) => Number.isInteger(n) && n > 0)),
  ];
  if (uniqueIds.length === 0) {
    throw new Error('حداقل یک اطلاعیه کدال باید انتخاب شود.');
  }
  if (uniqueIds.length > 15) {
    throw new Error('حداکثر ۱۵ اطلاعیه در هر نوبت خلاصه‌سازی گروهی مجاز است.');
  }

  // Verify provider & credentials upfront before spawning job
  assertProviderReady(resolveAiConfig());

  const now = new Date().toISOString();
  const info = db
    .prepare(
      `INSERT INTO ai_batch_jobs
       (status, total_items, processed_items, succeeded_count, failed_count, current_item_title, error_log_json, started_at)
       VALUES ('running', ?, 0, 0, 0, NULL, '[]', ?)`
    )
    .run(uniqueIds.length, now);
  const jobId = Number(info.lastInsertRowid);

  void runBatchJob(jobId, uniqueIds, forceRegenerate, actor);

  return { job_id: jobId, status: 'running' };
}

async function runBatchJob(
  jobId: number,
  ids: number[],
  forceRegenerate: boolean,
  actor: string
): Promise<void> {
  let processed = 0;
  let succeeded = 0;
  let failed = 0;
  const errors: Array<{ announcement_id: number; title: string; error: string }> = [];

  for (const id of ids) {
    const item = db
      .prepare('SELECT id, symbol, title FROM codal_announcements WHERE id = ?')
      .get(id) as { id: number; symbol: string; title: string } | undefined;
    const label = item ? `${item.symbol ? item.symbol + ' - ' : ''}${item.title}` : `اطلاعیه #${id}`;
    db.prepare('UPDATE ai_batch_jobs SET current_item_title = ? WHERE id = ?').run(label, jobId);

    try {
      await summarizeCodalAnnouncement(id, forceRegenerate, actor);
      succeeded += 1;
    } catch (err) {
      failed += 1;
      errors.push({
        announcement_id: id,
        title: label,
        error: err instanceof Error ? err.message : 'خطا در خلاصه‌سازی',
      });
    }

    processed += 1;
    db.prepare(
      `UPDATE ai_batch_jobs
       SET processed_items = ?, succeeded_count = ?, failed_count = ?, error_log_json = ?
       WHERE id = ?`
    ).run(processed, succeeded, failed, JSON.stringify(errors), jobId);

    if (processed < ids.length) {
      await new Promise((r) => setTimeout(r, 500));
    }
  }

  const finalStatus =
    failed === ids.length ? 'failed' : failed > 0 ? 'partial_error' : 'completed';

  db.prepare(
    `UPDATE ai_batch_jobs
     SET status = ?, current_item_title = NULL, finished_at = ?, error_log_json = ?
     WHERE id = ?`
  ).run(finalStatus, new Date().toISOString(), JSON.stringify(errors), jobId);
}

export async function testAiConnection(overrides?: AiConfigOverrides): Promise<{
  ok: boolean;
  provider: AiProviderType;
  provider_label_fa: string;
  model_name: string;
  base_url: string | null;
  error_code: AiErrorCode;
  http_status: number | null;
  latency_ms: number;
  error_fa: string | null;
}> {
  const started = Date.now();
  const resolved = resolveAiConfig(overrides);
  const providerLabel =
    resolved.provider === 'gemini'
      ? 'Google Gemini (مستقیم)'
      : 'سرویس سازگار با OpenAI / لیارا AI';

  try {
    const cfg = assertProviderReady(resolved);
    const result =
      cfg.provider === 'gemini'
        ? await callGeminiDirect({
            apiKey: cfg.apiKey,
            modelName: cfg.modelName,
            systemInstruction: 'فقط به فارسی و بسیار کوتاه پاسخ بده.',
            promptText: 'فقط کلمه «متصل» را پاسخ بده.',
            expectJson: false,
          })
        : await callOpenAiCompatible({
            baseUrl: cfg.baseUrl!,
            apiKey: cfg.apiKey,
            modelName: cfg.modelName,
            systemInstruction: 'فقط به فارسی و بسیار کوتاه پاسخ بده.',
            userPrompt: 'فقط کلمه «متصل» را پاسخ بده.',
            expectJson: false,
            timeoutMs: AI_TEST_TIMEOUT_MS,
          });

    if (!result.text.trim()) {
      return {
        ok: false,
        provider: cfg.provider,
        provider_label_fa: providerLabel,
        model_name: cfg.modelName,
        base_url: cfg.baseUrl,
        error_code: 'parse_error',
        http_status: 200,
        latency_ms: Date.now() - started,
        error_fa: 'سرویس هوش مصنوعی پاسخ خالی بازگرداند.',
      };
    }

    return {
      ok: true,
      provider: cfg.provider,
      provider_label_fa: providerLabel,
      model_name: cfg.modelName,
      base_url: cfg.baseUrl,
      error_code: 'ok',
      http_status: 200,
      latency_ms: Date.now() - started,
      error_fa: null,
    };
  } catch (err) {
    const classified = classifyAiError(err, {
      provider: resolved.provider,
      modelName: resolved.modelName,
    });
    return {
      ok: false,
      provider: resolved.provider,
      provider_label_fa: providerLabel,
      model_name: resolved.modelName,
      base_url: resolved.baseUrl,
      error_code: classified.code,
      http_status: classified.http_status,
      latency_ms: Date.now() - started,
      error_fa: classified.message_fa,
    };
  }
}
