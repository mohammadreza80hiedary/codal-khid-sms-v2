import ExcelJS from 'exceljs';
import { db, getSetting, writeAuditLog } from './db.ts';
import {
  resolveSmsRecipients,
  serializeOutboxRow,
  type OutboxRecord,
} from './approvalService.ts';
import { sendBaleChannelMessage } from './baleService.ts';
import {
  getSmsConfig,
  sendSmsToPanelGroup,
  sendSmsToRecipients,
  type SmsTargetRecipient,
} from './smsService.ts';
import { isoToJalaliDateTime } from './persian.ts';

function sanitizeForStorage(raw: unknown): string {
  try {
    const str = JSON.stringify(raw ?? null);
    // Strip any accidental secret echoes
    const secrets = [
      getSetting('bale_bot_token'),
      getSetting('sms_api_key'),
      getSetting('sms_password'),
    ].filter((s) => s && s.length >= 6);
    let cleaned = str;
    for (const sec of secrets) {
      cleaned = cleaned.split(sec).join('[REDACTED]');
    }
    return cleaned.slice(0, 15000);
  } catch {
    return '{}';
  }
}

function getNextAttemptNumber(outboxId: number, channel: 'bale' | 'sms'): number {
  const row = db
    .prepare(
      'SELECT COALESCE(MAX(attempt_number), 0) as max_att FROM dispatch_deliveries WHERE outbox_id = ? AND channel = ?'
    )
    .get(outboxId, channel) as { max_att: number };
  return Number(row.max_att) + 1;
}

function buildSmsAudienceLabel(item: OutboxRecord, count: number): string {
  if (item.sms_audience_mode === 'panel_group') {
    const lbl = item.sms_panel_group_label || item.sms_panel_group_id || 'نامشخص';
    return `گروه پنل پیامکی: ${lbl}${count > 0 ? ` (+ ${count} شماره اضافه)` : ''}`;
  }
  const g =
    item.sms_target_group === 'shareholders'
      ? 'گروه سهامداران'
      : item.sms_target_group === 'management'
      ? 'گروه مدیریتی'
      : 'همه مخاطبین فعال';
  return `${g} (${count} نفر)`;
}

function recalculateOutboxStatus(outboxId: number): OutboxRecord['status'] {
  const row = db
    .prepare('SELECT * FROM dispatch_outbox WHERE id = ?')
    .get(outboxId) as Record<string, unknown>;
  const item = serializeOutboxRow(row);

  let baleSucceeded = false;
  let baleFailed = false;
  if (item.send_to_bale) {
    const baleSent = db
      .prepare(
        "SELECT id FROM dispatch_deliveries WHERE outbox_id = ? AND channel = 'bale' AND status = 'sent' LIMIT 1"
      )
      .get(outboxId);
    if (baleSent) baleSucceeded = true;
    else baleFailed = true;
  }

  let smsAnySucceeded = false;
  let smsAnyFailed = false;
  if (item.send_to_sms) {
    if (item.sms_audience_mode === 'local_group') {
      // Check latest status per phone across attempts
      const phoneRows = db
        .prepare(
          `SELECT phone, status FROM sms_delivery_items
           WHERE outbox_id = ?
           ORDER BY id ASC`
        )
        .all(outboxId) as unknown as Array<{ phone: string; status: string }>;

      if (phoneRows.length === 0) {
        smsAnyFailed = true;
      } else {
        const latestByPhone = new Map<string, string>();
        for (const p of phoneRows) {
          latestByPhone.set(p.phone, p.status);
        }
        for (const st of latestByPhone.values()) {
          if (st === 'sent') smsAnySucceeded = true;
          else smsAnyFailed = true;
        }
      }
    } else {
      const latestSmsDel = db
        .prepare(
          "SELECT status FROM dispatch_deliveries WHERE outbox_id = ? AND channel = 'sms' ORDER BY id DESC LIMIT 1"
        )
        .get(outboxId) as { status?: string } | undefined;
      if (latestSmsDel?.status === 'sent') smsAnySucceeded = true;
      else if (latestSmsDel?.status === 'partially_sent') {
        smsAnySucceeded = true;
        smsAnyFailed = true;
      } else {
        smsAnyFailed = true;
      }
    }
  }

  const anySuccess = baleSucceeded || smsAnySucceeded;
  const anyFailure = baleFailed || smsAnyFailed;

  let finalStatus: OutboxRecord['status'];
  if (anySuccess && !anyFailure) {
    finalStatus = 'sent';
  } else if (anySuccess && anyFailure) {
    finalStatus = 'partially_sent';
  } else {
    finalStatus = 'failed';
  }

  const now = new Date().toISOString();
  db.prepare('UPDATE dispatch_outbox SET status = ?, updated_at = ? WHERE id = ?').run(
    finalStatus,
    now,
    outboxId
  );

  if (finalStatus === 'sent' || finalStatus === 'partially_sent') {
    if (item.source_type === 'codal') {
      db.prepare("UPDATE codal_announcements SET summary_status = 'sent' WHERE id = ?").run(
        item.source_id
      );
    } else {
      db.prepare("UPDATE internal_announcements SET status = 'sent', updated_at = ? WHERE id = ?").run(
        now,
        item.source_id
      );
    }
  }

  return finalStatus;
}

