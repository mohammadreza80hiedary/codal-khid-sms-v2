import { db, writeAuditLog } from './db.ts';
import { getSummariesForSource, type SummaryRecord } from './aiService.ts';
import {
  cleanSmsForFeaturePhone,
  normalizeIranPhone,
  validateSmsText,
  type SmsValidationResult,
} from './persian.ts';

export interface ResolvedRecipient {
  recipient_id: number | null;
  full_name: string;
  phone: string;
  group_tag: string;
  shareholder_code: string | null;
  is_extra: boolean;
  is_excluded: boolean;
}

export interface RecipientResolutionResult {
  audience_mode: 'local_group' | 'panel_group';
  target_group: string | null;
  panel_group: {
    id: number;
    name_fa: string;
    panel_group_id: string;
  } | null;
  total_count: number;
  active_recipients: ResolvedRecipient[];
  all_candidates: ResolvedRecipient[];
  invalid_extra_phones: string[];
}

export function parseJsonArray<T>(raw: unknown): T[] {
  if (Array.isArray(raw)) return raw as T[];
  try {
    const parsed = JSON.parse(String(raw || '[]'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function resolveSmsRecipients(params: {
  sms_audience_mode: 'local_group' | 'panel_group';
  sms_target_group: string | null;
  sms_panel_group_id: string | null;
  extra_phones: string[];
  excluded_recipient_ids: number[];
}): RecipientResolutionResult {
  const excludedSet = new Set(params.excluded_recipient_ids.map(Number));
  const invalidExtras: string[] = [];
  const validExtras: string[] = [];
  const seenPhones = new Set<string>();

  for (const raw of params.extra_phones) {
    const trimmed = String(raw || '').trim();
    if (!trimmed) continue;
    const norm = normalizeIranPhone(trimmed);
    if (!norm) {
      invalidExtras.push(trimmed);
    } else if (!validExtras.includes(norm)) {
      validExtras.push(norm);
    }
  }

  if (params.sms_audience_mode === 'panel_group') {
    const pgRow = params.sms_panel_group_id
      ? (db
          .prepare(
            'SELECT id, name_fa, panel_group_id FROM sms_panel_groups WHERE panel_group_id = ? AND is_active = 1'
          )
          .get(params.sms_panel_group_id) as
          | { id: number; name_fa: string; panel_group_id: string }
          | undefined)
      : undefined;

    const extraRecipients: ResolvedRecipient[] = validExtras.map((phone) => ({
      recipient_id: null,
      full_name: 'شماره اضافه موردی',
      phone,
      group_tag: 'extra',
      shareholder_code: null,
      is_extra: true,
      is_excluded: false,
    }));

    return {
      audience_mode: 'panel_group',
      target_group: null,
      panel_group: pgRow || null,
      total_count: extraRecipients.length,
      active_recipients: extraRecipients,
      all_candidates: extraRecipients,
      invalid_extra_phones: invalidExtras,
    };
  }

  // Local group resolution
  const group = params.sms_target_group || 'shareholders';
  let rows: Array<{
    id: number;
    full_name: string;
    phone: string;
    group_tag: string;
    shareholder_code: string | null;
  }>;

  if (group === 'all') {
    rows = db
      .prepare(
        'SELECT id, full_name, phone, group_tag, shareholder_code FROM recipients WHERE is_active = 1 ORDER BY id ASC'
      )
      .all() as unknown as typeof rows;
  } else {
    rows = db
      .prepare(
        'SELECT id, full_name, phone, group_tag, shareholder_code FROM recipients WHERE is_active = 1 AND group_tag = ? ORDER BY id ASC'
      )
      .all(group) as unknown as typeof rows;
  }

  const allCandidates: ResolvedRecipient[] = [];
  const activeRecipients: ResolvedRecipient[] = [];

  for (const r of rows) {
    const isExcluded = excludedSet.has(r.id);
    const entry: ResolvedRecipient = {
      recipient_id: r.id,
      full_name: r.full_name,
      phone: r.phone,
      group_tag: r.group_tag,
      shareholder_code: r.shareholder_code,
      is_extra: false,
      is_excluded: isExcluded,
    };
    allCandidates.push(entry);
    if (!isExcluded && !seenPhones.has(r.phone)) {
      seenPhones.add(r.phone);
      activeRecipients.push(entry);
    }
  }

  for (const phone of validExtras) {
    if (!seenPhones.has(phone)) {
      seenPhones.add(phone);
      const entry: ResolvedRecipient = {
        recipient_id: null,
        full_name: 'شماره اضافه موردی',
        phone,
        group_tag: 'extra',
        shareholder_code: null,
        is_extra: true,
        is_excluded: false,
      };
      allCandidates.push(entry);
      activeRecipients.push(entry);
    }
  }

  return {
    audience_mode: 'local_group',
    target_group: group,
    panel_group: null,
    total_count: activeRecipients.length,
    active_recipients: activeRecipients,
    all_candidates: allCandidates,
    invalid_extra_phones: invalidExtras,
  };
}

export interface OutboxRecord {
  id: number;
  source_type: 'codal' | 'internal';
  source_id: number;
  summary_id: number | null;
  symbol: string | null;
  company_name_fa: string | null;
  is_core_company: boolean;
  announcement_type_fa: string | null;
  title_fa: string;
  status: 'draft_review' | 'approved' | 'rejected' | 'sending' | 'sent' | 'partially_sent' | 'failed';
  send_to_bale: boolean;
  final_bale_text_fa: string;
  send_to_sms: boolean;
  final_sms_text_fa: string;
  sms_audience_mode: 'local_group' | 'panel_group';
  sms_target_group: 'all' | 'shareholders' | 'management' | null;
  sms_panel_group_id: string | null;
  sms_panel_group_label: string | null;
  extra_phones: string[];
  excluded_recipient_ids: number[];
  resolved_sms_recipient_count: number;
  admin_note: string | null;
  rejected_reason: string | null;
  approved_by: string | null;
  approved_at: string | null;
  created_at: string;
  updated_at: string;
  sms_validation: SmsValidationResult;
}

export function serializeOutboxRow(row: Record<string, unknown>): OutboxRecord {
  const finalSms = String(row.final_sms_text_fa || '');
  return {
    id: Number(row.id),
    source_type: row.source_type as 'codal' | 'internal',
    source_id: Number(row.source_id),
    summary_id: row.summary_id !== null && row.summary_id !== undefined ? Number(row.summary_id) : null,
    symbol: row.symbol ? String(row.symbol) : null,
    company_name_fa: row.company_name_fa ? String(row.company_name_fa) : null,
    is_core_company: Boolean(row.is_core_company),
    announcement_type_fa: row.announcement_type_fa ? String(row.announcement_type_fa) : null,
    title_fa: String(row.title_fa || ''),
    status: row.status as OutboxRecord['status'],
    send_to_bale: Boolean(row.send_to_bale),
    final_bale_text_fa: String(row.final_bale_text_fa || ''),
    send_to_sms: Boolean(row.send_to_sms),
    final_sms_text_fa: finalSms,
    sms_audience_mode: (row.sms_audience_mode as 'local_group' | 'panel_group') || 'local_group',
    sms_target_group: (row.sms_target_group as OutboxRecord['sms_target_group']) || null,
    sms_panel_group_id: row.sms_panel_group_id ? String(row.sms_panel_group_id) : null,
    sms_panel_group_label: row.sms_panel_group_label ? String(row.sms_panel_group_label) : null,
    extra_phones: parseJsonArray<string>(row.extra_phones_json),
    excluded_recipient_ids: parseJsonArray<number>(row.excluded_recipient_ids_json),
    resolved_sms_recipient_count: Number(row.resolved_sms_recipient_count || 0),
    admin_note: row.admin_note ? String(row.admin_note) : null,
    rejected_reason: row.rejected_reason ? String(row.rejected_reason) : null,
    approved_by: row.approved_by ? String(row.approved_by) : null,
    approved_at: row.approved_at ? String(row.approved_at) : null,
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
    sms_validation: validateSmsText(finalSms),
  };
}

export function getPriorApprovedOrSent(
  sourceType: 'codal' | 'internal',
  sourceId: number,
  excludeOutboxId?: number
): OutboxRecord[] {
  const rows = (
    excludeOutboxId
      ? db
          .prepare(
            `SELECT * FROM dispatch_outbox
             WHERE source_type = ? AND source_id = ? AND id != ?
               AND status IN ('approved', 'sending', 'sent', 'partially_sent')
             ORDER BY id DESC`
          )
          .all(sourceType, sourceId, excludeOutboxId)
      : db
          .prepare(
            `SELECT * FROM dispatch_outbox
             WHERE source_type = ? AND source_id = ?
               AND status IN ('approved', 'sending', 'sent', 'partially_sent')
             ORDER BY id DESC`
          )
          .all(sourceType, sourceId)
  ) as unknown as Array<Record<string, unknown>>;

  return rows.map(serializeOutboxRow);
}

export function openWorkbenchItem(sourceType: 'codal' | 'internal', sourceId: number) {
  let sourceMeta: Record<string, unknown>;
  let isCore = false;
  let symbol: string | null = null;
  let companyNameFa: string | null = null;
  let titleFa = '';
  let defaultTargetGroup: 'all' | 'shareholders' | 'management' = 'management';
  let defaultSendSms = false;
  let fallbackBale = '';
  let fallbackSms = '';

  const summaryData = getSummariesForSource(sourceType, sourceId);
  const latestSummary: SummaryRecord | null =
    summaryData.latest && summaryData.latest.status === 'generated' ? summaryData.latest : null;

  if (sourceType === 'codal') {
    const c = db
      .prepare(
        `SELECT c.*, COALESCE(w.is_core, 0) as is_core
         FROM codal_announcements c
         LEFT JOIN watchlist_symbols w ON c.watchlist_symbol_id = w.id
         WHERE c.id = ?`
      )
      .get(sourceId) as Record<string, unknown> | undefined;

    if (!c) throw new Error('اطلاعیه کدال مورد نظر یافت نشد.');

    isCore = Boolean(c.is_core);
    symbol = c.symbol ? String(c.symbol) : null;
    companyNameFa = c.company_name_fa ? String(c.company_name_fa) : null;
    titleFa = String(c.title || '');
    defaultSendSms = isCore;
    defaultTargetGroup = isCore ? 'shareholders' : 'management';

    fallbackBale = `${companyNameFa || ''}${symbol ? ` (${symbol})` : ''}\n${titleFa}\nتاریخ انتشار: ${String(
      c.publish_date_jalali || ''
    )}\n${c.codal_url ? `مشاهده در کدال:\n${String(c.codal_url)}` : ''}`.trim();
    fallbackSms = cleanSmsForFeaturePhone(
      `${companyNameFa || symbol || ''}\n${titleFa}\nتاریخ: ${String(c.publish_date_jalali || '')}`
    );

    sourceMeta = {
      id: Number(c.id),
      source_type: 'codal',
      tracing_no: String(c.tracing_no || ''),
      symbol,
      company_name_fa: companyNameFa,
      is_core_company: isCore,
      title: titleFa,
      letter_code: c.letter_code ? String(c.letter_code) : null,
      publish_date_jalali: String(c.publish_date_jalali || ''),
      codal_url: String(c.codal_url || ''),
      pdf_url: c.pdf_url ? String(c.pdf_url) : null,
      excel_url: c.excel_url ? String(c.excel_url) : null,
      content_status: String(c.content_status || 'not_fetched'),
      extracted_text: c.extracted_text ? String(c.extracted_text) : '',
      summary_status: String(c.summary_status || 'pending'),
    };
  } else {
    const intr = db
      .prepare('SELECT * FROM internal_announcements WHERE id = ?')
      .get(sourceId) as Record<string, unknown> | undefined;

    if (!intr) throw new Error('اطلاعیه داخلی مورد نظر یافت نشد.');

    isCore = true;
    symbol = null;
    companyNameFa = 'شرکت سرمایه‌گذاری توسعه خوزستان';
    titleFa = String(intr.title || '');
    const tg = String(intr.target_group || 'all');
    defaultTargetGroup =
      tg === 'shareholders' || tg === 'management' || tg === 'all' ? tg : 'all';
    defaultSendSms = true;

    const bodyFa = String(intr.body_fa || '');
    fallbackBale = `اطلاعیه شرکت سرمایه‌گذاری توسعه خوزستان\n\n${titleFa}\n\n${bodyFa}`.trim();
    fallbackSms = cleanSmsForFeaturePhone(
      `شرکت سرمایه‌گذاری توسعه خوزستان\n${titleFa}\n${bodyFa}`
    );

    sourceMeta = {
      id: Number(intr.id),
      source_type: 'internal',
      company_name_fa: companyNameFa,
      is_core_company: true,
      title: titleFa,
      body_fa: bodyFa,
      target_group: defaultTargetGroup,
      status: String(intr.status || 'draft'),
      created_at: String(intr.created_at || ''),
      updated_at: String(intr.updated_at || ''),
    };
  }

  // Find existing draft_review outbox or create one with smart routing defaults
  let outboxRow = db
    .prepare(
      `SELECT * FROM dispatch_outbox
       WHERE source_type = ? AND source_id = ? AND status = 'draft_review'
       ORDER BY id DESC LIMIT 1`
    )
    .get(sourceType, sourceId) as Record<string, unknown> | undefined;

  if (!outboxRow) {
    const initialBale =
      latestSummary?.edited_bale_text_fa || latestSummary?.bale_text_fa || fallbackBale;
    const initialSms =
      latestSummary?.edited_sms_text_fa || latestSummary?.sms_text_fa || fallbackSms;

    const resolution = resolveSmsRecipients({
      sms_audience_mode: 'local_group',
      sms_target_group: defaultTargetGroup,
      sms_panel_group_id: null,
      extra_phones: [],
      excluded_recipient_ids: [],
    });

    const now = new Date().toISOString();
    const info = db
      .prepare(
        `INSERT INTO dispatch_outbox (
          source_type, source_id, summary_id, symbol, company_name_fa, is_core_company,
          announcement_type_fa, title_fa, status, send_to_bale, final_bale_text_fa,
          send_to_sms, final_sms_text_fa, sms_audience_mode, sms_target_group,
          extra_phones_json, excluded_recipient_ids_json, resolved_sms_recipient_count,
          created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'draft_review', 1, ?, ?, ?, 'local_group', ?, '[]', '[]', ?, ?, ?)`
      )
      .run(
        sourceType,
        sourceId,
        latestSummary?.id ?? null,
        symbol,
        companyNameFa,
        isCore ? 1 : 0,
        latestSummary?.announcement_type_fa || (sourceType === 'internal' ? 'اطلاعیه داخلی شرکت' : null),
        titleFa,
        initialBale,
        defaultSendSms ? 1 : 0,
        initialSms,
        defaultTargetGroup,
        resolution.total_count,
        now,
        now
      );

    outboxRow = db
      .prepare('SELECT * FROM dispatch_outbox WHERE id = ?')
      .get(Number(info.lastInsertRowid)) as Record<string, unknown>;
  } else {
    // Refresh live recipient count on open
    const cur = serializeOutboxRow(outboxRow);
    const resolution = resolveSmsRecipients({
      sms_audience_mode: cur.sms_audience_mode,
      sms_target_group: cur.sms_target_group,
      sms_panel_group_id: cur.sms_panel_group_id,
      extra_phones: cur.extra_phones,
      excluded_recipient_ids: cur.excluded_recipient_ids,
    });
    if (resolution.total_count !== cur.resolved_sms_recipient_count) {
      db.prepare('UPDATE dispatch_outbox SET resolved_sms_recipient_count = ? WHERE id = ?').run(
        resolution.total_count,
        cur.id
      );
      outboxRow = db
        .prepare('SELECT * FROM dispatch_outbox WHERE id = ?')
        .get(cur.id) as Record<string, unknown>;
    }
  }

  const outbox = serializeOutboxRow(outboxRow);
  const priorDispatches = getPriorApprovedOrSent(sourceType, sourceId, outbox.id);

  return {
    source: sourceMeta,
    summary: latestSummary,
    outbox,
    duplicate_history: priorDispatches,
  };
}

export function updateOutboxDraft(
  outboxId: number,
  patch: {
    send_to_bale?: boolean;
    final_bale_text_fa?: string;
    send_to_sms?: boolean;
    final_sms_text_fa?: string;
    sms_audience_mode?: 'local_group' | 'panel_group';
    sms_target_group?: 'all' | 'shareholders' | 'management' | null;
    sms_panel_group_id?: string | null;
    extra_phones?: string[];
    excluded_recipient_ids?: number[];
    admin_note?: string | null;
  }
) {
  const existingRow = db
    .prepare('SELECT * FROM dispatch_outbox WHERE id = ?')
    .get(outboxId) as Record<string, unknown> | undefined;
  if (!existingRow) throw new Error('آیتم مورد نظر در صف بررسی یافت نشد.');
  if (existingRow.status !== 'draft_review') {
    throw new Error('فقط آیتم‌هایی با وضعیت «در حال بررسی» قابل ویرایش هستند.');
  }

  const current = serializeOutboxRow(existingRow);

  const sendToBale = patch.send_to_bale !== undefined ? patch.send_to_bale : current.send_to_bale;
  const finalBale =
    patch.final_bale_text_fa !== undefined ? patch.final_bale_text_fa : current.final_bale_text_fa;
  const sendToSms = patch.send_to_sms !== undefined ? patch.send_to_sms : current.send_to_sms;
  const finalSms =
    patch.final_sms_text_fa !== undefined ? patch.final_sms_text_fa : current.final_sms_text_fa;
  const audienceMode = patch.sms_audience_mode || current.sms_audience_mode;
  const targetGroup =
    patch.sms_target_group !== undefined ? patch.sms_target_group : current.sms_target_group;
  const panelGroupId =
    patch.sms_panel_group_id !== undefined ? patch.sms_panel_group_id : current.sms_panel_group_id;
  const extraPhonesRaw = patch.extra_phones !== undefined ? patch.extra_phones : current.extra_phones;
  const excludedIds =
    patch.excluded_recipient_ids !== undefined
      ? patch.excluded_recipient_ids.map(Number)
      : current.excluded_recipient_ids;
  const adminNote = patch.admin_note !== undefined ? patch.admin_note : current.admin_note;

  // Normalize valid extra phones while reporting invalid ones
  const normalizedExtras: string[] = [];
  const invalidExtras: string[] = [];
  for (const p of extraPhonesRaw) {
    const trimmed = String(p || '').trim();
    if (!trimmed) continue;
    const norm = normalizeIranPhone(trimmed);
    if (!norm) invalidExtras.push(trimmed);
    else if (!normalizedExtras.includes(norm)) normalizedExtras.push(norm);
  }

  const resolution = resolveSmsRecipients({
    sms_audience_mode: audienceMode,
    sms_target_group: targetGroup,
    sms_panel_group_id: panelGroupId,
    extra_phones: normalizedExtras,
    excluded_recipient_ids: excludedIds,
  });

  const panelGroupLabel = resolution.panel_group?.name_fa || null;
  const now = new Date().toISOString();

  db.prepare(
    `UPDATE dispatch_outbox SET
      send_to_bale = ?, final_bale_text_fa = ?,
      send_to_sms = ?, final_sms_text_fa = ?,
      sms_audience_mode = ?, sms_target_group = ?,
      sms_panel_group_id = ?, sms_panel_group_label = ?,
      extra_phones_json = ?, excluded_recipient_ids_json = ?,
      resolved_sms_recipient_count = ?, admin_note = ?, updated_at = ?
     WHERE id = ?`
  ).run(
    sendToBale ? 1 : 0,
    finalBale,
    sendToSms ? 1 : 0,
    finalSms,
    audienceMode,
    targetGroup,
    panelGroupId,
    panelGroupLabel,
    JSON.stringify(normalizedExtras),
    JSON.stringify(excludedIds),
    resolution.total_count,
    adminNote,
    now,
    outboxId
  );

  // Sync manual edits back onto linked announcement_summaries row if present
  if (current.summary_id) {
    db.prepare(
      'UPDATE announcement_summaries SET edited_sms_text_fa = ?, edited_bale_text_fa = ?, updated_at = ? WHERE id = ?'
    ).run(finalSms, finalBale, now, current.summary_id);
  }

  const updatedRow = db
    .prepare('SELECT * FROM dispatch_outbox WHERE id = ?')
    .get(outboxId) as Record<string, unknown>;

  return {
    outbox: serializeOutboxRow(updatedRow),
    recipient_resolution: {
      ...resolution,
      invalid_extra_phones: invalidExtras,
    },
  };
}

export function approveOutboxItem(
  outboxId: number,
  confirmDuplicate: boolean,
  actor: string
): OutboxRecord {
  const row = db
    .prepare('SELECT * FROM dispatch_outbox WHERE id = ?')
    .get(outboxId) as Record<string, unknown> | undefined;
  if (!row) throw new Error('آیتم مورد نظر یافت نشد.');
  if (row.status !== 'draft_review') {
    throw new Error('فقط آیتم‌های در حال بررسی قابل تأیید نهایی هستند.');
  }

  const item = serializeOutboxRow(row);
  if (!item.send_to_bale && !item.send_to_sms) {
    throw new Error('حداقل یکی از کانال‌های «کانال بله» یا «پیامک» باید فعال باشد.');
  }
  if (item.send_to_bale && !item.final_bale_text_fa.trim()) {
    throw new Error('متن نهایی کانال بله نمی‌تواند خالی باشد.');
  }
  if (item.send_to_sms) {
    if (!item.final_sms_text_fa.trim()) {
      throw new Error('متن نهایی پیامک نمی‌تواند خالی باشد.');
    }
    const res = resolveSmsRecipients({
      sms_audience_mode: item.sms_audience_mode,
      sms_target_group: item.sms_target_group,
      sms_panel_group_id: item.sms_panel_group_id,
      extra_phones: item.extra_phones,
      excluded_recipient_ids: item.excluded_recipient_ids,
    });
    if (item.sms_audience_mode === 'local_group' && res.total_count === 0) {
      throw new Error('تعداد گیرندگان فعال پیامک صفر است. لطفاً گروه مخاطب یا شماره‌های اضافه را بررسی کنید.');
    }
    if (item.sms_audience_mode === 'panel_group' && !res.panel_group) {
      throw new Error('گروه معتبر دفترچه تلفن پنل پیامکی انتخاب نشده است.');
    }
    db.prepare('UPDATE dispatch_outbox SET resolved_sms_recipient_count = ? WHERE id = ?').run(
      res.total_count,
      outboxId
    );
  }

  const prior = getPriorApprovedOrSent(item.source_type, item.source_id, outboxId);
  if (prior.length > 0 && !confirmDuplicate) {
    const err = new Error(
      'این اطلاعیه قبلاً تأیید یا ارسال شده است. برای تأیید مجدد، تیک تأیید ارسال تکراری الزامی است.'
    ) as Error & { code?: string };
    err.code = 'DUPLICATE_CONFIRM_REQUIRED';
    throw err;
  }

  const now = new Date().toISOString();
  db.prepare(
    `UPDATE dispatch_outbox
     SET status = 'approved', approved_by = ?, approved_at = ?, updated_at = ?
     WHERE id = ?`
  ).run(actor, now, now, outboxId);

  if (item.source_type === 'codal') {
    db.prepare(
      "UPDATE codal_announcements SET summary_status = 'approved' WHERE id = ? AND summary_status != 'sent'"
    ).run(item.source_id);
  } else {
    db.prepare(
      "UPDATE internal_announcements SET status = 'approved', updated_at = ? WHERE id = ? AND status != 'sent'"
    ).run(now, item.source_id);
  }

  writeAuditLog(
    actor,
    'outbox_approved',
    `تأیید نهایی آیتم #${outboxId} (${item.title_fa}) | بله: ${item.send_to_bale ? 'بله' : 'خیر'} | پیامک: ${
      item.send_to_sms ? 'بله' : 'خیر'
    }`
  );

  const updated = db
    .prepare('SELECT * FROM dispatch_outbox WHERE id = ?')
    .get(outboxId) as Record<string, unknown>;
  return serializeOutboxRow(updated);
}

export function rejectOutboxItem(outboxId: number, reason: string | null, actor: string): OutboxRecord {
  const row = db
    .prepare('SELECT * FROM dispatch_outbox WHERE id = ?')
    .get(outboxId) as Record<string, unknown> | undefined;
  if (!row) throw new Error('آیتم مورد نظر یافت نشد.');
  if (row.status === 'sent' || row.status === 'sending') {
    throw new Error('آیتم‌های ارسال‌شده یا در حال ارسال قابل رد شدن نیستند.');
  }
  const now = new Date().toISOString();
  db.prepare(
    `UPDATE dispatch_outbox SET status = 'rejected', rejected_reason = ?, updated_at = ? WHERE id = ?`
  ).run(reason || null, now, outboxId);

  writeAuditLog(actor, 'outbox_rejected', `رد / بایگانی آیتم #${outboxId}: ${reason || 'بدون توضیح'}`);

  const updated = db
    .prepare('SELECT * FROM dispatch_outbox WHERE id = ?')
    .get(outboxId) as Record<string, unknown>;
  return serializeOutboxRow(updated);
}

export function reopenOutboxItem(outboxId: number, actor: string): OutboxRecord {
  const row = db
    .prepare('SELECT * FROM dispatch_outbox WHERE id = ?')
    .get(outboxId) as Record<string, unknown> | undefined;
  if (!row) throw new Error('آیتم مورد نظر یافت نشد.');
  if (row.status !== 'approved' && row.status !== 'rejected') {
    throw new Error('فقط آیتم‌های تأییدشده (ارسال‌نشده) یا ردشده قابل بازگشت به ویرایش هستند.');
  }

  const now = new Date().toISOString();
  db.prepare(
    `UPDATE dispatch_outbox
     SET status = 'draft_review', approved_by = NULL, approved_at = NULL, updated_at = ?
     WHERE id = ?`
  ).run(now, outboxId);

  if (row.source_type === 'codal') {
    db.prepare(
      "UPDATE codal_announcements SET summary_status = 'ready' WHERE id = ? AND summary_status = 'approved'"
    ).run(Number(row.source_id));
  } else {
    db.prepare(
      "UPDATE internal_announcements SET status = 'pending_approval', updated_at = ? WHERE id = ? AND status = 'approved'"
    ).run(now, Number(row.source_id));
  }

  writeAuditLog(actor, 'outbox_reopened', `بازگشت آیتم #${outboxId} به حالت ویرایش`);

  const updated = db
    .prepare('SELECT * FROM dispatch_outbox WHERE id = ?')
    .get(outboxId) as Record<string, unknown>;
  return serializeOutboxRow(updated);
}

export function getWorkbenchInbox(filters: {
  source_type?: string;
  core_only?: boolean;
  include_unsummarized?: boolean;
  search?: string;
  symbol?: string;
}) {
  const items: Array<{
    source_type: 'codal' | 'internal';
    source_id: number;
    outbox_id: number | null;
    symbol: string | null;
    company_name_fa: string;
    is_core_company: boolean;
    title: string;
    announcement_type_fa: string | null;
    date_jalali: string;
    status_label: string;
    has_draft_outbox: boolean;
    has_summary: boolean;
    sort_ts: string;
  }> = [];

  const draftMap = new Map<string, number>();
  const draftRows = db
    .prepare("SELECT id, source_type, source_id FROM dispatch_outbox WHERE status = 'draft_review'")
    .all() as unknown as Array<{ id: number; source_type: string; source_id: number }>;
  for (const d of draftRows) {
    draftMap.set(`${d.source_type}:${d.source_id}`, d.id);
  }

  if (!filters.source_type || filters.source_type === 'all' || filters.source_type === 'codal') {
    const allowedStatuses = filters.include_unsummarized
      ? "('ready', 'pending')"
      : "('ready')";
    const codalRows = db
      .prepare(
        `SELECT c.id, c.symbol, c.company_name_fa, c.title, c.publish_date_jalali, c.publish_date_iso,
                c.fetched_at, c.summary_status, COALESCE(w.is_core, 0) as is_core,
                s.announcement_type_fa, s.status as latest_summary_status
         FROM codal_announcements c
         LEFT JOIN watchlist_symbols w ON c.watchlist_symbol_id = w.id
         LEFT JOIN announcement_summaries s
           ON s.source_type = 'codal' AND s.source_id = c.id AND s.is_latest = 1
         WHERE c.summary_status IN ${allowedStatuses}
            OR EXISTS (
              SELECT 1 FROM dispatch_outbox o
              WHERE o.source_type = 'codal' AND o.source_id = c.id AND o.status = 'draft_review'
            )
         ORDER BY c.publish_date_iso DESC, c.id DESC
         LIMIT 200`
      )
      .all() as unknown as Array<Record<string, unknown>>;

    for (const c of codalRows) {
      const id = Number(c.id);
      const draftId = draftMap.get(`codal:${id}`) ?? null;
      const isCore = Boolean(c.is_core);
      if (filters.core_only && !isCore) continue;
      if (filters.symbol && String(c.symbol || '') !== filters.symbol) continue;
      if (filters.search) {
        const q = filters.search.toLowerCase();
        const hay = `${c.symbol || ''} ${c.company_name_fa || ''} ${c.title || ''}`.toLowerCase();
        if (!hay.includes(q)) continue;
      }
      items.push({
        source_type: 'codal',
        source_id: id,
        outbox_id: draftId,
        symbol: c.symbol ? String(c.symbol) : null,
        company_name_fa: String(c.company_name_fa || ''),
        is_core_company: isCore,
        title: String(c.title || ''),
        announcement_type_fa: c.announcement_type_fa ? String(c.announcement_type_fa) : null,
        date_jalali: String(c.publish_date_jalali || ''),
        status_label: draftId
          ? 'پیش‌نویس در میز کار'
          : c.summary_status === 'ready'
          ? 'خلاصه آماده بررسی'
          : 'در انتظار خلاصه‌سازی',
        has_draft_outbox: Boolean(draftId),
        has_summary: c.latest_summary_status === 'generated',
        sort_ts: String(c.publish_date_iso || c.fetched_at || ''),
      });
    }
  }

  if (!filters.source_type || filters.source_type === 'all' || filters.source_type === 'internal') {
    const internalRows = db
      .prepare(
        `SELECT i.*, s.announcement_type_fa, s.status as latest_summary_status
         FROM internal_announcements i
         LEFT JOIN announcement_summaries s
           ON s.source_type = 'internal' AND s.source_id = i.id AND s.is_latest = 1
         WHERE i.status IN ('draft', 'pending_approval')
            OR EXISTS (
              SELECT 1 FROM dispatch_outbox o
              WHERE o.source_type = 'internal' AND o.source_id = i.id AND o.status = 'draft_review'
            )
         ORDER BY i.updated_at DESC, i.id DESC`
      )
      .all() as unknown as Array<Record<string, unknown>>;

    for (const intr of internalRows) {
      const id = Number(intr.id);
      const draftId = draftMap.get(`internal:${id}`) ?? null;
      if (filters.symbol) continue;
      if (filters.search) {
        const q = filters.search.toLowerCase();
        const hay = `${intr.title || ''} ${intr.body_fa || ''}`.toLowerCase();
        if (!hay.includes(q)) continue;
      }
      items.push({
        source_type: 'internal',
        source_id: id,
        outbox_id: draftId,
        symbol: null,
        company_name_fa: 'شرکت سرمایه‌گذاری توسعه خوزستان',
        is_core_company: true,
        title: String(intr.title || ''),
        announcement_type_fa: intr.announcement_type_fa
          ? String(intr.announcement_type_fa)
          : 'اطلاعیه داخلی شرکت',
        date_jalali: String(intr.updated_at || ''),
        status_label: draftId
          ? 'پیش‌نویس در میز کار'
          : intr.status === 'pending_approval'
          ? 'آماده تأیید'
          : 'پیش‌نویس داخلی',
        has_draft_outbox: Boolean(draftId),
        has_summary: intr.latest_summary_status === 'generated',
        sort_ts: String(intr.updated_at || intr.created_at || ''),
      });
    }
  }

  items.sort((a, b) => (a.sort_ts < b.sort_ts ? 1 : -1));
  return items;
}
