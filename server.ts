import 'dotenv/config';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import multer from 'multer';
import ExcelJS from 'exceljs';
import {
  checkDatabaseHealth,
  createFullPortableZipBackup,
  createSqliteBackup,
  db,
  getCodalCacheStats,
  getMaskedSettings,
  getSetting,
  initDatabase,
  listBackups,
  resolveSafeBackupPath,
  SECRET_SETTING_KEYS,
  setSetting,
  writeAuditLog,
} from './server/services/db.ts';
import {
  assertProductionSecurityConfig,
  claimInitialAdminPassword,
  getAuthBootstrapState,
  issueAdminToken,
  requireAdminAuth,
  verifyAdminPassword,
  type AuthenticatedRequest,
} from './server/services/auth.ts';
import {
  cleanSmsForFeaturePhone,
  getTodayJalali,
  isoToJalaliDateTime,
  normalizeIranPhone,
  normalizePersianText,
  validateSmsText,
} from './server/services/persian.ts';
import {
  fetchAnnouncementContent,
  getCodalNetworkInfo,
  startCodalManualUpdate,
  startCodalSyncRange,
  testCodalConnection,
  validateCodalProxyUrl,
} from './server/services/codalService.ts';
import {
  formatInternalAnnouncement,
  getAiRuntimeStatus,
  getSummariesForSource,
  startCodalBatchSummarization,
  summarizeCodalAnnouncement,
  testAiConnection,
  validateAiBaseUrl,
} from './server/services/aiService.ts';
import {
  approveOutboxItem,
  getWorkbenchInbox,
  openWorkbenchItem,
  rejectOutboxItem,
  reopenOutboxItem,
  resolveSmsRecipients,
  serializeOutboxRow,
  updateOutboxDraft,
} from './server/services/approvalService.ts';
import {
  isBaleConfigured,
  sendBaleTestMessage,
  testBaleConnection,
} from './server/services/baleService.ts';
import { isSmsConfigured, sendTestSms } from './server/services/smsService.ts';
import {
  buildDeliveryReportWorkbook,
  startOutboxDispatch,
  startRetryFailedDispatch,
} from './server/services/dispatchService.ts';

// Initialize SQLite schema & seed watchlist on startup
initDatabase();

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(express.json({ limit: '4mb' }));

// Strict CORS allowlist (localhost, 127.0.0.1, same-host, configured APP_URL / LIARA_URL only — never wildcard *)
app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (origin) {
    const allowedAppUrl = (process.env.APP_URL || '').replace(/\/$/, '');
    const allowedLiaraUrl = (process.env.LIARA_URL || '').replace(/\/$/, '');
    const forwardedHost = String(req.headers['x-forwarded-host'] || '')
      .split(',')[0]
      .trim();
    const isLocal = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin);
    const isSameHost =
      (req.headers.host &&
        (origin === `https://${req.headers.host}` || origin === `http://${req.headers.host}`)) ||
      (forwardedHost &&
        (origin === `https://${forwardedHost}` || origin === `http://${forwardedHost}`));
    const isConfiguredApp = Boolean(
      (allowedAppUrl && origin === allowedAppUrl) ||
        (allowedLiaraUrl && origin === allowedLiaraUrl)
    );

    if (isLocal || isSameHost || isConfiguredApp) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    }
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
  }
  next();
});

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 },
});

// ==================== PUBLIC HEALTH & AUTH ROUTES ====================

app.get('/api/health', (_req, res) => {
  const dbHealth = checkDatabaseHealth();
  res.status(dbHealth.ok ? 200 : 503).json({
    status: dbHealth.ok ? 'ok' : 'degraded',
    database_ok: dbHealth.ok,
    persistent_storage: dbHealth.persistent_mount,
    today_jalali: getTodayJalali(),
    timestamp: new Date().toISOString(),
  });
});

app.get('/api/auth/status', (_req, res) => {
  res.json(getAuthBootstrapState());
});

app.post('/api/auth/setup', (req, res) => {
  const { password } = (req.body || {}) as { password?: string };
  const result = claimInitialAdminPassword(String(password || ''));
  if (!result.ok) {
    res.status(400).json({ detail: result.error_fa || 'خطا در تنظیم رمز عبور.' });
    return;
  }
  const { token, expires_in } = issueAdminToken();
  res.json({
    access_token: token,
    token_type: 'bearer',
    expires_in,
    ...getAuthBootstrapState(),
  });
});

app.post('/api/auth/login', (req, res) => {
  const state = getAuthBootstrapState();
  if (state.needs_setup) {
    res.status(400).json({ detail: 'ابتدا باید رمز عبور اولیه مدیر سامانه را تنظیم کنید.' });
    return;
  }
  const { password } = (req.body || {}) as { password?: string };
  if (!verifyAdminPassword(String(password || ''))) {
    res.status(401).json({ detail: 'رمز عبور واردشده نادرست است.' });
    return;
  }
  const { token, expires_in } = issueAdminToken();
  writeAuditLog('admin', 'admin_login', 'ورود موفق به پنل مدیریت');
  res.json({
    access_token: token,
    token_type: 'bearer',
    expires_in,
    ...getAuthBootstrapState(),
  });
});

// ==================== PROTECTED API ROUTER ====================
const api = express.Router();
api.use(requireAdminAuth);

api.get('/auth/me', (req: AuthenticatedRequest, res) => {
  res.json({
    actor: req.adminActor || 'admin',
    ...getAuthBootstrapState(),
  });
});