/**
 * Atomically lock an approved outbox item to `sending` and execute live dispatch in the background.
 */
export function startOutboxDispatch(
  outboxId: number,
  actor: string
): { outbox_id: number; status: string } {
  const now = new Date().toISOString();
  // Atomic state lock: only transitions if currently 'approved'
  const lockRes = db
    .prepare(
      "UPDATE dispatch_outbox SET status = 'sending', updated_at = ? WHERE id = ? AND status = 'approved'"
    )
    .run(now, outboxId);

  if (Number(lockRes.changes) === 0) {
    const existing = db
      .prepare('SELECT status FROM dispatch_outbox WHERE id = ?')
      .get(outboxId) as { status?: string } | undefined;
    if (!existing) {
      const err = new Error('آیتم مورد نظر در صف ارسال یافت نشد.') as Error & { statusCode?: number };
      err.statusCode = 404;
      throw err;
    }
    const err = new Error(
      `امکان ارسال وجود ندارد؛ وضعیت فعلی این آیتم «${existing.status}» است (از ارسال تکراری جلوگیری شد).`
    ) as Error & { statusCode?: number };
    err.statusCode = 409;
    throw err;
  }

  writeAuditLog(actor, 'dispatch_started', `شروع ارسال واقعی برای آیتم صف #${outboxId}`);
  void executeDispatch(outboxId, false, actor);

  return { outbox_id: outboxId, status: 'sending' };
}

/**
 * Atomically lock a failed or partially_sent outbox item to `sending` and retry ONLY failed channels / failed phones.
 */
export function startRetryFailedDispatch(
  outboxId: number,
  actor: string
): { outbox_id: number; status: string } {
  const now = new Date().toISOString();
  const lockRes = db
    .prepare(
      "UPDATE dispatch_outbox SET status = 'sending', updated_at = ? WHERE id = ? AND status IN ('failed', 'partially_sent')"
    )
    .run(now, outboxId);

  if (Number(lockRes.changes) === 0) {
    const existing = db
      .prepare('SELECT status FROM dispatch_outbox WHERE id = ?')
      .get(outboxId) as { status?: string } | undefined;
    if (!existing) {
      const err = new Error('آیتم مورد نظر در صف ارسال یافت نشد.') as Error & { statusCode?: number };
      err.statusCode = 404;
      throw err;
    }
    const err = new Error(
      `تلاش مجدد فقط برای آیتم‌های ناموفق یا ارسال ناقص مجاز است (وضعیت فعلی: ${existing.status}).`
    ) as Error & { statusCode?: number };
    err.statusCode = 409;
    throw err;
  }

  writeAuditLog(actor, 'dispatch_retry_started', `شروع تلاش مجدد فقط برای موارد ناموفق آیتم #${outboxId}`);
  void executeDispatch(outboxId, true, actor);

  return { outbox_id: outboxId, status: 'sending' };
}

