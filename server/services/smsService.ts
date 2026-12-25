import { getSetting } from './db.ts';
import { assertSafeExternalUrl } from './auth.ts';
import { normalizeIranPhone } from './persian.ts';

export type SmsProviderType = 'kavenegar' | 'sms_ir' | 'melipayamak' | 'ippanel' | 'custom_rest';

export interface SmsTargetRecipient {
  recipient_id: number | null;
  recipient_name: string | null;
  phone: string;
}

export interface SmsPerPhoneOutcome {
  recipient_id: number | null;
  recipient_name: string | null;
  phone: string;
  status: 'sent' | 'failed';
  provider_message_id: string | null;
  error_message_fa: string | null;
}

export interface SmsBatchResult {
  provider: SmsProviderType;
  ok: boolean;
  succeeded_count: number;
  failed_count: number;
  provider_message_ids: string[];
  items: SmsPerPhoneOutcome[];
  raw_responses: unknown[];
  error_message_fa: string | null;
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function chunkArray<T>(arr: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) {
    out.push(arr.slice(i, i + size));
  }
  return out;
}

export function getSmsConfig() {
  const provider = (getSetting('sms_provider').trim() || 'kavenegar') as SmsProviderType;
  return {
    provider,
    api_key: getSetting('sms_api_key').trim(),
    username: getSetting('sms_username').trim(),
    password: getSetting('sms_password').trim(),
    sender_number: getSetting('sms_sender_number').trim(),
    api_url: getSetting('sms_api_url').trim(),
    group_api_url: getSetting('sms_group_api_url').trim(),
    custom_config_json: getSetting('sms_custom_config_json').trim(),
  };
}

export function isSmsConfigured(): boolean {
  const cfg = getSmsConfig();
  if (cfg.provider === 'melipayamak') {
    return Boolean(cfg.username && cfg.password && cfg.sender_number);
  }
  if (cfg.provider === 'custom_rest') {
    return Boolean(cfg.api_url);
  }
  if (cfg.provider === 'kavenegar') {
    return Boolean(cfg.api_key);
  }
  return Boolean(cfg.api_key && cfg.sender_number);
}

async function safeFetchJson(
  url: string,
  init: RequestInit,
  timeoutMs = 25000
): Promise<{ status: number; ok: boolean; data: unknown; text: string }> {
  assertSafeExternalUrl(url);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...init, signal: controller.signal });
    clearTimeout(timer);
    const text = await res.text();
    let data: unknown = text;
    try {
      data = JSON.parse(text);
    } catch {
      // keep raw text
    }
    return { status: res.status, ok: res.ok, data, text };
  } catch (err) {
    clearTimeout(timer);
    if (err instanceof Error && err.name === 'AbortError') {
      throw new Error('مهلت پاسخ‌دهی وب‌سرویس پنل پیامکی به پایان رسید (Timeout 25s).');
    }
    throw new Error(
      `خطای شبکه در ارتباط با پنل پیامکی: ${err instanceof Error ? err.message : String(err)}`
    );
  }
}