// ==================== DASHBOARD SUMMARY ====================
api.get('/dashboard/summary', (_req, res) => {
  const activeWatchlist = (
    db.prepare('SELECT COUNT(*) as cnt FROM watchlist_symbols WHERE is_active = 1').get() as {
      cnt: number;
    }
  ).cnt;
  const totalWatchlist = (
    db.prepare('SELECT COUNT(*) as cnt FROM watchlist_symbols').get() as { cnt: number }
  ).cnt;
  const coreRow = db
    .prepare('SELECT id, symbol, company_name_fa FROM watchlist_symbols WHERE is_core = 1 LIMIT 1')
    .get() as { id: number; symbol: string; company_name_fa: string } | undefined;

  const internalDrafts = (
    db
      .prepare("SELECT COUNT(*) as cnt FROM internal_announcements WHERE status IN ('draft', 'pending_approval')")
      .get() as { cnt: number }
  ).cnt;

  const shareholdersCount = (
    db
      .prepare("SELECT COUNT(*) as cnt FROM recipients WHERE is_active = 1 AND group_tag = 'shareholders'")
      .get() as { cnt: number }
  ).cnt;
  const managementCount = (
    db
      .prepare("SELECT COUNT(*) as cnt FROM recipients WHERE is_active = 1 AND group_tag = 'management'")
      .get() as { cnt: number }
  ).cnt;

  const totalCodal = (
    db.prepare('SELECT COUNT(*) as cnt FROM codal_announcements').get() as { cnt: number }
  ).cnt;
  const todayJalali = getTodayJalali();
  const codalToday = (
    db
      .prepare('SELECT COUNT(*) as cnt FROM codal_announcements WHERE publish_date_jalali LIKE ?')
      .get(`${todayJalali}%`) as { cnt: number }
  ).cnt;
  const latestSync = db
    .prepare('SELECT * FROM codal_sync_runs ORDER BY id DESC LIMIT 1')
    .get() as Record<string, unknown> | undefined;

  const summarizedCodal = (
    db
      .prepare("SELECT COUNT(DISTINCT source_id) as cnt FROM announcement_summaries WHERE source_type = 'codal' AND status = 'generated'")
      .get() as { cnt: number }
  ).cnt;
  const formattedInternal = (
    db
      .prepare("SELECT COUNT(DISTINCT source_id) as cnt FROM announcement_summaries WHERE source_type = 'internal' AND status = 'generated'")
      .get() as { cnt: number }
  ).cnt;

  const inboxItems = getWorkbenchInbox({});
  const pendingAdminReview = inboxItems.length;
  const approvedReady = (
    db.prepare("SELECT COUNT(*) as cnt FROM dispatch_outbox WHERE status = 'approved'").get() as {
      cnt: number;
    }
  ).cnt;
  const rejectedCount = (
    db.prepare("SELECT COUNT(*) as cnt FROM dispatch_outbox WHERE status = 'rejected'").get() as {
      cnt: number;
    }
  ).cnt;

  const balePostsSent = (
    db
      .prepare("SELECT COUNT(*) as cnt FROM dispatch_deliveries WHERE channel = 'bale' AND status = 'sent'")
      .get() as { cnt: number }
  ).cnt;
  const smsDeliveredCount = (
    db
      .prepare("SELECT COALESCE(SUM(succeeded_count), 0) as cnt FROM dispatch_deliveries WHERE channel = 'sms'")
      .get() as { cnt: number }
  ).cnt;
  const needsAttentionDispatches = (
    db
      .prepare("SELECT COUNT(*) as cnt FROM dispatch_outbox WHERE status IN ('failed', 'partially_sent')")
      .get() as { cnt: number }
  ).cnt;

  const backups = listBackups();
  const latestBackup = backups[0] || null;
  const authState = getAuthBootstrapState();
  const aiStatus = getAiRuntimeStatus();
  const aiReady = aiStatus.is_configured;
  const baleReady = isBaleConfigured();
  const smsReady = isSmsConfigured();

  const readinessChecklist = [
    {
      id: 'password',
      label: 'امنیت رمز عبور مدیر سامانه',
      ok: !authState.is_default_password,
      detail: authState.is_default_password
        ? 'رمز پیش‌فرض فعال است؛ لطفاً آن را تغییر دهید'
        : 'رمز عبور اختصاصی تنظیم شده است',
    },
    {
      id: 'core_symbol',
      label: 'تعیین نماد کدالی شرکت سرمایه‌گذاری توسعه خوزستان',
      ok: Boolean(coreRow?.symbol && coreRow.symbol.trim().length > 0),
      detail: coreRow?.symbol?.trim()
        ? `نماد ثبت‌شده: ${coreRow.symbol}`
        : 'در صفحه واچ‌لیست، نماد دقیق کدالی شرکت را ثبت کنید',
    },
    {
      id: 'codal_sync',
      label: 'همگام‌سازی زنده با سامانه کدال',
      ok: Boolean(latestSync && latestSync.status !== 'failed'),
      detail: latestSync
        ? `آخرین همگام‌سازی: ${isoToJalaliDateTime(String(latestSync.started_at || ''))}`
        : 'هنوز همگام‌سازی کدال انجام نشده است',
    },
    {
      id: 'ai_engine',
      label: 'پیکربندی موتور خلاصه‌سازی هوش مصنوعی',
      ok: aiReady,
      detail: aiReady
        ? `${aiStatus.provider_label_fa} · مدل: ${aiStatus.model_name || 'پیش‌فرض'}`
        : aiStatus.provider === 'gemini'
        ? 'کلید GEMINI_API_KEY در تنظیمات سرور ثبت نشده است (یا ارائه‌دهنده را روی لیارا AI / OpenAI-Compatible تنظیم کنید)'
        : 'تنظیمات AI_BASE_URL، AI_API_KEY و AI_MODEL کامل نیست',
    },
    {
      id: 'bale_channel',
      label: 'پیکربندی ربات و کانال بله',
      ok: baleReady,
      detail: baleReady
        ? `کانال مقصد: ${getSetting('bale_channel_id')}`
        : 'توکن ربات و شناسه کانال بله در تنظیمات ثبت نشده است',
    },
    {
      id: 'sms_panel',
      label: 'پیکربندی وب‌سرویس پنل پیامکی',
      ok: smsReady,
      detail: smsReady
        ? `سرویس‌دهنده: ${getSetting('sms_provider') || 'kavenegar'}`
        : 'اطلاعات پنل پیامکی در صفحه تنظیمات وارد نشده است',
    },
    {
      id: 'backup',
      label: 'وجود نسخه پشتیبان محلی',
      ok: Boolean(latestBackup),
      detail: latestBackup
        ? `آخرین بکاپ: ${latestBackup.created_at_jalali}`
        : 'هنوز بکاپ محلی گرفته نشده است',
    },
  ];

  res.json({
    metrics: {
      active_watchlist_count: activeWatchlist,
      total_watchlist_count: totalWatchlist,
      internal_pending_count: internalDrafts,
      recipients_total: shareholdersCount + managementCount,
      recipients_shareholders: shareholdersCount,
      recipients_management: managementCount,
      codal_total_count: totalCodal,
      codal_today_count: codalToday,
      summarized_codal_count: summarizedCodal,
      formatted_internal_count: formattedInternal,
      pending_admin_review_count: pendingAdminReview,
      approved_ready_to_send_count: approvedReady,
      rejected_count: rejectedCount,
      bale_posts_sent: balePostsSent,
      sms_delivered_count: smsDeliveredCount,
      needs_attention_dispatches: needsAttentionDispatches,
      latest_backup: latestBackup,
      latest_sync: latestSync
        ? {
            id: Number(latestSync.id),
            status: String(latestSync.status),
            started_at_jalali: isoToJalaliDateTime(String(latestSync.started_at || '')),
            new_items_count: Number(latestSync.new_items_count || 0),
          }
        : null,
    },
    integrations: {
      codal: {
        status: 'connected',
        label: 'متصل و فعال (دریافت زنده)',
        detail: `${totalCodal} اطلاعیه آرشیوشده`,
      },
      ai: {
        status: aiReady ? 'connected' : 'needs_config',
        label: aiReady ? `متصل و آماده (${aiStatus.provider_label_fa})` : 'نیاز به پیکربندی سرویس هوش مصنوعی',
        detail: `${summarizedCodal + formattedInternal} خلاصه تولیدشده (${aiStatus.model_name || 'بدون مدل'})`,
      },
      bale: {
        status: baleReady ? 'connected' : 'needs_config',
        label: baleReady ? 'پیکربندی شده' : 'نیاز به توکن و شناسه کانال',
        detail: baleReady ? getSetting('bale_channel_id') : 'در بخش تنظیمات پیکربندی کنید',
      },
      sms: {
        status: smsReady ? 'connected' : 'needs_config',
        label: smsReady ? 'پیکربندی شده' : 'نیاز به تنظیمات پنل پیامکی',
        detail: smsReady ? `سرویس: ${getSetting('sms_provider')}` : 'در بخش تنظیمات پیکربندی کنید',
      },
    },
    readiness_checklist: readinessChecklist,
    is_default_password: authState.is_default_password,
  });
});

// ==================== WATCHLIST SYMBOLS ====================
api.get('/watchlist', (req, res) => {
  const search = String(req.query.search || '').trim();
  const rows = (
    search
      ? db
          .prepare(
            `SELECT * FROM watchlist_symbols
             WHERE symbol LIKE ? OR company_name_fa LIKE ?
             ORDER BY is_core DESC, id ASC`
          )
          .all(`%${search}%`, `%${search}%`)
      : db.prepare('SELECT * FROM watchlist_symbols ORDER BY is_core DESC, id ASC').all()
  ) as unknown as Array<Record<string, unknown>>;

  res.json(
    rows.map((r) => ({
      id: Number(r.id),
      symbol: String(r.symbol || ''),
      company_name_fa: String(r.company_name_fa || ''),
      is_core: Boolean(r.is_core),
      is_active: Boolean(r.is_active),
      created_at: String(r.created_at),
    }))
  );
});

api.post('/watchlist', (req: AuthenticatedRequest, res) => {
  const { symbol, company_name_fa } = (req.body || {}) as {
    symbol?: string;
    company_name_fa?: string;
  };
  const comp = normalizePersianText(company_name_fa);
  const sym = normalizePersianText(symbol);
  if (!comp) {
    res.status(400).json({ detail: 'نام فارسی شرکت الزامی است.' });
    return;
  }
  const now = new Date().toISOString();
  const info = db
    .prepare(
      'INSERT INTO watchlist_symbols (symbol, company_name_fa, is_core, is_active, created_at) VALUES (?, ?, 0, 1, ?)'
    )
    .run(sym, comp, now);
  writeAuditLog(req.adminActor || 'admin', 'watchlist_added', `افزودن نماد جدید: ${sym || comp}`);
  res.status(201).json({
    id: Number(info.lastInsertRowid),
    symbol: sym,
    company_name_fa: comp,
    is_core: false,
    is_active: true,
    created_at: now,
  });
});

api.put('/watchlist/:id', (req: AuthenticatedRequest, res) => {
  const id = Number(req.params.id);
  const existing = db
    .prepare('SELECT * FROM watchlist_symbols WHERE id = ?')
    .get(id) as Record<string, unknown> | undefined;
  if (!existing) {
    res.status(404).json({ detail: 'نماد مورد نظر یافت نشد.' });
    return;
  }
  const { symbol, company_name_fa, is_active } = (req.body || {}) as {
    symbol?: string;
    company_name_fa?: string;
    is_active?: boolean;
  };
  const nextSym =
    symbol !== undefined ? normalizePersianText(symbol) : String(existing.symbol || '');
  const nextComp =
    company_name_fa !== undefined
      ? normalizePersianText(company_name_fa)
      : String(existing.company_name_fa || '');
  if (!nextComp) {
    res.status(400).json({ detail: 'نام فارسی شرکت نمی‌تواند خالی باشد.' });
    return;
  }
  const nextActive = is_active !== undefined ? (is_active ? 1 : 0) : Number(existing.is_active);
  db.prepare(
    'UPDATE watchlist_symbols SET symbol = ?, company_name_fa = ?, is_active = ? WHERE id = ?'
  ).run(nextSym, nextComp, nextActive, id);

  writeAuditLog(req.adminActor || 'admin', 'watchlist_updated', `ویرایش نماد #${id}: ${nextSym} - ${nextComp}`);
  res.json({
    id,
    symbol: nextSym,
    company_name_fa: nextComp,
    is_core: Boolean(existing.is_core),
    is_active: Boolean(nextActive),
    created_at: String(existing.created_at),
  });
});

api.delete('/watchlist/:id', (req: AuthenticatedRequest, res) => {
  const id = Number(req.params.id);
  const existing = db
    .prepare('SELECT * FROM watchlist_symbols WHERE id = ?')
    .get(id) as { is_core?: number; symbol?: string; company_name_fa?: string } | undefined;
  if (!existing) {
    res.status(404).json({ detail: 'نماد مورد نظر یافت نشد.' });
    return;
  }
  if (existing.is_core) {
    res.status(400).json({ detail: 'امکان حذف شرکت اصلی (توسعه خوزستان) وجود ندارد.' });
    return;
  }
  db.prepare('DELETE FROM watchlist_symbols WHERE id = ?').run(id);
  writeAuditLog(
    req.adminActor || 'admin',
    'watchlist_deleted',
    `حذف نماد از واچ‌لیست: ${existing.symbol || existing.company_name_fa}`
  );
  res.json({ ok: true });
});

