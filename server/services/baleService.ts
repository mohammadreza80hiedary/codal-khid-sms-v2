import { getSetting } from './db.ts';

const BALE_API_BASE = 'https://tapi.bale.ai';
const BALE_CHUNK_LIMIT = 3900;

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

export function isBaleConfigured(): boolean {
  return Boolean(getSetting('bale_bot_token').trim() && getSetting('bale_channel_id').trim());
}

/**
 * Split long text cleanly at paragraph (\n\n) or line (\n) boundaries without cutting mid-word or dropping data.
 */
export function splitBaleMessage(text: string, maxLen = BALE_CHUNK_LIMIT): string[] {
  const trimmed = (text || '').trim();
  if (!trimmed) return [];
  if (trimmed.length <= maxLen) return [trimmed];

  const chunks: string[] = [];
  let remaining = trimmed;

  while (remaining.length > maxLen) {
    let cut = remaining.lastIndexOf('\n\n', maxLen);
    if (cut < Math.floor(maxLen * 0.4)) {
      cut = remaining.lastIndexOf('\n', maxLen);
    }
    if (cut < Math.floor(maxLen * 0.4)) {
      cut = remaining.lastIndexOf(' ', maxLen);
    }
    if (cut <= 0) {
      cut = maxLen;
    }
    chunks.push(remaining.slice(0, cut).trim());
    remaining = remaining.slice(cut).trim();
  }
  if (remaining.length > 0) {
    chunks.push(remaining);
  }
  return chunks;
}

async function callBaleMethod(
  token: string,
  method: string,
  body?: Record<string, unknown>
): Promise<{ ok: boolean; status: number; data: Record<string, unknown>; error_fa?: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);
  const url = `${BALE_API_BASE}/bot${encodeURIComponent(token)}/${method}`;
  try {
    const res = await fetch(url, {
      method: body ? 'POST' : 'GET',
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });
    clearTimeout(timer);
    let data: Record<string, unknown> = {};
    try {
      data = (await res.json()) as Record<string, unknown>;
    } catch {
      data = { raw_status: res.status };
    }
    if (!res.ok || data.ok === false) {
      const desc = String(data.description || `HTTP ${res.status}`);
      let hint = desc;
      if (/unauthorized|401/i.test(desc)) {
        hint = 'توکن ربات بله نامعتبر است. لطفاً توکن را از @BotFather در بله بررسی کنید.';
      } else if (/chat not found|400/i.test(desc)) {
        hint = `کانال یا شناسه مقصد یافت نشد (${desc}). مطمئن شوید شناسه کانال صحیح است (مانند @channel_id) و ربات به عنوان مدیر (Admin) به کانال اضافه شده است.`;
      } else if (/forbidden|403|rights|admin/i.test(desc)) {
        hint = `ربات دسترسی انتشار پیام در کانال را ندارد (${desc}). لطفاً ربات را به عنوان مدیر (Admin) با مجوز ارسال پیام در کانال بله تنظیم کنید.`;
      }
      return { ok: false, status: res.status, data, error_fa: hint };
    }
    return { ok: true, status: res.status, data };
  } catch (err) {
    clearTimeout(timer);
    const msg =
      err instanceof Error
        ? err.name === 'AbortError'
          ? 'مهلت پاسخ‌دهی سرور بله (tapi.bale.ai) به پایان رسید.'
          : `خطای شبکه در اتصال به API بله: ${err.message}`
        : 'خطای نامشخص در اتصال به سرور بله.';
    return { ok: false, status: 0, data: {}, error_fa: msg };
  }
}