async function sendChunkViaProvider(
  cfg: ReturnType<typeof getSmsConfig>,
  chunk: SmsTargetRecipient[],
  message: string
): Promise<{ items: SmsPerPhoneOutcome[]; raw: unknown; messageIds: string[]; errorFa: string | null }> {
  const phones = chunk.map((c) => c.phone);

  try {
    if (cfg.provider === 'kavenegar') {
      if (!cfg.api_key) throw new Error('کلید API کاوه‌نگار تنظیم نشده است.');
      const url = `https://api.kavenegar.com/v1/${encodeURIComponent(cfg.api_key)}/sms/send.json`;
      const form = new URLSearchParams({
        receptor: phones.join(','),
        message,
      });
      if (cfg.sender_number) form.set('sender', cfg.sender_number);

      const res = await safeFetchJson(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: form.toString(),
      });
      const body = (res.data || {}) as {
        return?: { status?: number; message?: string };
        entries?: Array<{ messageid?: number | string; receptor?: string; statustext?: string }>;
      };
      if (res.ok && body.return?.status === 200) {
        const entries = Array.isArray(body.entries) ? body.entries : [];
        const byPhone = new Map<string, string>();
        for (const e of entries) {
          const p = normalizeIranPhone(e.receptor || '');
          if (p && e.messageid !== undefined) byPhone.set(p, String(e.messageid));
        }
        const messageIds = [...byPhone.values()];
        return {
          items: chunk.map((c, idx) => ({
            recipient_id: c.recipient_id,
            recipient_name: c.recipient_name,
            phone: c.phone,
            status: 'sent',
            provider_message_id:
              byPhone.get(c.phone) || (entries[idx]?.messageid ? String(entries[idx].messageid) : null),
            error_message_fa: null,
          })),
          raw: body,
          messageIds,
          errorFa: null,
        };
      }
      const errMsg = `پاسخ ناموفق کاوه‌نگار (کد ${body.return?.status ?? res.status}): ${
        body.return?.message || res.text.slice(0, 200)
      }`;
      return {
        items: chunk.map((c) => ({
          recipient_id: c.recipient_id,
          recipient_name: c.recipient_name,
          phone: c.phone,
          status: 'failed',
          provider_message_id: null,
          error_message_fa: errMsg,
        })),
        raw: body,
        messageIds: [],
        errorFa: errMsg,
      };
    }

    if (cfg.provider === 'sms_ir') {
      if (!cfg.api_key || !cfg.sender_number) {
        throw new Error('کلید API و شماره خط ارسال‌کننده برای SMS.ir الزامی است.');
      }
      const res = await safeFetchJson('https://api.sms.ir/v1/send/bulk', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'x-api-key': cfg.api_key,
        },
        body: JSON.stringify({
          lineNumber: Number(cfg.sender_number) || cfg.sender_number,
          messageText: message,
          mobiles: phones,
        }),
      });
      const body = (res.data || {}) as {
        status?: number;
        message?: string;
        data?: { messageIds?: Array<string | number>; packId?: string };
      };
      if (res.ok && body.status === 1) {
        const ids = Array.isArray(body.data?.messageIds)
          ? body.data!.messageIds.map(String)
          : body.data?.packId
          ? [String(body.data.packId)]
          : [];
        return {
          items: chunk.map((c, idx) => ({
            recipient_id: c.recipient_id,
            recipient_name: c.recipient_name,
            phone: c.phone,
            status: 'sent',
            provider_message_id: ids[idx] || ids[0] || null,
            error_message_fa: null,
          })),
          raw: body,
          messageIds: ids,
          errorFa: null,
        };
      }
      const errMsg = `پاسخ ناموفق SMS.ir (HTTP ${res.status}): ${body.message || res.text.slice(0, 200)}`;
      return {
        items: chunk.map((c) => ({
          recipient_id: c.recipient_id,
          recipient_name: c.recipient_name,
          phone: c.phone,
          status: 'failed',
          provider_message_id: null,
          error_message_fa: errMsg,
        })),
        raw: body,
        messageIds: [],
        errorFa: errMsg,
      };
    }

    if (cfg.provider === 'melipayamak') {
      if (!cfg.username || !cfg.password || !cfg.sender_number) {
        throw new Error('نام کاربری، رمز عبور و شماره خط ملی‌پیامک الزامی است.');
      }
      const res = await safeFetchJson('https://rest.payamak-panel.com/api/SendSMS/SendSMS', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: cfg.username,
          password: cfg.password,
          to: phones.join(','),
          from: cfg.sender_number,
          text: message,
          isflash: false,
        }),
      });
      const body = (res.data || {}) as { RetStatus?: number; StrRetStatus?: string; Value?: string };
      if (res.ok && body.RetStatus === 1) {
        const recIds = String(body.Value || '')
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
        return {
          items: chunk.map((c, idx) => ({
            recipient_id: c.recipient_id,
            recipient_name: c.recipient_name,
            phone: c.phone,
            status: 'sent',
            provider_message_id: recIds[idx] || recIds[0] || null,
            error_message_fa: null,
          })),
          raw: body,
          messageIds: recIds,
          errorFa: null,
        };
      }
      const errMsg = `پاسخ ناموفق ملی‌پیامک (کد ${body.RetStatus ?? res.status}): ${
        body.StrRetStatus || body.Value || res.text.slice(0, 200)
      }`;
      return {
        items: chunk.map((c) => ({
          recipient_id: c.recipient_id,
          recipient_name: c.recipient_name,
          phone: c.phone,
          status: 'failed',
          provider_message_id: null,
          error_message_fa: errMsg,
        })),
        raw: body,
        messageIds: [],
        errorFa: errMsg,
      };
    }

    if (cfg.provider === 'ippanel') {
      if (!cfg.api_key || !cfg.sender_number) {
        throw new Error('کلید API و شماره خط ارسال‌کننده برای IPPanel / فراز اس‌ام‌اس الزامی است.');
      }
      const endpoint = cfg.api_url || 'https://api2.ippanel.com/api/v1/sms/send/webservice/single';
      const res = await safeFetchJson(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          apikey: cfg.api_key,
        },
        body: JSON.stringify({
          recipient: phones,
          sender: cfg.sender_number,
          message,
        }),
      });
      const body = (res.data || {}) as {
        status?: string;
        code?: number;
        error_message?: string;
        data?: { message_id?: string | number; bulk_id?: string | number };
      };
      const isOk =
        res.ok &&
        (body.status === 'OK' || body.code === 200 || body.data?.message_id !== undefined || body.data?.bulk_id !== undefined);
      if (isOk) {
        const idVal = body.data?.message_id ?? body.data?.bulk_id;
        const ids = idVal !== undefined ? [String(idVal)] : [];
        return {
          items: chunk.map((c) => ({
            recipient_id: c.recipient_id,
            recipient_name: c.recipient_name,
            phone: c.phone,
            status: 'sent',
            provider_message_id: ids[0] || null,
            error_message_fa: null,
          })),
          raw: body,
          messageIds: ids,
          errorFa: null,
        };
      }
      const errMsg = `پاسخ ناموفق IPPanel (HTTP ${res.status}): ${
        body.error_message || res.text.slice(0, 200)
      }`;
      return {
        items: chunk.map((c) => ({
          recipient_id: c.recipient_id,
          recipient_name: c.recipient_name,
          phone: c.phone,
          status: 'failed',
          provider_message_id: null,
          error_message_fa: errMsg,
        })),
        raw: body,
        messageIds: [],
        errorFa: errMsg,
      };
    }

    // custom_rest adapter
    if (!cfg.api_url) {
      throw new Error('آدرس وب‌سرویس اختصاصی (sms_api_url) تنظیم نشده است.');
    }
    let customCfg: {
      method?: 'POST' | 'GET';
      auth_mode?: 'header' | 'bearer' | 'body' | 'query';
      auth_field?: string;
      sender_field?: string;
      recipients_field?: string;
      recipients_format?: 'array' | 'comma';
      message_field?: string;
      success_key?: string;
      success_value?: string | number | boolean;
      extra_fields?: Record<string, unknown>;
    } = {};
    if (cfg.custom_config_json) {
      try {
        customCfg = JSON.parse(cfg.custom_config_json);
      } catch {
        throw new Error('فرمت JSON تنظیمات وب‌سرویس اختصاصی پیامک نامعتبر است.');
      }
    }

    const method = (customCfg.method || 'POST').toUpperCase();
    const authMode = customCfg.auth_mode || 'header';
    const authField = customCfg.auth_field || 'x-api-key';
    const senderField = customCfg.sender_field || 'sender';
    const recipientsField = customCfg.recipients_field || 'recipients';
    const recipientsFormat = customCfg.recipients_format || 'array';
    const messageField = customCfg.message_field || 'message';

    const headers: Record<string, string> = { Accept: 'application/json' };
    if (authMode === 'header' && cfg.api_key) {
      headers[authField] = cfg.api_key;
    } else if (authMode === 'bearer' && cfg.api_key) {
      headers.Authorization = `Bearer ${cfg.api_key}`;
    }

    const payload: Record<string, unknown> = {
      ...(customCfg.extra_fields || {}),
      [senderField]: cfg.sender_number,
      [recipientsField]: recipientsFormat === 'comma' ? phones.join(',') : phones,
      [messageField]: message,
    };
    if (authMode === 'body' && cfg.api_key) {
      payload[authField] = cfg.api_key;
    }

    let targetUrl = cfg.api_url;
    let bodyStr: string | undefined;
    if (method === 'GET') {
      const u = assertSafeExternalUrl(targetUrl);
      for (const [k, v] of Object.entries(payload)) {
        u.searchParams.set(k, Array.isArray(v) ? v.join(',') : String(v ?? ''));
      }
      if (authMode === 'query' && cfg.api_key) {
        u.searchParams.set(authField, cfg.api_key);
      }
      targetUrl = u.toString();
    } else {
      if (authMode === 'query' && cfg.api_key) {
        const u = assertSafeExternalUrl(targetUrl);
        u.searchParams.set(authField, cfg.api_key);
        targetUrl = u.toString();
      }
      headers['Content-Type'] = 'application/json';
      bodyStr = JSON.stringify(payload);
    }

    const res = await safeFetchJson(targetUrl, { method, headers, body: bodyStr });
    let isSuccess = res.ok;
    if (isSuccess && customCfg.success_key && typeof res.data === 'object' && res.data !== null) {
      const actualVal = (res.data as Record<string, unknown>)[customCfg.success_key];
      if (customCfg.success_value !== undefined) {
        isSuccess = String(actualVal) === String(customCfg.success_value);
      }
    }

    if (isSuccess) {
      return {
        items: chunk.map((c) => ({
          recipient_id: c.recipient_id,
          recipient_name: c.recipient_name,
          phone: c.phone,
          status: 'sent',
          provider_message_id: null,
          error_message_fa: null,
        })),
        raw: res.data,
        messageIds: [],
        errorFa: null,
      };
    }

    const errMsg = `پاسخ ناموفق وب‌سرویس اختصاصی پیامک (HTTP ${res.status}): ${res.text.slice(0, 200)}`;
    return {
      items: chunk.map((c) => ({
        recipient_id: c.recipient_id,
        recipient_name: c.recipient_name,
        phone: c.phone,
        status: 'failed',
        provider_message_id: null,
        error_message_fa: errMsg,
      })),
      raw: res.data,
      messageIds: [],
      errorFa: errMsg,
    };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : 'خطای نامشخص هنگام ارسال پیامک';
    return {
      items: chunk.map((c) => ({
        recipient_id: c.recipient_id,
        recipient_name: c.recipient_name,
        phone: c.phone,
        status: 'failed',
        provider_message_id: null,
        error_message_fa: errMsg,
      })),
      raw: { error: errMsg },
      messageIds: [],
      errorFa: errMsg,
    };
  }
}