// ==================== INTERNAL ANNOUNCEMENTS ====================
api.get('/internal-announcements', (req, res) => {
  const status = String(req.query.status || '').trim();
  const group = String(req.query.target_group || '').trim();
  const where: string[] = ['1=1'];
  const params: string[] = [];
  if (status && status !== 'all') {
    where.push('i.status = ?');
    params.push(status);
  }
  if (group && group !== 'all') {
    where.push('i.target_group = ?');
    params.push(group);
  }
  const rows = db
    .prepare(
      `SELECT i.*,
              (SELECT COUNT(*) FROM announcement_summaries s WHERE s.source_type = 'internal' AND s.source_id = i.id AND s.status = 'generated') as summary_count
       FROM internal_announcements i
       WHERE ${where.join(' AND ')}
       ORDER BY i.updated_at DESC, i.id DESC`
    )
    .all(...params) as unknown as Array<Record<string, unknown>>;

  res.json(
    rows.map((r) => ({
      id: Number(r.id),
      title: String(r.title),
      body_fa: String(r.body_fa),
      target_group: String(r.target_group),
      status: String(r.status),
      has_summary: Number(r.summary_count || 0) > 0,
      created_at: String(r.created_at),
      updated_at: String(r.updated_at),
      created_at_jalali: isoToJalaliDateTime(String(r.created_at)),
      updated_at_jalali: isoToJalaliDateTime(String(r.updated_at)),
    }))
  );
});

api.post('/internal-announcements', (req: AuthenticatedRequest, res) => {
  const { title, body_fa, target_group, status } = (req.body || {}) as {
    title?: string;
    body_fa?: string;
    target_group?: string;
    status?: string;
  };
  const cleanTitle = normalizePersianText(title);
  const cleanBody = String(body_fa || '').trim();
  if (!cleanTitle || !cleanBody) {
    res.status(400).json({ detail: 'عنوان و متن اطلاعیه داخلی الزامی است.' });
    return;
  }
  const validGroup = ['all', 'shareholders', 'management'].includes(String(target_group))
    ? String(target_group)
    : 'all';
  const validStatus = ['draft', 'pending_approval'].includes(String(status))
    ? String(status)
    : 'draft';

  const now = new Date().toISOString();
  const info = db
    .prepare(
      'INSERT INTO internal_announcements (title, body_fa, target_group, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)'
    )
    .run(cleanTitle, cleanBody, validGroup, validStatus, now, now);

  writeAuditLog(req.adminActor || 'admin', 'internal_created', `ایجاد اطلاعیه داخلی: ${cleanTitle}`);
  res.status(201).json({
    id: Number(info.lastInsertRowid),
    title: cleanTitle,
    body_fa: cleanBody,
    target_group: validGroup,
    status: validStatus,
    has_summary: false,
    created_at: now,
    updated_at: now,
    created_at_jalali: isoToJalaliDateTime(now),
    updated_at_jalali: isoToJalaliDateTime(now),
  });
});

api.put('/internal-announcements/:id', (req: AuthenticatedRequest, res) => {
  const id = Number(req.params.id);
  const existing = db
    .prepare('SELECT * FROM internal_announcements WHERE id = ?')
    .get(id) as Record<string, unknown> | undefined;
  if (!existing) {
    res.status(404).json({ detail: 'اطلاعیه داخلی یافت نشد.' });
    return;
  }
  const { title, body_fa, target_group, status } = (req.body || {}) as {
    title?: string;
    body_fa?: string;
    target_group?: string;
    status?: string;
  };
  const nextTitle = title !== undefined ? normalizePersianText(title) : String(existing.title);
  const nextBody = body_fa !== undefined ? String(body_fa).trim() : String(existing.body_fa);
  if (!nextTitle || !nextBody) {
    res.status(400).json({ detail: 'عنوان و متن اطلاعیه نمی‌تواند خالی باشد.' });
    return;
  }
  const nextGroup =
    target_group && ['all', 'shareholders', 'management'].includes(target_group)
      ? target_group
      : String(existing.target_group);
  const nextStatus =
    status && ['draft', 'pending_approval', 'approved', 'sent'].includes(status)
      ? status
      : String(existing.status);
  const now = new Date().toISOString();

  db.prepare(
    'UPDATE internal_announcements SET title = ?, body_fa = ?, target_group = ?, status = ?, updated_at = ? WHERE id = ?'
  ).run(nextTitle, nextBody, nextGroup, nextStatus, now, id);

  writeAuditLog(req.adminActor || 'admin', 'internal_updated', `ویرایش اطلاعیه داخلی #${id}`);
  res.json({
    id,
    title: nextTitle,
    body_fa: nextBody,
    target_group: nextGroup,
    status: nextStatus,
    created_at: String(existing.created_at),
    updated_at: now,
    created_at_jalali: isoToJalaliDateTime(String(existing.created_at)),
    updated_at_jalali: isoToJalaliDateTime(now),
  });
});

api.delete('/internal-announcements/:id', (req: AuthenticatedRequest, res) => {
  const id = Number(req.params.id);
  const info = db.prepare('DELETE FROM internal_announcements WHERE id = ?').run(id);
  if (Number(info.changes) === 0) {
    res.status(404).json({ detail: 'اطلاعیه داخلی یافت نشد.' });
    return;
  }
  writeAuditLog(req.adminActor || 'admin', 'internal_deleted', `حذف اطلاعیه داخلی #${id}`);
  res.json({ ok: true });
});

// ==================== RECIPIENTS & EXCEL/CSV IMPORT ====================
api.get('/recipients', (req, res) => {
  const group = String(req.query.group_tag || '').trim();
  const search = String(req.query.search || '').trim();
  const where: string[] = ['1=1'];
  const params: string[] = [];
  if (group && group !== 'all') {
    where.push('group_tag = ?');
    params.push(group);
  }
  if (search) {
    where.push('(full_name LIKE ? OR phone LIKE ? OR shareholder_code LIKE ?)');
    const like = `%${search}%`;
    params.push(like, like, like);
  }
  const rows = db
    .prepare(`SELECT * FROM recipients WHERE ${where.join(' AND ')} ORDER BY id DESC`)
    .all(...params) as unknown as Array<Record<string, unknown>>;

  res.json(
    rows.map((r) => ({
      id: Number(r.id),
      full_name: String(r.full_name),
      phone: String(r.phone),
      group_tag: String(r.group_tag),
      shareholder_code: r.shareholder_code ? String(r.shareholder_code) : null,
      is_active: Boolean(r.is_active),
      created_at: String(r.created_at),
    }))
  );
});

api.post('/recipients', (req: AuthenticatedRequest, res) => {
  const { full_name, phone, group_tag, shareholder_code } = (req.body || {}) as {
    full_name?: string;
    phone?: string;
    group_tag?: string;
    shareholder_code?: string;
  };
  const name = normalizePersianText(full_name);
  const normPhone = normalizeIranPhone(phone);
  if (!name) {
    res.status(400).json({ detail: 'نام و نام خانوادگی مخاطب الزامی است.' });
    return;
  }
  if (!normPhone) {
    res.status(400).json({ detail: 'شماره موبایل معتبر نیست. فرمت صحیح: 09xxxxxxxxx' });
    return;
  }
  const group = group_tag === 'management' ? 'management' : 'shareholders';
  const code = shareholder_code ? normalizePersianText(shareholder_code) : null;
  const now = new Date().toISOString();

  try {
    const info = db
      .prepare(
        'INSERT INTO recipients (full_name, phone, group_tag, shareholder_code, is_active, created_at) VALUES (?, ?, ?, ?, 1, ?)'
      )
      .run(name, normPhone, group, code, now);
    writeAuditLog(req.adminActor || 'admin', 'recipient_added', `افزودن مخاطب: ${name} (${normPhone})`);
    res.status(201).json({
      id: Number(info.lastInsertRowid),
      full_name: name,
      phone: normPhone,
      group_tag: group,
      shareholder_code: code,
      is_active: true,
      created_at: now,
    });
  } catch {
    res.status(409).json({ detail: 'این شماره موبایل قبلاً در فهرست مخاطبین ثبت شده است.' });
  }
});

api.put('/recipients/:id', (req: AuthenticatedRequest, res) => {
  const id = Number(req.params.id);
  const existing = db
    .prepare('SELECT * FROM recipients WHERE id = ?')
    .get(id) as Record<string, unknown> | undefined;
  if (!existing) {
    res.status(404).json({ detail: 'مخاطب مورد نظر یافت نشد.' });
    return;
  }
  const { full_name, phone, group_tag, shareholder_code, is_active } = (req.body || {}) as {
    full_name?: string;
    phone?: string;
    group_tag?: string;
    shareholder_code?: string | null;
    is_active?: boolean;
  };
  const nextName =
    full_name !== undefined ? normalizePersianText(full_name) : String(existing.full_name);
  const nextPhone = phone !== undefined ? normalizeIranPhone(phone) : String(existing.phone);
  if (!nextName || !nextPhone) {
    res.status(400).json({ detail: 'نام یا شماره موبایل معتبر نیست.' });
    return;
  }
  const nextGroup =
    group_tag === 'management' || group_tag === 'shareholders'
      ? group_tag
      : String(existing.group_tag);
  const nextCode =
    shareholder_code !== undefined
      ? shareholder_code
        ? normalizePersianText(shareholder_code)
        : null
      : (existing.shareholder_code as string | null);
  const nextActive = is_active !== undefined ? (is_active ? 1 : 0) : Number(existing.is_active);

  try {
    db.prepare(
      'UPDATE recipients SET full_name = ?, phone = ?, group_tag = ?, shareholder_code = ?, is_active = ? WHERE id = ?'
    ).run(nextName, nextPhone, nextGroup, nextCode, nextActive, id);
    res.json({
      id,
      full_name: nextName,
      phone: nextPhone,
      group_tag: nextGroup,
      shareholder_code: nextCode,
      is_active: Boolean(nextActive),
      created_at: String(existing.created_at),
    });
  } catch {
    res.status(409).json({ detail: 'شماره موبایل واردشده تکراری است.' });
  }
});