export async function testBaleConnection(): Promise<{
  ok: boolean;
  bot_username: string | null;
  bot_name: string | null;
  channel_title: string | null;
  channel_id: string;
  error_fa: string | null;
}> {
  const token = getSetting('bale_bot_token').trim();
  const channelId = getSetting('bale_channel_id').trim();

  if (!token) {
    return {
      ok: false,
      bot_username: null,
      bot_name: null,
      channel_title: null,
      channel_id: channelId,
      error_fa: 'توکن ربات بله در تنظیمات وارد نشده است.',
    };
  }
  if (!channelId) {
    return {
      ok: false,
      bot_username: null,
      bot_name: null,
      channel_title: null,
      channel_id: '',
      error_fa: 'شناسه کانال بله (مانند @channel یا chat_id عددی) در تنظیمات وارد نشده است.',
    };
  }

  const me = await callBaleMethod(token, 'getMe');
  if (!me.ok) {
    return {
      ok: false,
      bot_username: null,
      bot_name: null,
      channel_title: null,
      channel_id: channelId,
      error_fa: me.error_fa || 'خطا در بررسی توکن ربات بله (getMe).',
    };
  }

  const botResult = (me.data.result || {}) as Record<string, unknown>;
  const botUsername = botResult.username ? `@${String(botResult.username)}` : null;
  const botName = botResult.first_name ? String(botResult.first_name) : null;

  const chat = await callBaleMethod(token, 'getChat', { chat_id: channelId });
  if (!chat.ok) {
    return {
      ok: false,
      bot_username: botUsername,
      bot_name: botName,
      channel_title: null,
      channel_id: channelId,
      error_fa:
        chat.error_fa ||
        'ربات شناسایی شد اما دسترسی به کانال مقصد ممکن نبود. ربات باید مدیر (Admin) کانال باشد.',
    };
  }

  const chatResult = (chat.data.result || {}) as Record<string, unknown>;
  const channelTitle = String(chatResult.title || chatResult.username || channelId);

  return {
    ok: true,
    bot_username: botUsername,
    bot_name: botName,
    channel_title: channelTitle,
    channel_id: channelId,
    error_fa: null,
  };
}

export async function sendBaleChannelMessage(textFa: string): Promise<{
  ok: boolean;
  message_ids: string[];
  raw_responses: Record<string, unknown>[];
  channel_id: string;
  error_fa: string | null;
}> {
  const token = getSetting('bale_bot_token').trim();
  const channelId = getSetting('bale_channel_id').trim();

  if (!token || !channelId) {
    return {
      ok: false,
      message_ids: [],
      raw_responses: [],
      channel_id: channelId,
      error_fa: 'تنظیمات ربات بله (توکن یا شناسه کانال) تکمیل نشده است.',
    };
  }

  const chunks = splitBaleMessage(textFa);
  if (chunks.length === 0) {
    return {
      ok: false,
      message_ids: [],
      raw_responses: [],
      channel_id: channelId,
      error_fa: 'متن پیام برای ارسال به کانال بله خالی است.',
    };
  }

  const messageIds: string[] = [];
  const rawResponses: Record<string, unknown>[] = [];

  for (let i = 0; i < chunks.length; i++) {
    const res = await callBaleMethod(token, 'sendMessage', {
      chat_id: channelId,
      text: chunks[i],
    });
    rawResponses.push(res.data);
    if (!res.ok) {
      return {
        ok: false,
        message_ids: messageIds,
        raw_responses: rawResponses,
        channel_id: channelId,
        error_fa: res.error_fa || `خطا در ارسال بخش ${i + 1} پیام به کانال بله.`,
      };
    }
    const resultObj = (res.data.result || {}) as Record<string, unknown>;
    if (resultObj.message_id !== undefined) {
      messageIds.push(String(resultObj.message_id));
    }
    if (i < chunks.length - 1) {
      await sleep(400);
    }
  }

  return {
    ok: true,
    message_ids: messageIds,
    raw_responses: rawResponses,
    channel_id: channelId,
    error_fa: null,
  };
}

export async function sendBaleTestMessage(customTextFa?: string) {
  const text =
    (customTextFa || '').trim() ||
    'پیام تست اتصال زنده از سامانه پایش کدال و اطلاع‌رسانی شرکت سرمایه‌گذاری توسعه خوزستان.\nاتصال ربات به کانال بله با موفقیت برقرار است.';
  return sendBaleChannelMessage(text);
}