export async function sendSmsToRecipients(
  recipients: SmsTargetRecipient[],
  messageFa: string
): Promise<SmsBatchResult> {
  const cfg = getSmsConfig();
  if (!messageFa.trim()) {
    return {
      provider: cfg.provider,
      ok: false,
      succeeded_count: 0,
      failed_count: recipients.length,
      provider_message_ids: [],
      items: recipients.map((r) => ({
        ...r,
        status: 'failed',
        provider_message_id: null,
        error_message_fa: 'متن پیامک خالی است.',
      })),
      raw_responses: [],
      error_message_fa: 'متن پیامک خالی است.',
    };
  }

  // Normalize and deduplicate phones
  const uniqueTargets: SmsTargetRecipient[] = [];
  const seen = new Set<string>();
  const invalidOutcomes: SmsPerPhoneOutcome[] = [];

  for (const r of recipients) {
    const norm = normalizeIranPhone(r.phone);
    if (!norm) {
      invalidOutcomes.push({
        recipient_id: r.recipient_id,
        recipient_name: r.recipient_name,
        phone: r.phone,
        status: 'failed',
        provider_message_id: null,
        error_message_fa: 'شماره موبایل معتبر نیست.',
      });
      continue;
    }
    if (!seen.has(norm)) {
      seen.add(norm);
      uniqueTargets.push({ ...r, phone: norm });
    }
  }

  const chunks = chunkArray(uniqueTargets, 100);
  const allItems: SmsPerPhoneOutcome[] = [...invalidOutcomes];
  const allIds: string[] = [];
  const rawResponses: unknown[] = [];
  const errors: string[] = [];

  for (let i = 0; i < chunks.length; i++) {
    const res = await sendChunkViaProvider(cfg, chunks[i], messageFa);
    allItems.push(...res.items);
    allIds.push(...res.messageIds);
    rawResponses.push(res.raw);
    if (res.errorFa) errors.push(res.errorFa);
    if (i < chunks.length - 1) {
      await sleep(300);
    }
  }

  const succeeded = allItems.filter((x) => x.status === 'sent').length;
  const failed = allItems.filter((x) => x.status === 'failed').length;

  return {
    provider: cfg.provider,
    ok: succeeded > 0 && failed === 0,
    succeeded_count: succeeded,
    failed_count: failed,
    provider_message_ids: allIds,
    items: allItems,
    raw_responses: rawResponses,
    error_message_fa: errors.length > 0 ? [...new Set(errors)].join(' | ') : null,
  };
}