api.delete('/recipients/:id', (req: AuthenticatedRequest, res) => {
  const id = Number(req.params.id);
  const info = db.prepare('DELETE FROM recipients WHERE id = ?').run(id);
  if (Number(info.changes) === 0) {
    res.status(404).json({ detail: 'مخاطب مورد نظر یافت نشد.' });
    return;
  }
  writeAuditLog(req.adminActor || 'admin', 'recipient_deleted', `حذف مخاطب #${id}`);
  res.json({ ok: true });
});

api.post('/recipients/import', upload.single('file'), async (req: AuthenticatedRequest, res) => {
  if (!req.file) {
    res.status(400).json({ detail: 'هیچ فایلی برای بارگذاری ارسال نشده است.' });
    return;
  }

  try {
    const rows: Array<Record<string, unknown>> = [];
    const origName = (req.file.originalname || '').toLowerCase();

    if (origName.endsWith('.csv')) {
      const csvText = req.file.buffer.toString('utf8').replace(/^\uFEFF/, '');
      const lines = csvText
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l.length > 0);
      if (lines.length < 2) {
        res.status(400).json({ detail: 'فایل CSV خالی است یا فقط سرستون دارد.' });
        return;
      }
      const sep = lines[0].includes(';') && !lines[0].includes(',') ? ';' : ',';
      const parseCsvLine = (line: string): string[] => {
        const out: string[] = [];
        let cur = '';
        let inQuotes = false;
        for (let i = 0; i < line.length; i++) {
          const ch = line[i];
          if (ch === '"') {
            inQuotes = !inQuotes;
          } else if (ch === sep && !inQuotes) {
            out.push(cur.trim());
            cur = '';
          } else {
            cur += ch;
          }
        }
        out.push(cur.trim());
        return out;
      };
      const headers = parseCsvLine(lines[0]);
      for (let i = 1; i < lines.length; i++) {
        const cols = parseCsvLine(lines[i]);
        const obj: Record<string, unknown> = {};
        headers.forEach((h, idx) => {
          obj[h] = cols[idx] ?? '';
        });
        rows.push(obj);
      }
    } else {
      const workbook = new ExcelJS.Workbook();
      const inputBuf = req.file.buffer as unknown as Parameters<typeof workbook.xlsx.load>[0];
      await workbook.xlsx.load(inputBuf);
      const sheet = workbook.worksheets[0];
      if (!sheet || sheet.rowCount < 2) {
        res.status(400).json({ detail: 'فایل اکسل خالی است.' });
        return;
      }
      const headers: string[] = [];
      sheet.getRow(1).eachCell({ includeEmpty: true }, (cell, colNum) => {
        headers[colNum] = String(cell.text ?? cell.value ?? '').trim();
      });
      for (let r = 2; r <= sheet.rowCount; r++) {
        const rowObj: Record<string, unknown> = {};
        let hasAny = false;
        sheet.getRow(r).eachCell({ includeEmpty: false }, (cell, colNum) => {
          const key = headers[colNum];
          if (key) {
            const val = String(cell.text ?? cell.value ?? '').trim();
            if (val) hasAny = true;
            rowObj[key] = val;
          }
        });
        if (hasAny) rows.push(rowObj);
      }
    }

    let imported = 0;
    let skippedDuplicates = 0;
    let invalid = 0;
    const invalidRows: Array<{ row_number: number; reason: string; raw_phone: string }> = [];

    const checkPhone = db.prepare('SELECT id FROM recipients WHERE phone = ?');
    const insertRec = db.prepare(
      'INSERT INTO recipients (full_name, phone, group_tag, shareholder_code, is_active, created_at) VALUES (?, ?, ?, ?, 1, ?)'
    );
    const now = new Date().toISOString();

    const pickField = (row: Record<string, unknown>, candidates: string[]): string => {
      for (const key of Object.keys(row)) {
        const normKey = normalizePersianText(key).toLowerCase().replace(/[\s_-]+/g, '');
        for (const cand of candidates) {
          if (normKey === cand || normKey.includes(cand)) {
            return String(row[key] ?? '').trim();
          }
        }
      }
      return '';
    };

    rows.forEach((row, idx) => {
      const rowNum = idx + 2;
      const rawName = normalizePersianText(
        pickField(row, ['نامونامخانوادگی', 'نام', 'fullname', 'name'])
      );
      const rawPhone = pickField(row, ['شمارهموبایل', 'موبایل', 'تلفن', 'شماره', 'phone', 'mobile']);
      const rawGroup = normalizePersianText(pickField(row, ['گروه', 'group', 'grouptag', 'دسته']));
      const rawCode = normalizePersianText(
        pickField(row, ['کدسهامداری', 'سهامداری', 'shareholdercode', 'code'])
      );

      const normPhone = normalizeIranPhone(rawPhone);
      if (!rawName || !normPhone) {
        invalid += 1;
        invalidRows.push({
          row_number: rowNum,
          raw_phone: rawPhone,
          reason: !rawName ? 'نام خالی است' : 'شماره موبایل معتبر نیست',
        });
        return;
      }

      const exists = checkPhone.get(normPhone);
      if (exists) {
        skippedDuplicates += 1;
        return;
      }

      const groupTag = /مدیر|management/i.test(rawGroup) ? 'management' : 'shareholders';
      insertRec.run(rawName, normPhone, groupTag, rawCode || null, now);
      imported += 1;
    });

    writeAuditLog(
      req.adminActor || 'admin',
      'recipients_imported',
      `ورود گروهی مخاطبین: ${imported} ثبت شد، ${skippedDuplicates} تکراری، ${invalid} نامعتبر`
    );

    res.json({
      total_rows: rows.length,
      imported_count: imported,
      skipped_duplicates_count: skippedDuplicates,
      invalid_count: invalid,
      invalid_rows: invalidRows.slice(0, 50),
    });
  } catch (err) {
    res.status(400).json({
      detail: `خطا در خواندن فایل CSV/Excel: ${err instanceof Error ? err.message : 'فرمت نامعتبر'}`,
    });
  }
});

// ==================== CODAL LIVE SYNC & ARCHIVE ====================
api.post('/codal/test-connection', async (req: AuthenticatedRequest, res) => {
  const { test_symbol, override_proxy_url, timeout_ms } = (req.body || {}) as {
    test_symbol?: string;
    override_proxy_url?: string;
    timeout_ms?: number;
  };
  try {
    const result = await testCodalConnection({
      test_symbol: test_symbol ? String(test_symbol) : undefined,
      override_proxy_url: override_proxy_url ? String(override_proxy_url) : undefined,
      timeout_ms: timeout_ms !== undefined ? Number(timeout_ms) : undefined,
    });
    writeAuditLog(
      req.adminActor || 'admin',
      'codal_connection_tested',
      result.ok
        ? `تست اتصال زنده کدال موفق بود (HTTP ${result.http_status}، ${result.latency_ms}ms)`
        : `تست اتصال کدال ناموفق بود [${result.category}]: ${result.summary_fa}`
    );
    res.json(result);
  } catch (err) {
    res.status(500).json({
      detail: err instanceof Error ? err.message : 'خطای غیرمنتظره در تست اتصال کدال',
    });
  }
});

api.post('/codal/sync/range', (req: AuthenticatedRequest, res) => {
  const { from_date_jalali, to_date_jalali, symbol_ids } = (req.body || {}) as {
    from_date_jalali?: string;
    to_date_jalali?: string;
    symbol_ids?: number[];
  };
  try {
    const result = startCodalSyncRange(
      String(from_date_jalali || ''),
      String(to_date_jalali || ''),
      Array.isArray(symbol_ids) ? symbol_ids.map(Number) : undefined,
      'date_range',
      req.adminActor || 'admin'
    );
    res.json(result);
  } catch (err) {
    res.status(400).json({ detail: err instanceof Error ? err.message : 'خطا در شروع همگام‌سازی' });
  }
});

api.post('/codal/sync/update', (req: AuthenticatedRequest, res) => {
  const { symbol_ids } = (req.body || {}) as { symbol_ids?: number[] };
  try {
    const result = startCodalManualUpdate(
      Array.isArray(symbol_ids) ? symbol_ids.map(Number) : undefined,
      req.adminActor || 'admin'
    );
    res.json(result);
  } catch (err) {
    res.status(400).json({ detail: err instanceof Error ? err.message : 'خطا در شروع آپدیت کدال' });
  }
});

