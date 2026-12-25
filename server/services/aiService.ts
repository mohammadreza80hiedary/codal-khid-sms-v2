import fs from 'node:fs';
import path from 'node:path';
import { GoogleGenAI } from '@google/genai';
import { DATA_DIR, db, getSetting, writeAuditLog } from './db.ts';
import { fetchAnnouncementContent } from './codalService.ts';
import { cleanSmsForFeaturePhone } from './persian.ts';

const MAX_INPUT_CHARS = 120_000;
const ALLOWED_DEFAULT_MODEL = 'gemini-helium';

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

function getGeminiClient(): { ai: GoogleGenAI; modelName: string } {
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    throw new Error(
      'کلید هوش مصنوعی (GEMINI_API_KEY) روی سرور پیکربندی نشده است. لطفاً کلید معتبر را در تنظیمات Secrets سرور تنظیم کنید.'
    );
  }
  const configuredModel = getSetting('ai_model').trim() || ALLOWED_DEFAULT_MODEL;
  const ai = new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
  return { ai, modelName: configuredModel };
}

function translateGeminiError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  if (/API_KEY_INVALID|PERMISSION_DENIED|403|401/i.test(raw)) {
    return 'کلید API هوش مصنوعی نامعتبر است یا دسترسی لازم را ندارد. لطفاً کلید را در بخش Secrets سرور بررسی کنید.';
  }
  if (/RESOURCE_EXHAUSTED|429|quota/i.test(raw)) {
    return 'سقف درخواست‌های سرویس هوش مصنوعی (Rate Limit / Quota) تکمیل شده است. لطفاً دقایقی دیگر تلاش کنید یا کلید با سهمیه بالاتر تنظیم نمایید.';
  }
  if (/NOT_FOUND|404/i.test(raw)) {
    return `مدل انتخاب‌شده در سرویس هوش مصنوعی یافت نشد. لطفاً مدل را به gemini-helium تغییر دهید. (${raw})`;
  }
  return `خطا در ارتباط با موتور هوش مصنوعی: ${raw}`;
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
    prompt_tokens: row.prompt_tokens !== null && row.prompt_tokens !== undefined ? Number(row.prompt_tokens) : null,
    output_tokens: row.output_tokens !== null && row.output_tokens !== undefined ? Number(row.output_tokens) : null,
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
  const cleaned = rawText
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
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

  const { ai, modelName } = getGeminiClient();
  const extraWarnings: string[] = [];
  let textContent = (row.extracted_text || '').trim();
  let inputMode: 'text' | 'pdf_multimodal' = 'text';
  let pdfBase64: string | null = null;

  // Check for scanned PDF multimodal fallback
  const nonWsLen = textContent.replace(/\s+/g, '').length;
  if (nonWsLen < 120 && row.local_file_path && row.local_file_path.toLowerCase().endsWith('.pdf')) {
    const absPdfPath = path.resolve(DATA_DIR, row.local_file_path);
    if (absPdfPath.startsWith(DATA_DIR + path.sep) && fs.existsSync(absPdfPath)) {
      const stats = fs.statSync(absPdfPath);
      if (stats.size <= 15 * 1024 * 1024) {
        pdfBase64 = fs.readFileSync(absPdfPath).toString('base64');
        inputMode = 'pdf_multimodal';
      } else {
        extraWarnings.push('حجم فایل PDF بیش از ۱۵ مگابایت است و ارسال چندرسانه‌ای مستقیم آن انجام نشد.');
      }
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
          textContent || '(متن کامل در دسترس نبود؛ صرفاً بر اساس اطلاعات پایه اطلاعیه خلاصه واقعی بدهید و در warnings عدم دسترسی به متن کامل را ذکر کنید.)'
        }`;

  try {
    const interaction = await ai.interactions.create({
      model: modelName,
      system_instruction: EXTRACTION_SYSTEM_INSTRUCTION,
      input:
        inputMode === 'pdf_multimodal' && pdfBase64
          ? [
              {
                type: 'document',
                mime_type: 'application/pdf',
                data: pdfBase64,
              },
              {
                type: 'text',
                text: promptText,
              },
            ]
          : promptText,
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: SUMMARY_JSON_SCHEMA,
      },
      store: false,
    });

    const rawOutput = interaction.output_text || '';
    if (!rawOutput.trim()) {
      throw new Error('پاسخ خالی از سرویس هوش مصنوعی دریافت شد.');
    }

    const parsed = parseJsonResponse(rawOutput);
    const usage = (interaction as unknown as { usage?: { total_input_tokens?: number; total_output_tokens?: number } }).usage;

    const saved = saveSummaryRow({
      source_type: 'codal',
      source_id: announcementId,
      announcement_type_fa: parsed.announcement_type_fa,
      headline_fa: parsed.headline_fa || row.title,
      key_facts: parsed.key_facts,
      sms_text_fa: parsed.sms_text_fa,
      bale_text_fa: parsed.bale_text_fa,
      warnings: [...extraWarnings, ...parsed.warnings],
      model_name: modelName,
      input_mode: inputMode,
      prompt_tokens: usage?.total_input_tokens ?? null,
      output_tokens: usage?.total_output_tokens ?? null,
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
      `خلاصه‌سازی هوشمند اطلاعیه کدال #${announcementId} (${row.symbol}) با مدل ${modelName} انجام شد.`
    );

    return saved;
  } catch (err) {
    const errFa = translateGeminiError(err);
    saveSummaryRow({
      source_type: 'codal',
      source_id: announcementId,
      announcement_type_fa: 'خطا در پردازش',
      headline_fa: row.title,
      key_facts: [],
      sms_text_fa: '',
      bale_text_fa: '',
      warnings: [],
      model_name: modelName,
      input_mode: inputMode,
      prompt_tokens: null,
      output_tokens: null,
      status: 'failed',
      error_message: errFa,
    });
    writeAuditLog(actor, 'ai_codal_failed', `خطا در خلاصه‌سازی اطلاعیه کدال #${announcementId}: ${errFa}`);
    throw new Error(errFa);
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

  const { ai, modelName } = getGeminiClient();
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
    const interaction = await ai.interactions.create({
      model: modelName,
      system_instruction: EXTRACTION_SYSTEM_INSTRUCTION,
      input: promptText,
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: SUMMARY_JSON_SCHEMA,
      },
      store: false,
    });

    const rawOutput = interaction.output_text || '';
    if (!rawOutput.trim()) {
      throw new Error('پاسخ خالی از سرویس هوش مصنوعی دریافت شد.');
    }

    const parsed = parseJsonResponse(rawOutput);
    const usage = (interaction as unknown as { usage?: { total_input_tokens?: number; total_output_tokens?: number } }).usage;

    const saved = saveSummaryRow({
      source_type: 'internal',
      source_id: internalId,
      announcement_type_fa: parsed.announcement_type_fa || 'اطلاعیه داخلی شرکت',
      headline_fa: parsed.headline_fa || row.title,
      key_facts: parsed.key_facts,
      sms_text_fa: parsed.sms_text_fa,
      bale_text_fa: parsed.bale_text_fa,
      warnings: parsed.warnings,
      model_name: modelName,
      input_mode: 'text',
      prompt_tokens: usage?.total_input_tokens ?? null,
      output_tokens: usage?.total_output_tokens ?? null,
      status: 'generated',
      error_message: null,
    });

    writeAuditLog(
      actor,
      'ai_internal_formatted',
      `قالب‌بندی استاندارد اطلاعیه داخلی #${internalId} با مدل ${modelName} انجام شد.`
    );
    return saved;
  } catch (err) {
    const errFa = translateGeminiError(err);
    saveSummaryRow({
      source_type: 'internal',
      source_id: internalId,
      announcement_type_fa: 'اطلاعیه داخلی شرکت',
      headline_fa: row.title,
      key_facts: [],
      sms_text_fa: '',
      bale_text_fa: '',
      warnings: [],
      model_name: modelName,
      input_mode: 'text',
      prompt_tokens: null,
      output_tokens: null,
      status: 'failed',
      error_message: errFa,
    });
    writeAuditLog(actor, 'ai_internal_failed', `خطا در قالب‌بندی اطلاعیه داخلی #${internalId}: ${errFa}`);
    throw new Error(errFa);
  }
}