export async function sendSmsToPanelGroup(
  panelGroupId: string,
  messageFa: string
): Promise<{
  provider: SmsProviderType;
  ok: boolean;
  provider_message_ids: string[];
  raw_response: unknown;
  error_message_fa: string | null;
}> {
  const cfg = getSmsConfig();
  if (!cfg.group_api_url) {
    return {
      provider: cfg.provider,
      ok: false,
      provider_message_ids: [],
      raw_response: null,
      error_message_fa:
        'آدرس وب‌سرویس ارسال گروهی دفترچه تلفن پنل پیامکی (sms_group_api_url) در صفحه تنظیمات وارد نشده است.',
    };
  }

  try {
    let customCfg: {
      auth_mode?: 'header' | 'bearer' | 'body' | 'query';
      auth_field?: string;
      sender_field?: string;
      group_field?: string;
      message_field?: string;
    } = {};
    if (cfg.custom_config_json) {
      try {
        customCfg = JSON.parse(cfg.custom_config_json);
      } catch {
        customCfg = {};
      }
    }
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    };
    const authMode = customCfg.auth_mode || 'header';
    const authField = customCfg.auth_field || 'x-api-key';
    if (authMode === 'header' && cfg.api_key) headers[authField] = cfg.api_key;
    if (authMode === 'bearer' && cfg.api_key) headers.Authorization = `Bearer ${cfg.api_key}`;

    const payload: Record<string, unknown> = {
      [customCfg.sender_field || 'sender']: cfg.sender_number,
      [customCfg.group_field || 'group_id']: panelGroupId,
      [customCfg.message_field || 'message']: messageFa,
    };
    if (authMode === 'body' && cfg.api_key) payload[authField] = cfg.api_key;
    if (cfg.provider === 'melipayamak') {
      payload.username = cfg.username;
      payload.password = cfg.password;
    }

    const res = await safeFetchJson(cfg.group_api_url, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
    });

    if (res.ok) {
      return {
        provider: cfg.provider,
        ok: true,
        provider_message_ids: [],
        raw_response: res.data,
        error_message_fa: null,
      };
    }

    return {
      provider: cfg.provider,
      ok: false,
      provider_message_ids: [],
      raw_response: res.data,
      error_message_fa: `خطا در ارسال به گروه دفترچه تلفن پنل پیامکی (HTTP ${res.status}): ${res.text.slice(0, 200)}`,
    };
  } catch (err) {
    return {
      provider: cfg.provider,
      ok: false,
      provider_message_ids: [],
      raw_response: null,
      error_message_fa: err instanceof Error ? err.message : 'خطا در ارسال به گروه پنل پیامکی',
    };
  }
}

export async function sendTestSms(phoneRaw: string, customMessageFa?: string) {
  const norm = normalizeIranPhone(phoneRaw);
  if (!norm) {
    throw new Error('شماره موبایل واردشده نامعتبر است. فرمت صحیح: 09xxxxxxxxx');
  }
  const msg =
    (customMessageFa || '').trim() ||
    'پیامک تست اتصال زنده از سامانه اطلاع‌رسانی شرکت سرمایه‌گذاری توسعه خوزستان.';

  return sendSmsToRecipients(
    [{ recipient_id: null, recipient_name: 'تست مدیر سامانه', phone: norm }],
    msg
  );
}