function serializeSyncRun(r: Record<string, unknown>) {
  let errors: unknown[] = [];
  let symbols: string[] = [];
  try {
    errors = JSON.parse(String(r.error_log_json || '[]'));
  } catch {
    errors = [];
  }
  try {
    symbols = JSON.parse(String(r.symbols_requested_json || '[]'));
  } catch {
    symbols = [];
  }
  return {
    id: Number(r.id),
    mode: String(r.mode),
    from_date_jalali: String(r.from_date_jalali),
    to_date_jalali: String(r.to_date_jalali),
    symbols_requested: symbols,
    status: String(r.status),
    total_symbols: Number(r.total_symbols || 0),
    processed_symbols: Number(r.processed_symbols || 0),
    current_symbol: r.current_symbol ? String(r.current_symbol) : null,
    new_items_count: Number(r.new_items_count || 0),
    duplicate_items_count: Number(r.duplicate_items_count || 0),
    failed_symbols_count: Number(r.failed_symbols_count || 0),
    error_log: errors,
    started_at: String(r.started_at),
    started_at_jalali: isoToJalaliDateTime(String(r.started_at)),
    finished_at: r.finished_at ? String(r.finished_at) : null,
    finished_at_jalali: r.finished_at ? isoToJalaliDateTime(String(r.finished_at)) : null,
  };
}

api.get('/codal/sync/runs', (_req, res) => {
  const rows = db
    .prepare('SELECT * FROM codal_sync_runs ORDER BY id DESC LIMIT 30')
    .all() as unknown as Array<Record<string, unknown>>;
  res.json(rows.map(serializeSyncRun));
});

api.get('/codal/sync/runs/:runId', (req, res) => {
  const row = db
    .prepare('SELECT * FROM codal_sync_runs WHERE id = ?')
    .get(Number(req.params.runId)) as Record<string, unknown> | undefined;
  if (!row) {
    res.status(404).json({ detail: 'گزارش همگام‌سازی یافت نشد.' });
    return;
  }
  res.json(serializeSyncRun(row));
});

api.get('/codal/announcements', (req, res) => {
  const page = Math.max(1, Number(req.query.page || 1));
  const pageSize = Math.min(100, Math.max(1, Number(req.query.page_size || 25)));
  const search = String(req.query.search || '').trim();
  const symbol = String(req.query.symbol || '').trim();
  const coreOnly = req.query.core_only === 'true';
  const fromDate = String(req.query.from_date_jalali || '').trim();
  const toDate = String(req.query.to_date_jalali || '').trim();
  const contentStatus = String(req.query.content_status || '').trim();
  const summaryStatus = String(req.query.summary_status || '').trim();
  const announcementType = String(req.query.announcement_type_fa || '').trim();

  const where: string[] = ['1=1'];
  const params: Array<string | number> = [];

  if (search) {
    where.push('(c.title LIKE ? OR c.symbol LIKE ? OR c.company_name_fa LIKE ? OR c.tracing_no LIKE ?)');
    const like = `%${search}%`;
    params.push(like, like, like, like);
  }
  if (symbol) {
    where.push('c.symbol = ?');
    params.push(symbol);
  }
  if (coreOnly) {
    where.push('COALESCE(w.is_core, 0) = 1');
  }
  if (fromDate) {
    where.push('SUBSTR(c.publish_date_jalali, 1, 10) >= ?');
    params.push(fromDate);
  }
  if (toDate) {
    where.push('SUBSTR(c.publish_date_jalali, 1, 10) <= ?');
    params.push(toDate);
  }
  if (contentStatus && contentStatus !== 'all') {
    where.push('c.content_status = ?');
    params.push(contentStatus);
  }
  if (summaryStatus && summaryStatus !== 'all') {
    where.push('c.summary_status = ?');
    params.push(summaryStatus);
  }
  if (announcementType) {
    where.push('s.announcement_type_fa LIKE ?');
    params.push(`%${announcementType}%`);
  }

  const baseFrom = `
    FROM codal_announcements c
    LEFT JOIN watchlist_symbols w ON c.watchlist_symbol_id = w.id
    LEFT JOIN announcement_summaries s
      ON s.source_type = 'codal' AND s.source_id = c.id AND s.is_latest = 1
    WHERE ${where.join(' AND ')}
  `;

  const total = (
    db.prepare(`SELECT COUNT(*) as cnt ${baseFrom}`).get(...params) as { cnt: number }
  ).cnt;

  const rows = db
    .prepare(
      `SELECT c.id, c.tracing_no, c.watchlist_symbol_id, c.symbol, c.company_name_fa, c.title,
              c.letter_code, c.publish_date_jalali, c.sent_date_jalali, c.publish_date_iso,
              c.codal_url, c.has_html, c.has_pdf, c.has_excel, c.pdf_url, c.excel_url,
              c.content_status, c.content_error, c.summary_status, c.fetched_at,
              COALESCE(w.is_core, 0) as is_core,
              s.announcement_type_fa, s.status as latest_summary_status
       ${baseFrom}
       ORDER BY c.publish_date_iso DESC, c.id DESC
       LIMIT ? OFFSET ?`
    )
    .all(...params, pageSize, (page - 1) * pageSize) as unknown as Array<Record<string, unknown>>;

  res.json({
    total,
    page,
    page_size: pageSize,
    items: rows.map((r) => ({
      id: Number(r.id),
      tracing_no: String(r.tracing_no),
      watchlist_symbol_id: r.watchlist_symbol_id ? Number(r.watchlist_symbol_id) : null,
      symbol: String(r.symbol || ''),
      company_name_fa: String(r.company_name_fa || ''),
      is_core: Boolean(r.is_core),
      title: String(r.title || ''),
      letter_code: r.letter_code ? String(r.letter_code) : null,
      publish_date_jalali: String(r.publish_date_jalali || ''),
      sent_date_jalali: r.sent_date_jalali ? String(r.sent_date_jalali) : null,
      codal_url: String(r.codal_url || ''),
      has_html: Boolean(r.has_html),
      has_pdf: Boolean(r.has_pdf),
      has_excel: Boolean(r.has_excel),
      pdf_url: r.pdf_url ? String(r.pdf_url) : null,
      excel_url: r.excel_url ? String(r.excel_url) : null,
      content_status: String(r.content_status || 'not_fetched'),
      content_error: r.content_error ? String(r.content_error) : null,
      summary_status: String(r.summary_status || 'pending'),
      has_summary: r.latest_summary_status === 'generated',
      latest_summary_status: r.latest_summary_status ? String(r.latest_summary_status) : null,
      announcement_type_fa: r.announcement_type_fa ? String(r.announcement_type_fa) : null,
      fetched_at: String(r.fetched_at),
    })),
  });
});

api.get('/codal/announcements/:id', (req, res) => {
  const id = Number(req.params.id);
  const r = db
    .prepare(
      `SELECT c.*, COALESCE(w.is_core, 0) as is_core
       FROM codal_announcements c
       LEFT JOIN watchlist_symbols w ON c.watchlist_symbol_id = w.id
       WHERE c.id = ?`
    )
    .get(id) as Record<string, unknown> | undefined;
  if (!r) {
    res.status(404).json({ detail: 'اطلاعیه کدال یافت نشد.' });
    return;
  }
  const summaries = getSummariesForSource('codal', id);
  res.json({
    id: Number(r.id),
    tracing_no: String(r.tracing_no),
    symbol: String(r.symbol || ''),
    company_name_fa: String(r.company_name_fa || ''),
    is_core: Boolean(r.is_core),
    title: String(r.title || ''),
    letter_code: r.letter_code ? String(r.letter_code) : null,
    publish_date_jalali: String(r.publish_date_jalali || ''),
    sent_date_jalali: r.sent_date_jalali ? String(r.sent_date_jalali) : null,
    codal_url: String(r.codal_url || ''),
    has_html: Boolean(r.has_html),
    has_pdf: Boolean(r.has_pdf),
    has_excel: Boolean(r.has_excel),
    pdf_url: r.pdf_url ? String(r.pdf_url) : null,
    excel_url: r.excel_url ? String(r.excel_url) : null,
    attachment_url: r.attachment_url ? String(r.attachment_url) : null,
    content_status: String(r.content_status || 'not_fetched'),
    extracted_text: r.extracted_text ? String(r.extracted_text) : '',
    local_file_path: r.local_file_path ? String(r.local_file_path) : null,
    content_error: r.content_error ? String(r.content_error) : null,
    summary_status: String(r.summary_status || 'pending'),
    latest_summary: summaries.latest,
    summary_versions: summaries.versions,
  });
});

api.post('/codal/announcements/:id/fetch-content', async (req: AuthenticatedRequest, res) => {
  try {
    const result = await fetchAnnouncementContent(Number(req.params.id), req.adminActor || 'admin');
    res.json(result);
  } catch (err) {
    res.status(400).json({ detail: err instanceof Error ? err.message : 'خطا در دریافت متن اطلاعیه' });
  }
});

api.post('/codal/announcements/fetch-content-batch', async (req: AuthenticatedRequest, res) => {
  const { announcement_ids } = (req.body || {}) as { announcement_ids?: number[] };
  const ids = [...new Set((announcement_ids || []).map(Number).filter((n) => n > 0))].slice(0, 20);
  if (ids.length === 0) {
    res.status(400).json({ detail: 'حداقل یک اطلاعیه انتخاب کنید.' });
    return;
  }
  const results = [];
  for (const id of ids) {
    try {
      results.push(await fetchAnnouncementContent(id, req.adminActor || 'admin'));
    } catch (err) {
      results.push({
        id,
        content_status: 'failed',
        content_error: err instanceof Error ? err.message : 'خطا',
      });
    }
  }
  res.json({ count: results.length, results });
});

// ==================== AI SUMMARIZATION ENGINE ====================
api.post('/ai/summarize/codal/:id', async (req: AuthenticatedRequest, res) => {
  const { force_regenerate } = (req.body || {}) as { force_regenerate?: boolean };
  try {
    const summary = await summarizeCodalAnnouncement(
      Number(req.params.id),
      Boolean(force_regenerate),
      req.adminActor || 'admin'
    );
    res.json(summary);
  } catch (err) {
    const e = err as Error & { code?: string };
    const statusCode = e.code === 'config_error' ? 400 : 502;
    res.status(statusCode).json({
      detail: e.message || 'خطا در خلاصه‌سازی هوشمند',
      code: e.code || null,
    });
  }
});