async function executeDispatch(outboxId: number, isRetry: boolean, actor: string): Promise<void> {
  try {
    const row = db
      .prepare('SELECT * FROM dispatch_outbox WHERE id = ?')
      .get(outboxId) as Record<string, unknown>;
    const item = serializeOutboxRow(row);

    // 1. BALE CHANNEL DISPATCH
    if (item.send_to_bale) {
      const alreadySentBale = isRetry
        ? db
            .prepare(
              "SELECT id FROM dispatch_deliveries WHERE outbox_id = ? AND channel = 'bale' AND status = 'sent' LIMIT 1"
            )
            .get(outboxId)
        : undefined;

      if (!alreadySentBale) {
        const startedAt = new Date().toISOString();
        const attemptNum = getNextAttemptNumber(outboxId, 'bale');
        const channelId = getSetting('bale_channel_id').trim() || 'تنظیم نشده';
        const delInfo = db
          .prepare(
            `INSERT INTO dispatch_deliveries (
              outbox_id, channel, provider_name, status, audience_summary_fa,
              recipient_count, succeeded_count, failed_count, attempt_number, started_at
            ) VALUES (?, 'bale', 'bale_bot_api', 'sending', ?, 1, 0, 0, ?, ?)`
          )
          .run(outboxId, `کانال بله (${channelId})`, attemptNum, startedAt);
        const deliveryId = Number(delInfo.lastInsertRowid);

        const baleRes = await sendBaleChannelMessage(item.final_bale_text_fa);
        db.prepare(
          `UPDATE dispatch_deliveries SET
            status = ?, succeeded_count = ?, failed_count = ?,
            provider_message_ids_json = ?, raw_response_json = ?,
            error_message_fa = ?, finished_at = ?
           WHERE id = ?`
        ).run(
          baleRes.ok ? 'sent' : 'failed',
          baleRes.ok ? 1 : 0,
          baleRes.ok ? 0 : 1,
          JSON.stringify(baleRes.message_ids),
          sanitizeForStorage(baleRes.raw_responses),
          baleRes.error_fa,
          new Date().toISOString(),
          deliveryId
        );
      }
    }

    // 2. SMS PANEL DISPATCH
    if (item.send_to_sms) {
      const smsCfg = getSmsConfig();

      if (item.sms_audience_mode === 'local_group') {
        let targets: SmsTargetRecipient[] = [];

        if (isRetry) {
          // Only target phones whose latest status is 'failed', OR full list if no item rows existed yet
          const existingItems = db
            .prepare(
              'SELECT recipient_id, recipient_name, phone, status FROM sms_delivery_items WHERE outbox_id = ? ORDER BY id ASC'
            )
            .all(outboxId) as unknown as Array<{
            recipient_id: number | null;
            recipient_name: string | null;
            phone: string;
            status: string;
          }>;

          if (existingItems.length === 0) {
            const res = resolveSmsRecipients({
              sms_audience_mode: 'local_group',
              sms_target_group: item.sms_target_group,
              sms_panel_group_id: null,
              extra_phones: item.extra_phones,
              excluded_recipient_ids: item.excluded_recipient_ids,
            });
            targets = res.active_recipients.map((r) => ({
              recipient_id: r.recipient_id,
              recipient_name: r.full_name,
              phone: r.phone,
            }));
          } else {
            const latestByPhone = new Map<
              string,
              { recipient_id: number | null; recipient_name: string | null; status: string }
            >();
            for (const rowItem of existingItems) {
              latestByPhone.set(rowItem.phone, rowItem);
            }
            for (const [phone, info] of latestByPhone.entries()) {
              if (info.status !== 'sent') {
                targets.push({
                  recipient_id: info.recipient_id,
                  recipient_name: info.recipient_name,
                  phone,
                });
              }
            }
          }
        } else {
          const res = resolveSmsRecipients({
            sms_audience_mode: 'local_group',
            sms_target_group: item.sms_target_group,
            sms_panel_group_id: null,
            extra_phones: item.extra_phones,
            excluded_recipient_ids: item.excluded_recipient_ids,
          });
          targets = res.active_recipients.map((r) => ({
            recipient_id: r.recipient_id,
            recipient_name: r.full_name,
            phone: r.phone,
          }));
        }

        if (targets.length > 0) {
          const startedAt = new Date().toISOString();
          const attemptNum = getNextAttemptNumber(outboxId, 'sms');
          const delInfo = db
            .prepare(
              `INSERT INTO dispatch_deliveries (
                outbox_id, channel, provider_name, status, audience_summary_fa,
                recipient_count, succeeded_count, failed_count, attempt_number, started_at
              ) VALUES (?, 'sms', ?, 'sending', ?, ?, 0, 0, ?, ?)`
            )
            .run(
              outboxId,
              smsCfg.provider,
              isRetry
                ? `تلاش مجدد شماره‌های ناموفق (${targets.length} نفر)`
                : buildSmsAudienceLabel(item, targets.length),
              targets.length,
              attemptNum,
              startedAt
            );
          const deliveryId = Number(delInfo.lastInsertRowid);

          const batchRes = await sendSmsToRecipients(targets, item.final_sms_text_fa);
          const sentAt = new Date().toISOString();
          const insertSmsItem = db.prepare(
            `INSERT INTO sms_delivery_items (
              delivery_id, outbox_id, recipient_id, recipient_name, phone,
              status, provider_message_id, error_message_fa, sent_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
          );
          for (const outcome of batchRes.items) {
            insertSmsItem.run(
              deliveryId,
              outboxId,
              outcome.recipient_id,
              outcome.recipient_name,
              outcome.phone,
              outcome.status,
              outcome.provider_message_id,
              outcome.error_message_fa,
              sentAt
            );
          }

          const delStatus =
            batchRes.failed_count === 0 && batchRes.succeeded_count > 0
              ? 'sent'
              : batchRes.succeeded_count > 0
              ? 'partially_sent'
              : 'failed';

          db.prepare(
            `UPDATE dispatch_deliveries SET
              status = ?, succeeded_count = ?, failed_count = ?,
              provider_message_ids_json = ?, raw_response_json = ?,
              error_message_fa = ?, finished_at = ?
             WHERE id = ?`
          ).run(
            delStatus,
            batchRes.succeeded_count,
            batchRes.failed_count,
            JSON.stringify(batchRes.provider_message_ids),
            sanitizeForStorage(batchRes.raw_responses),
            batchRes.error_message_fa,
            sentAt,
            deliveryId
          );
        }
      } else {
        // panel_group mode
        const alreadySentPanel = isRetry
          ? db
              .prepare(
                "SELECT id FROM dispatch_deliveries WHERE outbox_id = ? AND channel = 'sms' AND status = 'sent' LIMIT 1"
              )
              .get(outboxId)
          : undefined;

        if (!alreadySentPanel) {
          const startedAt = new Date().toISOString();
          const attemptNum = getNextAttemptNumber(outboxId, 'sms');
          const resRec = resolveSmsRecipients({
            sms_audience_mode: 'panel_group',
            sms_target_group: null,
            sms_panel_group_id: item.sms_panel_group_id,
            extra_phones: item.extra_phones,
            excluded_recipient_ids: [],
          });
          const extraTargets: SmsTargetRecipient[] = resRec.active_recipients.map((r) => ({
            recipient_id: null,
            recipient_name: r.full_name,
            phone: r.phone,
          }));

          const delInfo = db
            .prepare(
              `INSERT INTO dispatch_deliveries (
                outbox_id, channel, provider_name, status, audience_summary_fa,
                recipient_count, succeeded_count, failed_count, attempt_number, started_at
              ) VALUES (?, 'sms', ?, 'sending', ?, ?, 0, 0, ?, ?)`
            )
            .run(
              outboxId,
              smsCfg.provider,
              buildSmsAudienceLabel(item, extraTargets.length),
              1 + extraTargets.length,
              attemptNum,
              startedAt
            );
          const deliveryId = Number(delInfo.lastInsertRowid);

          const groupRes = await sendSmsToPanelGroup(
            item.sms_panel_group_id || '',
            item.final_sms_text_fa
          );
          let extraSucceeded = 0;
          let extraFailed = 0;
          const allErrors: string[] = [];
          if (groupRes.error_message_fa) allErrors.push(groupRes.error_message_fa);

          if (extraTargets.length > 0) {
            const extraRes = await sendSmsToRecipients(extraTargets, item.final_sms_text_fa);
            extraSucceeded = extraRes.succeeded_count;
            extraFailed = extraRes.failed_count;
            if (extraRes.error_message_fa) allErrors.push(extraRes.error_message_fa);
            const sentAt = new Date().toISOString();
            const insertSmsItem = db.prepare(
              `INSERT INTO sms_delivery_items (
                delivery_id, outbox_id, recipient_id, recipient_name, phone,
                status, provider_message_id, error_message_fa, sent_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
            );
            for (const o of extraRes.items) {
              insertSmsItem.run(
                deliveryId,
                outboxId,
                null,
                o.recipient_name,
                o.phone,
                o.status,
                o.provider_message_id,
                o.error_message_fa,
                sentAt
              );
            }
          }

          const totalSucc = (groupRes.ok ? 1 : 0) + extraSucceeded;
          const totalFail = (groupRes.ok ? 0 : 1) + extraFailed;
          const delStatus =
            totalFail === 0 ? 'sent' : totalSucc > 0 ? 'partially_sent' : 'failed';

          db.prepare(
            `UPDATE dispatch_deliveries SET
              status = ?, succeeded_count = ?, failed_count = ?,
              provider_message_ids_json = ?, raw_response_json = ?,
              error_message_fa = ?, finished_at = ?
             WHERE id = ?`
          ).run(
            delStatus,
            totalSucc,
            totalFail,
            JSON.stringify(groupRes.provider_message_ids),
            sanitizeForStorage(groupRes.raw_response),
            allErrors.length > 0 ? allErrors.join(' | ') : null,
            new Date().toISOString(),
            deliveryId
          );
        }
      }
    }

    const finalStatus = recalculateOutboxStatus(outboxId);
    writeAuditLog(
      actor,
      isRetry ? 'dispatch_retry_finished' : 'dispatch_finished',
      `پایان عملیات ارسال آیتم #${outboxId} با وضعیت نهایی: ${finalStatus}`
    );
  } catch (err) {
    db.prepare("UPDATE dispatch_outbox SET status = 'failed', updated_at = ? WHERE id = ?").run(
      new Date().toISOString(),
      outboxId
    );
    writeAuditLog(
      actor,
      'dispatch_error',
      `خطای بحرانی در ارسال آیتم #${outboxId}: ${err instanceof Error ? err.message : String(err)}`
    );
  }
}