export function startCodalBatchSummarization(
  announcementIds: number[],
  forceRegenerate: boolean,
  actor: string
): { job_id: number; status: string } {
  const uniqueIds = [...new Set(announcementIds.map(Number).filter((n) => Number.isInteger(n) && n > 0))];
  if (uniqueIds.length === 0) {
    throw new Error('حداقل یک اطلاعیه کدال باید انتخاب شود.');
  }
  if (uniqueIds.length > 15) {
    throw new Error('حداکثر ۱۵ اطلاعیه در هر نوبت خلاصه‌سازی گروهی مجاز است.');
  }

  // Verify key availability upfront before spawning job
  getGeminiClient();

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

export async function testAiConnection(): Promise<{
  ok: boolean;
  model_name: string;
  latency_ms: number;
  error_fa: string | null;
}> {
  const started = Date.now();
  let modelName = getSetting('ai_model').trim() || ALLOWED_DEFAULT_MODEL;
  try {
    const client = getGeminiClient();
    modelName = client.modelName;
    const interaction = await client.ai.interactions.create({
      model: modelName,
      input: 'فقط کلمه «متصل» را پاسخ بده.',
      store: false,
    });
    const text = (interaction.output_text || '').trim();
    if (!text) {
      return {
        ok: false,
        model_name: modelName,
        latency_ms: Date.now() - started,
        error_fa: 'سرویس هوش مصنوعی پاسخ خالی بازگرداند.',
      };
    }
    return {
      ok: true,
      model_name: modelName,
      latency_ms: Date.now() - started,
      error_fa: null,
    };
  } catch (err) {
    return {
      ok: false,
      model_name: modelName,
      latency_ms: Date.now() - started,
      error_fa: translateGeminiError(err),
    };
  }
}

export function isAiConfigured(): boolean {
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  return Boolean(apiKey && apiKey !== 'MY_GEMINI_API_KEY');
}