api.post('/ai/summarize/codal/batch', (req: AuthenticatedRequest, res) => {
  const { announcement_ids, force_regenerate } = (req.body || {}) as {
    announcement_ids?: number[];
    force_regenerate?: boolean;
  };
  try {
    const job = startCodalBatchSummarization(
      Array.isArray(announcement_ids) ? announcement_ids : [],
      Boolean(force_regenerate),
      req.adminActor || 'admin'
    );
    res.json(job);
  } catch (err) {
    res.status(400).json({ detail: err instanceof Error ? err.message : 'خطا در شروع خلاصه‌سازی گروهی' });
  }
});

api.get('/ai/jobs/:jobId', (req, res) => {
  const row = db
    .prepare('SELECT * FROM ai_batch_jobs WHERE id = ?')
    .get(Number(req.params.jobId)) as Record<string, unknown> | undefined;
  if (!row) {
    res.status(404).json({ detail: 'کار خلاصه‌سازی یافت نشد.' });
    return;
  }
  let errors: unknown[] = [];
  try {
    errors = JSON.parse(String(row.error_log_json || '[]'));
  } catch {
    errors = [];
  }
  res.json({
    id: Number(row.id),
    status: String(row.status),
    total_items: Number(row.total_items || 0),
    processed_items: Number(row.processed_items || 0),
    succeeded_count: Number(row.succeeded_count || 0),
    failed_count: Number(row.failed_count || 0),
    current_item_title: row.current_item_title ? String(row.current_item_title) : null,
    error_log: errors,
    started_at: String(row.started_at),
    finished_at: row.finished_at ? String(row.finished_at) : null,
  });
});

api.post('/ai/format/internal/:id', async (req: AuthenticatedRequest, res) => {
  const { force_regenerate } = (req.body || {}) as { force_regenerate?: boolean };
  try {
    const summary = await formatInternalAnnouncement(
      Number(req.params.id),
      force_regenerate !== false,
      req.adminActor || 'admin'
    );
    res.json(summary);
  } catch (err) {
    const e = err as Error & { code?: string };
    const statusCode = e.code === 'config_error' ? 400 : 502;
    res.status(statusCode).json({
      detail: e.message || 'خطا در قالب‌بندی هوشمند',
      code: e.code || null,
    });
  }
});

api.get('/ai/summaries/:sourceType/:sourceId', (req, res) => {
  const st = req.params.sourceType === 'internal' ? 'internal' : 'codal';
  const data = getSummariesForSource(st, Number(req.params.sourceId));
  res.json(data);
});

api.post('/ai/test-connection', async (req: AuthenticatedRequest, res) => {
  const { ai_provider, ai_base_url, ai_api_key, ai_model } = (req.body || {}) as {
    ai_provider?: string;
    ai_base_url?: string;
    ai_api_key?: string;
    ai_model?: string;
  };
  const result = await testAiConnection({
    ai_provider: ai_provider !== undefined ? String(ai_provider) : undefined,
    ai_base_url: ai_base_url !== undefined ? String(ai_base_url) : undefined,
    ai_api_key: ai_api_key !== undefined ? String(ai_api_key) : undefined,
    ai_model: ai_model !== undefined ? String(ai_model) : undefined,
  });
  writeAuditLog(
    req.adminActor || 'admin',
    'ai_connection_tested',
    result.ok
      ? `تست اتصال هوش مصنوعی موفق بود (${result.provider} / ${result.model_name} · ${result.latency_ms}ms)`
      : `تست اتصال هوش مصنوعی ناموفق بود [${result.error_code}]: ${result.error_fa || 'خطا'}`
  );
  res.json(result);
});

// ==================== APPROVAL WORKBENCH & OUTBOX ====================
api.get('/workbench/inbox', (req, res) => {
  const items = getWorkbenchInbox({
    source_type: String(req.query.source_type || 'all'),
    core_only: req.query.core_only === 'true',
    include_unsummarized: req.query.include_unsummarized === 'true',
    search: String(req.query.search || '').trim(),
    symbol: String(req.query.symbol || '').trim(),
  });
  res.json(
    items.map((item) => ({
      ...item,
      date_display: item.source_type === 'internal' ? isoToJalaliDateTime(item.date_jalali) : item.date_jalali,
    }))
  );
});

api.post('/workbench/open', (req, res) => {
  const { source_type, source_id } = (req.body || {}) as {
    source_type?: 'codal' | 'internal';
    source_id?: number;
  };
  if ((source_type !== 'codal' && source_type !== 'internal') || !source_id) {
    res.status(400).json({ detail: 'نوع منبع و شناسه اطلاعیه الزامی است.' });
    return;
  }
  try {
    const payload = openWorkbenchItem(source_type, Number(source_id));
    res.json(payload);
  } catch (err) {
    res.status(404).json({ detail: err instanceof Error ? err.message : 'آیتم یافت نشد.' });
  }
});

api.post('/workbench/clean-sms', (req, res) => {
  const { text } = (req.body || {}) as { text?: string };
  const cleaned = cleanSmsForFeaturePhone(String(text || ''));
  res.json({ cleaned_text: cleaned, sms_validation: validateSmsText(cleaned) });
});

api.put('/workbench/outbox/:id', (req, res) => {
  try {
    const result = updateOutboxDraft(Number(req.params.id), req.body || {});
    res.json(result);
  } catch (err) {
    res.status(400).json({ detail: err instanceof Error ? err.message : 'خطا در ذخیره پیش‌نویس' });
  }
});

api.post('/workbench/outbox/:id/preview-recipients', (req, res) => {
  const row = db
    .prepare('SELECT * FROM dispatch_outbox WHERE id = ?')
    .get(Number(req.params.id)) as Record<string, unknown> | undefined;
  if (!row) {
    res.status(404).json({ detail: 'آیتم مورد نظر یافت نشد.' });
    return;
  }
  const item = serializeOutboxRow(row);
  const body = (req.body || {}) as {
    sms_audience_mode?: 'local_group' | 'panel_group';
    sms_target_group?: string | null;
    sms_panel_group_id?: string | null;
    extra_phones?: string[];
    excluded_recipient_ids?: number[];
  };

  const resolution = resolveSmsRecipients({
    sms_audience_mode: body.sms_audience_mode || item.sms_audience_mode,
    sms_target_group:
      body.sms_target_group !== undefined ? body.sms_target_group : item.sms_target_group,
    sms_panel_group_id:
      body.sms_panel_group_id !== undefined ? body.sms_panel_group_id : item.sms_panel_group_id,
    extra_phones: body.extra_phones !== undefined ? body.extra_phones : item.extra_phones,
    excluded_recipient_ids:
      body.excluded_recipient_ids !== undefined
        ? body.excluded_recipient_ids
        : item.excluded_recipient_ids,
  });
  res.json(resolution);
});

api.post('/workbench/outbox/:id/approve', (req: AuthenticatedRequest, res) => {
  const { confirm_duplicate } = (req.body || {}) as { confirm_duplicate?: boolean };
  try {
    const outbox = approveOutboxItem(
      Number(req.params.id),
      Boolean(confirm_duplicate),
      req.adminActor || 'admin'
    );
    res.json(outbox);
  } catch (err) {
    const e = err as Error & { code?: string };
    res.status(e.code === 'DUPLICATE_CONFIRM_REQUIRED' ? 409 : 400).json({
      detail: e.message,
      code: e.code || null,
    });
  }
});

api.post('/workbench/outbox/:id/reject', (req: AuthenticatedRequest, res) => {
  const { rejected_reason } = (req.body || {}) as { rejected_reason?: string };
  try {
    const outbox = rejectOutboxItem(
      Number(req.params.id),
      rejected_reason || null,
      req.adminActor || 'admin'
    );
    res.json(outbox);
  } catch (err) {
    res.status(400).json({ detail: err instanceof Error ? err.message : 'خطا در رد آیتم' });
  }
});

api.post('/workbench/outbox/:id/reopen', (req: AuthenticatedRequest, res) => {
  try {
    const outbox = reopenOutboxItem(Number(req.params.id), req.adminActor || 'admin');
    res.json(outbox);
  } catch (err) {
    res.status(400).json({ detail: err instanceof Error ? err.message : 'خطا در بازگشت به ویرایش' });
  }
});

api.get('/workbench/outbox', (req, res) => {
  const status = String(req.query.status || '').trim();
  const sourceType = String(req.query.source_type || '').trim();
  const channel = String(req.query.channel || '').trim();
  const search = String(req.query.search || '').trim();

  const where: string[] = ['1=1'];
  const params: string[] = [];

  if (status && status !== 'all') {
    where.push('status = ?');
    params.push(status);
  } else {
    where.push("status != 'draft_review'");
  }
  if (sourceType && sourceType !== 'all') {
    where.push('source_type = ?');
    params.push(sourceType);
  }
  if (channel === 'bale') where.push('send_to_bale = 1');
  if (channel === 'sms') where.push('send_to_sms = 1');
  if (search) {
    where.push('(title_fa LIKE ? OR symbol LIKE ? OR company_name_fa LIKE ?)');
    const like = `%${search}%`;
    params.push(like, like, like);
  }

  const rows = db
    .prepare(`SELECT * FROM dispatch_outbox WHERE ${where.join(' AND ')} ORDER BY updated_at DESC, id DESC LIMIT 200`)
    .all(...params) as unknown as Array<Record<string, unknown>>;

  res.json(
    rows.map((r) => {
      const serialized = serializeOutboxRow(r);
      return {
        ...serialized,
        approved_at_jalali: serialized.approved_at ? isoToJalaliDateTime(serialized.approved_at) : null,
        updated_at_jalali: isoToJalaliDateTime(serialized.updated_at),
      };
    })
  );
});