export async function buildDeliveryReportWorkbook(filters: {
  channel?: string;
  status?: string;
  search?: string;
}): Promise<Buffer> {
  const where: string[] = ['1=1'];
  const params: Array<string | number> = [];

  if (filters.channel && filters.channel !== 'all') {
    where.push('d.channel = ?');
    params.push(filters.channel);
  }
  if (filters.status && filters.status !== 'all') {
    where.push('d.status = ?');
    params.push(filters.status);
  }
  if (filters.search) {
    where.push('(o.title_fa LIKE ? OR o.symbol LIKE ? OR d.audience_summary_fa LIKE ?)');
    const like = `%${filters.search}%`;
    params.push(like, like, like);
  }

  const deliveries = db
    .prepare(
      `SELECT d.*, o.title_fa, o.symbol, o.company_name_fa, o.source_type
       FROM dispatch_deliveries d
       JOIN dispatch_outbox o ON d.outbox_id = o.id
       WHERE ${where.join(' AND ')}
       ORDER BY d.id DESC
       LIMIT 2000`
    )
    .all(...params) as unknown as Array<Record<string, unknown>>;

  const statusMap: Record<string, string> = {
    sent: 'ارسال شده',
    partially_sent: 'ارسال ناقص',
    failed: 'ناموفق',
    sending: 'در حال ارسال',
    pending: 'در انتظار',
  };

  const wb = new ExcelJS.Workbook();
  wb.creator = 'Khuzestan Development Investment Platform';

  const wsSummary = wb.addWorksheet('خلاصه ارسال‌ها', {
    views: [{ rightToLeft: true }],
  });
  wsSummary.columns = [
    { header: 'شناسه ارسال', key: 'id', width: 14 },
    { header: 'تاریخ و ساعت (شمسی)', key: 'date', width: 22 },
    { header: 'نماد', key: 'symbol', width: 16 },
    { header: 'عنوان اطلاعیه', key: 'title', width: 42 },
    { header: 'کانال', key: 'channel', width: 14 },
    { header: 'سرویس‌دهنده', key: 'provider', width: 16 },
    { header: 'مخاطب', key: 'audience', width: 28 },
    { header: 'تعداد کل', key: 'total', width: 12 },
    { header: 'موفق', key: 'ok', width: 10 },
    { header: 'ناموفق', key: 'fail', width: 10 },
    { header: 'وضعیت', key: 'status', width: 16 },
    { header: 'تلاش شماره', key: 'attempt', width: 12 },
    { header: 'پیام خطا', key: 'error', width: 38 },
  ];
  wsSummary.getRow(1).font = { bold: true };

  for (const d of deliveries) {
    wsSummary.addRow({
      id: Number(d.id),
      date: isoToJalaliDateTime(String(d.started_at || '')),
      symbol: String(d.symbol || 'توسعه خوزستان'),
      title: String(d.title_fa || ''),
      channel: d.channel === 'bale' ? 'کانال بله' : 'پیامک',
      provider: String(d.provider_name || ''),
      audience: String(d.audience_summary_fa || ''),
      total: Number(d.recipient_count || 0),
      ok: Number(d.succeeded_count || 0),
      fail: Number(d.failed_count || 0),
      status: statusMap[String(d.status)] || String(d.status),
      attempt: Number(d.attempt_number || 1),
      error: String(d.error_message_fa || ''),
    });
  }

  const wsSms = wb.addWorksheet('جزئیات پیامک‌ها', {
    views: [{ rightToLeft: true }],
  });
  wsSms.columns = [
    { header: 'شناسه ارسال', key: 'delivery_id', width: 14 },
    { header: 'تاریخ ارسال (شمسی)', key: 'sent_at', width: 22 },
    { header: 'نماد', key: 'symbol', width: 16 },
    { header: 'عنوان', key: 'title', width: 38 },
    { header: 'نام گیرنده', key: 'name', width: 24 },
    { header: 'شماره موبایل', key: 'phone', width: 16 },
    { header: 'وضعیت', key: 'status', width: 18 },
    { header: 'شناسه پیامک', key: 'msg_id', width: 18 },
    { header: 'علت خطا', key: 'error', width: 36 },
  ];
  wsSms.getRow(1).font = { bold: true };

  const deliveryIds = deliveries.map((d) => Number(d.id));
  if (deliveryIds.length > 0) {
    const placeholders = deliveryIds.map(() => '?').join(',');
    const rawItems = db
      .prepare(
        `SELECT s.*, o.title_fa, o.symbol
         FROM sms_delivery_items s
         JOIN dispatch_outbox o ON s.outbox_id = o.id
         WHERE s.delivery_id IN (${placeholders})
         ORDER BY s.id DESC
         LIMIT 10000`
      )
      .all(...deliveryIds) as unknown as Array<Record<string, unknown>>;

    for (const s of rawItems) {
      wsSms.addRow({
        delivery_id: Number(s.delivery_id),
        sent_at: isoToJalaliDateTime(String(s.sent_at || '')),
        symbol: String(s.symbol || 'توسعه خوزستان'),
        title: String(s.title_fa || ''),
        name: String(s.recipient_name || ''),
        phone: String(s.phone || ''),
        status: s.status === 'sent' ? 'تحویل به اپراتور' : 'ناموفق',
        msg_id: String(s.provider_message_id || ''),
        error: String(s.error_message_fa || ''),
      });
    }
  }

  const arrayBuffer = await wb.xlsx.writeBuffer();
  return Buffer.from(arrayBuffer);
}