// ==================== LIVE DISPATCH & DELIVERY LOGS ====================
api.post('/dispatch/outbox/:id/send', (req: AuthenticatedRequest, res) => {
  try {
    const result = startOutboxDispatch(Number(req.params.id), req.adminActor || 'admin');
    res.json(result);
  } catch (err) {
    const e = err as Error & { statusCode?: number };
    res.status(e.statusCode || 400).json({ detail: e.message });
  }
});

api.post('/dispatch/outbox/:id/retry-failed', (req: AuthenticatedRequest, res) => {
  try {
    const result = startRetryFailedDispatch(Number(req.params.id), req.adminActor || 'admin');
    res.json(result);
  } catch (err) {
    const e = err as Error & { statusCode?: number };
    res.status(e.statusCode || 400).json({ detail: e.message });
  }
});

api.get('/dispatch/outbox/:id/status', (req, res) => {
  const id = Number(req.params.id);
  const outboxRow = db
    .prepare('SELECT * FROM dispatch_outbox WHERE id = ?')
    .get(id) as Record<string, unknown> | undefined;
  if (!outboxRow) {
    res.status(404).json({ detail: 'آیتم صف ارسال یافت نشد.' });
    return;
  }
  const deliveries = db
    .prepare('SELECT * FROM dispatch_deliveries WHERE outbox_id = ? ORDER BY id DESC')
    .all(id) as unknown as Array<Record<string, unknown>>;
  const smsItems = db
    .prepare('SELECT * FROM sms_delivery_items WHERE outbox_id = ? ORDER BY id DESC LIMIT 500')
    .all(id) as unknown as Array<Record<string, unknown>>;

  res.json({
    outbox: serializeOutboxRow(outboxRow),
    deliveries: deliveries.map((d) => ({
      ...d,
      provider_message_ids: JSON.parse(String(d.provider_message_ids_json || '[]')),
      started_at_jalali: isoToJalaliDateTime(String(d.started_at || '')),
      finished_at_jalali: d.finished_at ? isoToJalaliDateTime(String(d.finished_at)) : null,
    })),
    sms_items: smsItems.map((s) => ({
      ...s,
      sent_at_jalali: isoToJalaliDateTime(String(s.sent_at || '')),
    })),
  });
});

api.get('/deliveries/export.xlsx', async (req, res) => {
  try {
    const buf = await buildDeliveryReportWorkbook({
      channel: String(req.query.channel || 'all'),
      status: String(req.query.status || 'all'),
      search: String(req.query.search || '').trim(),
    });
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    );
    res.setHeader('Content-Disposition', 'attachment; filename="delivery_report.xlsx"');
    res.send(buf);
  } catch (err) {
    res.status(500).json({ detail: err instanceof Error ? err.message : 'خطا در ساخت گزارش اکسل' });
  }
});

api.get('/deliveries', (req, res) => {
  const channel = String(req.query.channel || 'all');
  const status = String(req.query.status || 'all');
  const sourceType = String(req.query.source_type || 'all');
  const search = String(req.query.search || '').trim();
  const page = Math.max(1, Number(req.query.page || 1));
  const pageSize = Math.min(100, Math.max(1, Number(req.query.page_size || 25)));

  const where: string[] = ['1=1'];
  const params: Array<string | number> = [];

  if (channel !== 'all') {
    where.push('d.channel = ?');
    params.push(channel);
  }
  if (status !== 'all') {
    where.push('d.status = ?');
    params.push(status);
  }
  if (sourceType !== 'all') {
    where.push('o.source_type = ?');
    params.push(sourceType);
  }
  if (search) {
    where.push('(o.title_fa LIKE ? OR o.symbol LIKE ? OR d.audience_summary_fa LIKE ?)');
    const like = `%${search}%`;
    params.push(like, like, like);
  }

  const baseFrom = `
    FROM dispatch_deliveries d
    JOIN dispatch_outbox o ON d.outbox_id = o.id
    WHERE ${where.join(' AND ')}
  `;

  const total = (
    db.prepare(`SELECT COUNT(*) as cnt ${baseFrom}`).get(...params) as { cnt: number }
  ).cnt;

  const rows = db
    .prepare(
      `SELECT d.*, o.title_fa, o.symbol, o.company_name_fa, o.source_type, o.status as outbox_status
       ${baseFrom}
       ORDER BY d.id DESC
       LIMIT ? OFFSET ?`
    )
    .all(...params, pageSize, (page - 1) * pageSize) as unknown as Array<Record<string, unknown>>;

  res.json({
    total,
    page,
    page_size: pageSize,
    items: rows.map((r) => ({
      id: Number(r.id),
      outbox_id: Number(r.outbox_id),
      channel: String(r.channel),
      provider_name: String(r.provider_name),
      status: String(r.status),
      outbox_status: String(r.outbox_status),
      audience_summary_fa: String(r.audience_summary_fa || ''),
      recipient_count: Number(r.recipient_count || 0),
      succeeded_count: Number(r.succeeded_count || 0),
      failed_count: Number(r.failed_count || 0),
      attempt_number: Number(r.attempt_number || 1),
      error_message_fa: r.error_message_fa ? String(r.error_message_fa) : null,
      title_fa: String(r.title_fa || ''),
      symbol: r.symbol ? String(r.symbol) : null,
      company_name_fa: r.company_name_fa ? String(r.company_name_fa) : null,
      source_type: String(r.source_type || 'codal'),
      started_at: String(r.started_at),
      started_at_jalali: isoToJalaliDateTime(String(r.started_at)),
      finished_at_jalali: r.finished_at ? isoToJalaliDateTime(String(r.finished_at)) : null,
    })),
  });
});

api.get('/deliveries/:id', (req, res) => {
  const id = Number(req.params.id);
  const d = db
    .prepare(
      `SELECT d.*, o.title_fa, o.symbol, o.company_name_fa, o.source_type, o.status as outbox_status,
              o.final_bale_text_fa, o.final_sms_text_fa
       FROM dispatch_deliveries d
       JOIN dispatch_outbox o ON d.outbox_id = o.id
       WHERE d.id = ?`
    )
    .get(id) as Record<string, unknown> | undefined;
  if (!d) {
    res.status(404).json({ detail: 'گزارش ارسال مورد نظر یافت نشد.' });
    return;
  }

  const smsItems = db
    .prepare('SELECT * FROM sms_delivery_items WHERE delivery_id = ? ORDER BY id ASC')
    .all(id) as unknown as Array<Record<string, unknown>>;

  res.json({
    id: Number(d.id),
    outbox_id: Number(d.outbox_id),
    channel: String(d.channel),
    provider_name: String(d.provider_name),
    status: String(d.status),
    outbox_status: String(d.outbox_status),
    audience_summary_fa: String(d.audience_summary_fa || ''),
    recipient_count: Number(d.recipient_count || 0),
    succeeded_count: Number(d.succeeded_count || 0),
    failed_count: Number(d.failed_count || 0),
    attempt_number: Number(d.attempt_number || 1),
    provider_message_ids: JSON.parse(String(d.provider_message_ids_json || '[]')),
    raw_response_json: d.raw_response_json ? String(d.raw_response_json) : null,
    error_message_fa: d.error_message_fa ? String(d.error_message_fa) : null,
    title_fa: String(d.title_fa || ''),
    symbol: d.symbol ? String(d.symbol) : null,
    company_name_fa: d.company_name_fa ? String(d.company_name_fa) : null,
    sent_text_fa: d.channel === 'bale' ? String(d.final_bale_text_fa || '') : String(d.final_sms_text_fa || ''),
    started_at_jalali: isoToJalaliDateTime(String(d.started_at)),
    finished_at_jalali: d.finished_at ? isoToJalaliDateTime(String(d.finished_at)) : null,
    sms_items: smsItems.map((s) => ({
      id: Number(s.id),
      recipient_name: s.recipient_name ? String(s.recipient_name) : null,
      phone: String(s.phone),
      status: String(s.status),
      provider_message_id: s.provider_message_id ? String(s.provider_message_id) : null,
      error_message_fa: s.error_message_fa ? String(s.error_message_fa) : null,
      sent_at_jalali: isoToJalaliDateTime(String(s.sent_at)),
    })),
  });
});

api.post('/dispatch/test-bale', async (req: AuthenticatedRequest, res) => {
  const { send_message, test_text_fa } = (req.body || {}) as {
    send_message?: boolean;
    test_text_fa?: string;
  };
  if (send_message) {
    const result = await sendBaleTestMessage(test_text_fa);
    writeAuditLog(
      req.adminActor || 'admin',
      'bale_test_message',
      result.ok ? 'ارسال پیام تست زنده به کانال بله موفق بود.' : `خطا در تست بله: ${result.error_fa}`
    );
    res.json(result);
    return;
  }
  const check = await testBaleConnection();
  res.json(check);
});

api.post('/dispatch/test-sms', async (req: AuthenticatedRequest, res) => {
  const { phone, test_text_fa } = (req.body || {}) as {
    phone?: string;
    test_text_fa?: string;
  };
  try {
    const result = await sendTestSms(String(phone || ''), test_text_fa);
    writeAuditLog(
      req.adminActor || 'admin',
      'sms_test_message',
      result.ok
        ? `ارسال پیامک تست زنده به ${phone} موفق بود.`
        : `خطا در پیامک تست به ${phone}: ${result.error_message_fa}`
    );
    res.json(result);
  } catch (err) {
    res.status(400).json({ detail: err instanceof Error ? err.message : 'خطا در ارسال پیامک تست' });
  }
});

// ==================== SETTINGS, SMS PANEL GROUPS & BACKUPS ====================
api.get('/settings', (_req, res) => {
  const aiStatus = getAiRuntimeStatus();
  res.json({
    settings: getMaskedSettings(),
    ai_server_key_configured: aiStatus.is_configured,
    ai_status: aiStatus,
    codal_cache: getCodalCacheStats(),
    codal_network: getCodalNetworkInfo(),
    auth_state: getAuthBootstrapState(),
  });
});

api.put('/settings', (req: AuthenticatedRequest, res) => {
  const { updates } = (req.body || {}) as { updates?: Record<string, string> };
  if (!updates || typeof updates !== 'object') {
    res.status(400).json({ detail: 'ساختار تنظیمات نامعتبر است.' });
    return;
  }

  const allowedKeys = new Set([
    'ai_provider',
    'ai_base_url',
    'ai_api_key',
    'ai_model',
    'bale_bot_token',
    'bale_channel_id',
    'sms_provider',
    'sms_api_key',
    'sms_username',
    'sms_password',
    'sms_sender_number',
    'sms_api_url',
    'sms_group_api_url',
    'sms_custom_config_json',
    'codal_proxy_url',
    'codal_timeout_ms',
  ]);

  // Validate AI provider & Base URL fields before saving
  if (updates.ai_provider !== undefined) {
    const rawProv = String(updates.ai_provider ?? '').trim();
    if (rawProv && rawProv !== 'gemini' && rawProv !== 'openai_compatible') {
      res.status(400).json({
        detail: 'ارائه‌دهنده هوش مصنوعی نامعتبر است. مقادیر مجاز: gemini یا openai_compatible.',
      });
      return;
    }
  }

  if (updates.ai_base_url !== undefined) {
    const rawBaseUrl = String(updates.ai_base_url ?? '').trim();
    if (rawBaseUrl) {
      try {
        validateAiBaseUrl(rawBaseUrl);
      } catch (err) {
        res.status(400).json({
          detail: err instanceof Error ? err.message : 'نشانی Base URL سرویس هوش مصنوعی نامعتبر است.',
        });
        return;
      }
    }
  }

  // Validate Codal network fields before saving
  if (updates.codal_proxy_url !== undefined) {
    const rawProxy = String(updates.codal_proxy_url ?? '').trim();
    if (rawProxy && !rawProxy.includes('•')) {
      try {
        validateCodalProxyUrl(rawProxy);
      } catch (err) {
        res.status(400).json({
          detail: err instanceof Error ? err.message : 'نشانی پروکسی کدال نامعتبر است.',
        });
        return;
      }
    }
  }

  const changedKeys: string[] = [];
  for (const [k, v] of Object.entries(updates)) {
    if (!allowedKeys.has(k)) continue;
    let strVal = String(v ?? '').trim();
    // Do not overwrite secret with masked dots
    if (SECRET_SETTING_KEYS.has(k) && strVal.includes('•')) {
      continue;
    }
    if (k === 'ai_base_url' && strVal) {
      strVal = validateAiBaseUrl(strVal);
    }
    if (k === 'codal_timeout_ms') {
      const n = Number(strVal);
      if (!Number.isFinite(n) || n < 5000 || n > 60000) {
        res.status(400).json({
          detail: 'مهلت زمانی درخواست کدال باید بین ۵۰۰۰ تا ۶۰۰۰۰ میلی‌ثانیه باشد.',
        });
        return;
      }
      strVal = String(Math.round(n));
    }
    setSetting(k, strVal);
    changedKeys.push(k);
  }

  writeAuditLog(
    req.adminActor || 'admin',
    'settings_updated',
    `به‌روزرسانی تنظیمات: ${changedKeys.join(', ') || 'بدون تغییر'}`
  );
  const aiStatus = getAiRuntimeStatus();
  res.json({
    ok: true,
    settings: getMaskedSettings(),
    ai_server_key_configured: aiStatus.is_configured,
    ai_status: aiStatus,
    codal_network: getCodalNetworkInfo(),
  });
});

api.get('/settings/sms-panel-groups', (_req, res) => {
  const rows = db
    .prepare('SELECT * FROM sms_panel_groups ORDER BY id DESC')
    .all() as unknown as Array<Record<string, unknown>>;
  res.json(
    rows.map((r) => ({
      id: Number(r.id),
      name_fa: String(r.name_fa),
      panel_group_id: String(r.panel_group_id),
      description: r.description ? String(r.description) : null,
      is_active: Boolean(r.is_active),
      created_at: String(r.created_at),
    }))
  );
});

api.post('/settings/sms-panel-groups', (req: AuthenticatedRequest, res) => {
  const { name_fa, panel_group_id, description } = (req.body || {}) as {
    name_fa?: string;
    panel_group_id?: string;
    description?: string;
  };
  const name = normalizePersianText(name_fa);
  const pgId = String(panel_group_id || '').trim();
  if (!name || !pgId) {
    res.status(400).json({ detail: 'عنوان فارسی گروه و شناسه گروه پنل پیامکی الزامی است.' });
    return;
  }
  const now = new Date().toISOString();
  try {
    const info = db
      .prepare(
        'INSERT INTO sms_panel_groups (name_fa, panel_group_id, description, is_active, created_at) VALUES (?, ?, ?, 1, ?)'
      )
      .run(name, pgId, description ? normalizePersianText(description) : null, now);
    writeAuditLog(req.adminActor || 'admin', 'sms_panel_group_added', `افزودن گروه پنل پیامکی: ${name} (${pgId})`);
    res.status(201).json({
      id: Number(info.lastInsertRowid),
      name_fa: name,
      panel_group_id: pgId,
      description: description ? normalizePersianText(description) : null,
      is_active: true,
      created_at: now,
    });
  } catch {
    res.status(409).json({ detail: 'شناسه گروه پنل پیامکی تکراری است.' });
  }
});

api.delete('/settings/sms-panel-groups/:id', (req: AuthenticatedRequest, res) => {
  const id = Number(req.params.id);
  const info = db.prepare('DELETE FROM sms_panel_groups WHERE id = ?').run(id);
  if (Number(info.changes) === 0) {
    res.status(404).json({ detail: 'گروه پنل پیامکی یافت نشد.' });
    return;
  }
  writeAuditLog(req.adminActor || 'admin', 'sms_panel_group_deleted', `حذف گروه پنل پیامکی #${id}`);
  res.json({ ok: true });
});

api.get('/backups', (_req, res) => {
  res.json({
    backups: listBackups(),
    codal_cache: getCodalCacheStats(),
  });
});

api.post('/backups', async (req: AuthenticatedRequest, res) => {
  try {
    const entry = await createSqliteBackup(req.adminActor || 'admin');
    res.status(201).json(entry);
  } catch (err) {
    res.status(500).json({ detail: err instanceof Error ? err.message : 'خطا در ایجاد بکاپ' });
  }
});

api.post('/backups/full-zip', async (req: AuthenticatedRequest, res) => {
  try {
    const entry = await createFullPortableZipBackup(req.adminActor || 'admin');
    res.status(201).json(entry);
  } catch (err) {
    res.status(500).json({ detail: err instanceof Error ? err.message : 'خطا در ایجاد بکاپ کامل ZIP' });
  }
});

api.get('/backups/:filename/download', (req, res) => {
  const safePath = resolveSafeBackupPath(String(req.params.filename || ''));
  if (!safePath) {
    res.status(404).json({ detail: 'فایل پشتیبان مورد نظر یافت نشد.' });
    return;
  }
  res.download(safePath, path.basename(safePath));
});

api.get('/audit-logs', (_req, res) => {
  const rows = db
    .prepare('SELECT * FROM audit_logs ORDER BY id DESC LIMIT 100')
    .all() as unknown as Array<Record<string, unknown>>;
  res.json(
    rows.map((r) => ({
      id: Number(r.id),
      actor: String(r.actor),
      action: String(r.action),
      details: String(r.details),
      created_at: String(r.created_at),
      created_at_jalali: isoToJalaliDateTime(String(r.created_at)),
    }))
  );
});

app.use('/api', api);

// Explicit JSON 404 for unmatched /api/* routes so production SPA catch-all never serves HTML for API paths
app.use('/api', (_req, res) => {
  res.status(404).json({ detail: 'مسیر درخواستی API یافت نشد.' });
});

// Sanitized API error handler (never expose raw stack traces)
app.use('/api', (err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  res.status(500).json({
    detail: err?.message || 'خطای داخلی سرور رخ داد.',
  });
});

// ==================== VITE DEV / STATIC PRODUCTION SERVING ====================
async function startServer() {
  assertProductionSecurityConfig();
  const PORT = Number(process.env.PORT || 3000);
  const distDir = path.resolve(process.cwd(), 'dist');
  const isProd = process.env.NODE_ENV === 'production' && fs.existsSync(path.join(distDir, 'index.html'));

  if (isProd) {
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Khuzestan Codal & Notification Platform running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error(err instanceof Error ? err.message : 'خطا در راه‌اندازی سرور');
  process.exit(1);
});
