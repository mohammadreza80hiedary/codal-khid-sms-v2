import { DatabaseSync, backup as sqliteBackup } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { ZipArchive } from 'archiver';
import { getNowJalaliDateTime, isoToJalaliDateTime } from './persian.ts';

function resolvePersistentDataDir(): string {
  const configured = (process.env.DATA_DIR || '').trim();
  if (configured) {
    return path.resolve(configured);
  }
  if (process.env.NODE_ENV === 'production' && fs.existsSync('/data')) {
    return '/data';
  }
  return path.resolve(process.cwd(), 'data');
}

export const DATA_DIR = resolvePersistentDataDir();
export const DB_PATH = path.join(DATA_DIR, 'app.db');
export const CODAL_FILES_DIR = path.join(DATA_DIR, 'codal_files');
export const BACKUPS_DIR = path.join(DATA_DIR, 'backups');

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(CODAL_FILES_DIR, { recursive: true });
fs.mkdirSync(BACKUPS_DIR, { recursive: true });

export const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA foreign_keys = ON;');
db.exec('PRAGMA busy_timeout = 5000;');

const SETTING_ENV_FALLBACKS: Record<string, string> = {
  ai_provider: 'AI_PROVIDER',
  ai_base_url: 'AI_BASE_URL',
  ai_api_key: 'AI_API_KEY',
  ai_model: 'AI_MODEL',
  bale_bot_token: 'BALE_BOT_TOKEN',
  bale_channel_id: 'BALE_CHANNEL_ID',
  sms_provider: 'SMS_PROVIDER',
  sms_api_key: 'SMS_API_KEY',
  sms_username: 'SMS_USERNAME',
  sms_password: 'SMS_PASSWORD',
  sms_sender_number: 'SMS_SENDER_NUMBER',
  sms_api_url: 'SMS_API_URL',
  sms_group_api_url: 'SMS_GROUP_API_URL',
  codal_proxy_url: 'CODAL_PROXY_URL',
  codal_timeout_ms: 'CODAL_TIMEOUT_MS',
};

export const SECRET_SETTING_KEYS = new Set([
  'ai_api_key',
  'bale_bot_token',
  'sms_api_key',
  'sms_password',
  'admin_password_hash',
  'codal_proxy_url',
]);

const DEFAULT_SETTINGS: Array<{ key: string; value: string; is_secret: number }> = [
  { key: 'ai_provider', value: '', is_secret: 0 },
  { key: 'ai_base_url', value: '', is_secret: 0 },
  { key: 'ai_api_key', value: '', is_secret: 1 },
  { key: 'ai_model', value: '', is_secret: 0 },
  { key: 'bale_bot_token', value: '', is_secret: 1 },
  { key: 'bale_channel_id', value: '', is_secret: 0 },
  { key: 'sms_provider', value: 'kavenegar', is_secret: 0 },
  { key: 'sms_api_key', value: '', is_secret: 1 },
  { key: 'sms_username', value: '', is_secret: 0 },
  { key: 'sms_password', value: '', is_secret: 1 },
  { key: 'sms_sender_number', value: '', is_secret: 0 },
  { key: 'sms_api_url', value: '', is_secret: 0 },
  { key: 'sms_group_api_url', value: '', is_secret: 0 },
  { key: 'sms_custom_config_json', value: '', is_secret: 0 },
  { key: 'codal_proxy_url', value: '', is_secret: 1 },
  { key: 'codal_timeout_ms', value: '20000', is_secret: 0 },
];

const SEED_WATCHLIST: Array<{ symbol: string; company_name_fa: string; is_core: number }> = [
  { symbol: '', company_name_fa: 'شرکت سرمایه‌گذاری توسعه خوزستان', is_core: 1 },
  { symbol: 'فولاد', company_name_fa: 'فولاد مبارکه اصفهان', is_core: 0 },
  { symbol: 'فملی', company_name_fa: 'ملی صنایع مس ایران', is_core: 0 },
  { symbol: 'فارس', company_name_fa: 'صنایع پتروشیمی خلیج فارس', is_core: 0 },
  { symbol: 'شستا', company_name_fa: 'سرمایه‌گذاری تأمین اجتماعی', is_core: 0 },
  { symbol: 'شپنا', company_name_fa: 'پالایش نفت اصفهان', is_core: 0 },
  { symbol: 'شبندر', company_name_fa: 'پالایش نفت بندرعباس', is_core: 0 },
  { symbol: 'شتران', company_name_fa: 'پالایش نفت تهران', is_core: 0 },
  { symbol: 'وبملت', company_name_fa: 'بانک ملت', is_core: 0 },
  { symbol: 'وتجارت', company_name_fa: 'بانک تجارت', is_core: 0 },
  { symbol: 'وبصادر', company_name_fa: 'بانک صادرات ایران', is_core: 0 },
  { symbol: 'خودرو', company_name_fa: 'ایران خودرو', is_core: 0 },
  { symbol: 'خساپا', company_name_fa: 'سایپا', is_core: 0 },
  { symbol: 'کگل', company_name_fa: 'معدنی و صنعتی گل‌گهر', is_core: 0 },
  { symbol: 'کچاد', company_name_fa: 'معدنی و صنعتی چادرملو', is_core: 0 },
  { symbol: 'تاپیکو', company_name_fa: 'سرمایه‌گذاری نفت و گاز و پتروشیمی تأمین', is_core: 0 },
  { symbol: 'وغدیر', company_name_fa: 'سرمایه‌گذاری غدیر', is_core: 0 },
  { symbol: 'همراه', company_name_fa: 'ارتباطات سیار ایران', is_core: 0 },
  { symbol: 'اخابر', company_name_fa: 'مخابرات ایران', is_core: 0 },
  { symbol: 'پارس', company_name_fa: 'پتروشیمی پارس', is_core: 0 },
  { symbol: 'نوری', company_name_fa: 'پتروشیمی نوری', is_core: 0 },
];

export function initDatabase(): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS watchlist_symbols (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      symbol TEXT DEFAULT '',
      company_name_fa TEXT NOT NULL,
      is_core INTEGER NOT NULL DEFAULT 0,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS internal_announcements (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      body_fa TEXT NOT NULL,
      target_group TEXT NOT NULL DEFAULT 'all',
      status TEXT NOT NULL DEFAULT 'draft',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS recipients (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      full_name TEXT NOT NULL,
      phone TEXT NOT NULL UNIQUE,
      group_tag TEXT NOT NULL DEFAULT 'shareholders',
      shareholder_code TEXT,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS app_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL DEFAULT '',
      is_secret INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      actor TEXT NOT NULL,
      action TEXT NOT NULL,
      details TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS codal_announcements (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      tracing_no TEXT NOT NULL UNIQUE,
      watchlist_symbol_id INTEGER REFERENCES watchlist_symbols(id) ON DELETE SET NULL,
      symbol TEXT NOT NULL DEFAULT '',
      company_name_fa TEXT NOT NULL DEFAULT '',
      title TEXT NOT NULL DEFAULT '',
      letter_code TEXT,
      publish_date_jalali TEXT NOT NULL DEFAULT '',
      sent_date_jalali TEXT,
      publish_date_iso TEXT,
      codal_url TEXT NOT NULL DEFAULT '',
      has_html INTEGER NOT NULL DEFAULT 0,
      has_pdf INTEGER NOT NULL DEFAULT 0,
      has_excel INTEGER NOT NULL DEFAULT 0,
      pdf_url TEXT,
      excel_url TEXT,
      attachment_url TEXT,
      raw_metadata_json TEXT NOT NULL DEFAULT '{}',
      content_status TEXT NOT NULL DEFAULT 'not_fetched',
      extracted_text TEXT,
      local_file_path TEXT,
      content_error TEXT,
      summary_status TEXT NOT NULL DEFAULT 'pending',
      fetched_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_codal_tracing_no ON codal_announcements(tracing_no);
    CREATE INDEX IF NOT EXISTS idx_codal_symbol ON codal_announcements(symbol);
    CREATE INDEX IF NOT EXISTS idx_codal_publish_jalali ON codal_announcements(publish_date_jalali);
    CREATE INDEX IF NOT EXISTS idx_codal_summary_status ON codal_announcements(summary_status);

    CREATE TABLE IF NOT EXISTS codal_sync_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      mode TEXT NOT NULL,
      from_date_jalali TEXT NOT NULL,
      to_date_jalali TEXT NOT NULL,
      symbols_requested_json TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL DEFAULT 'running',
      total_symbols INTEGER NOT NULL DEFAULT 0,
      processed_symbols INTEGER NOT NULL DEFAULT 0,
      current_symbol TEXT,
      new_items_count INTEGER NOT NULL DEFAULT 0,
      duplicate_items_count INTEGER NOT NULL DEFAULT 0,
      failed_symbols_count INTEGER NOT NULL DEFAULT 0,
      error_log_json TEXT NOT NULL DEFAULT '[]',
      started_at TEXT NOT NULL,
      finished_at TEXT
    );

    CREATE TABLE IF NOT EXISTS announcement_summaries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      source_type TEXT NOT NULL,
      source_id INTEGER NOT NULL,
      version INTEGER NOT NULL DEFAULT 1,
      is_latest INTEGER NOT NULL DEFAULT 1,
      announcement_type_fa TEXT NOT NULL DEFAULT '',
      headline_fa TEXT NOT NULL DEFAULT '',
      key_facts_json TEXT NOT NULL DEFAULT '[]',
      sms_text_fa TEXT NOT NULL DEFAULT '',
      bale_text_fa TEXT NOT NULL DEFAULT '',
      warnings_json TEXT NOT NULL DEFAULT '[]',
      edited_sms_text_fa TEXT,
      edited_bale_text_fa TEXT,
      model_name TEXT NOT NULL DEFAULT '',
      input_mode TEXT NOT NULL DEFAULT 'text',
      prompt_tokens INTEGER,
      output_tokens INTEGER,
      status TEXT NOT NULL DEFAULT 'generated',
      error_message TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_summaries_source ON announcement_summaries(source_type, source_id);
    CREATE INDEX IF NOT EXISTS idx_summaries_latest ON announcement_summaries(is_latest);

    CREATE TABLE IF NOT EXISTS ai_batch_jobs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      status TEXT NOT NULL DEFAULT 'running',
      total_items INTEGER NOT NULL DEFAULT 0,
      processed_items INTEGER NOT NULL DEFAULT 0,
      succeeded_count INTEGER NOT NULL DEFAULT 0,
      failed_count INTEGER NOT NULL DEFAULT 0,
      current_item_title TEXT,
      error_log_json TEXT NOT NULL DEFAULT '[]',
      started_at TEXT NOT NULL,
      finished_at TEXT
    );

    CREATE TABLE IF NOT EXISTS dispatch_outbox (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      source_type TEXT NOT NULL,
      source_id INTEGER NOT NULL,
      summary_id INTEGER REFERENCES announcement_summaries(id) ON DELETE SET NULL,
      symbol TEXT,
      company_name_fa TEXT,
      is_core_company INTEGER NOT NULL DEFAULT 0,
      announcement_type_fa TEXT,
      title_fa TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'draft_review',
      send_to_bale INTEGER NOT NULL DEFAULT 1,
      final_bale_text_fa TEXT,
      send_to_sms INTEGER NOT NULL DEFAULT 0,
      final_sms_text_fa TEXT,
      sms_audience_mode TEXT NOT NULL DEFAULT 'local_group',
      sms_target_group TEXT,
      sms_panel_group_id TEXT,
      sms_panel_group_label TEXT,
      extra_phones_json TEXT NOT NULL DEFAULT '[]',
      excluded_recipient_ids_json TEXT NOT NULL DEFAULT '[]',
      resolved_sms_recipient_count INTEGER NOT NULL DEFAULT 0,
      admin_note TEXT,
      rejected_reason TEXT,
      approved_by TEXT,
      approved_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_outbox_source ON dispatch_outbox(source_type, source_id);
    CREATE INDEX IF NOT EXISTS idx_outbox_status ON dispatch_outbox(status);

    CREATE TABLE IF NOT EXISTS sms_panel_groups (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name_fa TEXT NOT NULL,
      panel_group_id TEXT NOT NULL UNIQUE,
      description TEXT,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS dispatch_deliveries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      outbox_id INTEGER NOT NULL REFERENCES dispatch_outbox(id) ON DELETE CASCADE,
      channel TEXT NOT NULL,
      provider_name TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      audience_summary_fa TEXT NOT NULL DEFAULT '',
      recipient_count INTEGER NOT NULL DEFAULT 0,
      succeeded_count INTEGER NOT NULL DEFAULT 0,
      failed_count INTEGER NOT NULL DEFAULT 0,
      provider_message_ids_json TEXT NOT NULL DEFAULT '[]',
      raw_response_json TEXT,
      error_message_fa TEXT,
      attempt_number INTEGER NOT NULL DEFAULT 1,
      started_at TEXT NOT NULL,
      finished_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_deliveries_outbox ON dispatch_deliveries(outbox_id);
    CREATE INDEX IF NOT EXISTS idx_deliveries_channel ON dispatch_deliveries(channel);
    CREATE INDEX IF NOT EXISTS idx_deliveries_status ON dispatch_deliveries(status);

    CREATE TABLE IF NOT EXISTS sms_delivery_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      delivery_id INTEGER NOT NULL REFERENCES dispatch_deliveries(id) ON DELETE CASCADE,
      outbox_id INTEGER NOT NULL REFERENCES dispatch_outbox(id) ON DELETE CASCADE,
      recipient_id INTEGER REFERENCES recipients(id) ON DELETE SET NULL,
      recipient_name TEXT,
      phone TEXT NOT NULL,
      status TEXT NOT NULL,
      provider_message_id TEXT,
      error_message_fa TEXT,
      sent_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_sms_items_delivery ON sms_delivery_items(delivery_id);
    CREATE INDEX IF NOT EXISTS idx_sms_items_outbox ON sms_delivery_items(outbox_id);
    CREATE INDEX IF NOT EXISTS idx_sms_items_phone ON sms_delivery_items(phone);
    CREATE INDEX IF NOT EXISTS idx_sms_items_status ON sms_delivery_items(status);
  `);

  const now = new Date().toISOString();

  // Seed default settings keys
  const insertSetting = db.prepare(
    'INSERT OR IGNORE INTO app_settings (key, value, is_secret, updated_at) VALUES (?, ?, ?, ?)'
  );
  for (const s of DEFAULT_SETTINGS) {
    insertSetting.run(s.key, s.value, s.is_secret, now);
  }

  // Seed watchlist on first run only
  const countRow = db.prepare('SELECT COUNT(*) as cnt FROM watchlist_symbols').get() as { cnt: number };
  if (countRow.cnt === 0) {
    const insertWatchlist = db.prepare(
      'INSERT INTO watchlist_symbols (symbol, company_name_fa, is_core, is_active, created_at) VALUES (?, ?, ?, 1, ?)'
    );
    for (const item of SEED_WATCHLIST) {
      insertWatchlist.run(item.symbol, item.company_name_fa, item.is_core, now);
    }
  }
}

export function writeAuditLog(actor: string, action: string, details: string): void {
  db.prepare(
    'INSERT INTO audit_logs (actor, action, details, created_at) VALUES (?, ?, ?, ?)'
  ).run(actor, action, details, new Date().toISOString());
}

export function getRawDbSetting(key: string): string {
  const row = db.prepare('SELECT value FROM app_settings WHERE key = ?').get(key) as
    | { value: string }
    | undefined;
  return row?.value ?? '';
}

export function getSetting(key: string): string {
  const dbVal = getRawDbSetting(key);
  if (dbVal.trim().length > 0) {
    return dbVal;
  }
  const envKey = SETTING_ENV_FALLBACKS[key];
  if (envKey) {
    const envVal = (process.env[envKey] || '').trim();
    if (envVal.length > 0) {
      return envVal;
    }
  }
  return dbVal;
}

export function setSetting(key: string, value: string, isSecret?: boolean): void {
  const secretFlag = isSecret !== undefined ? (isSecret ? 1 : 0) : SECRET_SETTING_KEYS.has(key) ? 1 : 0;
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO app_settings (key, value, is_secret, updated_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, is_secret = excluded.is_secret, updated_at = excluded.updated_at`
  ).run(key, value, secretFlag, now);
}

export function maskSecret(value: string): string {
  if (!value) return '';
  if (value.length <= 6) return '••••••';
  return `${value.slice(0, 3)}${'•'.repeat(Math.min(12, value.length - 5))}${value.slice(-2)}`;
}

export function getMaskedSettings(): Array<{
  key: string;
  value: string;
  is_secret: boolean;
  is_configured: boolean;
  updated_at: string;
}> {
  const rows = db
    .prepare('SELECT key, value, is_secret, updated_at FROM app_settings WHERE key != ? ORDER BY key ASC')
    .all('admin_password_hash') as Array<{
    key: string;
    value: string;
    is_secret: number;
    updated_at: string;
  }>;
  return rows.map((r) => {
    const isSecret = Boolean(r.is_secret) || SECRET_SETTING_KEYS.has(r.key);
    const effective = getSetting(r.key);
    return {
      key: r.key,
      value: isSecret ? maskSecret(effective) : effective,
      is_secret: isSecret,
      is_configured: Boolean(effective && effective.trim().length > 0),
      updated_at: r.updated_at,
    };
  });
}

export function checkDatabaseHealth(): { ok: boolean; persistent_mount: boolean } {
  try {
    db.prepare('SELECT 1 as ok').get();
    fs.accessSync(DATA_DIR, fs.constants.W_OK);
    return {
      ok: true,
      persistent_mount: DATA_DIR === '/data' || Boolean(process.env.DATA_DIR),
    };
  } catch {
    return { ok: false, persistent_mount: false };
  }
}

function getDirSizeBytes(dirPath: string): { bytes: number; fileCount: number } {
  if (!fs.existsSync(dirPath)) return { bytes: 0, fileCount: 0 };
  let bytes = 0;
  let fileCount = 0;
  const walk = (current: string) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile()) {
        bytes += fs.statSync(full).size;
        fileCount += 1;
      }
    }
  };
  walk(dirPath);
  return { bytes, fileCount };
}

export function getCodalCacheStats(): { bytes: number; file_count: number } {
  const { bytes, fileCount } = getDirSizeBytes(CODAL_FILES_DIR);
  return { bytes, file_count: fileCount };
}

function formatBackupTimestamp(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

export interface BackupEntry {
  filename: string;
  type: 'sqlite' | 'full_zip';
  size_bytes: number;
  created_at: string;
  created_at_jalali: string;
}

function scrubSecretsInBackupFile(backupDbPath: string): void {
  const copyDb = new DatabaseSync(backupDbPath);
  try {
    copyDb.prepare('UPDATE app_settings SET value = ? WHERE is_secret = 1').run('');
    copyDb.prepare('DELETE FROM app_settings WHERE key = ?').run('admin_password_hash');
  } finally {
    copyDb.close();
  }
}

export async function createSqliteBackup(actor: string): Promise<BackupEntry> {
  const filename = `backup_${formatBackupTimestamp()}.db`;
  const destPath = path.join(BACKUPS_DIR, filename);
  await sqliteBackup(db, destPath);
  scrubSecretsInBackupFile(destPath);
  const stat = fs.statSync(destPath);
  writeAuditLog(
    actor,
    'backup_created',
    `بکاپ آنلاین پایگاه داده (پاک‌سازی‌شده از کلیدهای محرمانه) ایجاد شد: ${filename}`
  );
  const createdAt = stat.mtime.toISOString();
  return {
    filename,
    type: 'sqlite',
    size_bytes: stat.size,
    created_at: createdAt,
    created_at_jalali: isoToJalaliDateTime(createdAt),
  };
}

export async function createFullPortableZipBackup(actor: string): Promise<BackupEntry> {
  const ts = formatBackupTimestamp();
  const tempDbPath = path.join(BACKUPS_DIR, `.tmp_scrub_${ts}.db`);
  const zipFilename = `portable_full_backup_${ts}.zip`;
  const zipPath = path.join(BACKUPS_DIR, zipFilename);

  try {
    // 1. Safe online SQLite backup
    await sqliteBackup(db, tempDbPath);

    // 2. Scrub secrets inside the exported copy only
    const copyDb = new DatabaseSync(tempDbPath);
    try {
      copyDb.prepare('UPDATE app_settings SET value = ? WHERE is_secret = 1').run('');
      copyDb.prepare('DELETE FROM app_settings WHERE key = ?').run('admin_password_hash');
    } finally {
      copyDb.close();
    }

    // 3. Build manifest
    const countOf = (table: string) =>
      (db.prepare(`SELECT COUNT(*) as cnt FROM ${table}`).get() as { cnt: number }).cnt;

    const manifest = {
      platform: 'سامانه پایش کدال و اطلاع‌رسانی شرکت سرمایه‌گذاری توسعه خوزستان',
      version: '1.0.0',
      created_at_iso: new Date().toISOString(),
      created_at_jalali: getNowJalaliDateTime(),
      secrets_scrubbed: true,
      counts: {
        watchlist_symbols: countOf('watchlist_symbols'),
        codal_announcements: countOf('codal_announcements'),
        internal_announcements: countOf('internal_announcements'),
        recipients: countOf('recipients'),
        announcement_summaries: countOf('announcement_summaries'),
        dispatch_outbox: countOf('dispatch_outbox'),
        dispatch_deliveries: countOf('dispatch_deliveries'),
        sms_delivery_items: countOf('sms_delivery_items'),
      },
      codal_cache: getCodalCacheStats(),
    };

    // 4. Write ZIP archive
    await new Promise<void>((resolve, reject) => {
      const output = fs.createWriteStream(zipPath);
      const archive = new ZipArchive({ zlib: { level: 6 } });
      output.on('close', () => resolve());
      archive.on('error', (err: Error) => reject(err));
      archive.pipe(output);

      archive.file(tempDbPath, { name: 'data/app.db' });
      archive.append(JSON.stringify(manifest, null, 2), { name: 'manifest.json' });
      if (fs.existsSync(CODAL_FILES_DIR)) {
        archive.directory(CODAL_FILES_DIR, 'data/codal_files');
      }
      archive.finalize();
    });

    const stat = fs.statSync(zipPath);
    writeAuditLog(actor, 'full_zip_backup_created', `بکاپ کامل قابل حمل ایجاد شد: ${zipFilename}`);
    const createdAt = stat.mtime.toISOString();
    return {
      filename: zipFilename,
      type: 'full_zip',
      size_bytes: stat.size,
      created_at: createdAt,
      created_at_jalali: isoToJalaliDateTime(createdAt),
    };
  } finally {
    if (fs.existsSync(tempDbPath)) {
      fs.unlinkSync(tempDbPath);
    }
  }
}

export function listBackups(): BackupEntry[] {
  if (!fs.existsSync(BACKUPS_DIR)) return [];
  const files = fs
    .readdirSync(BACKUPS_DIR)
    .filter((f) => !f.startsWith('.') && (f.endsWith('.db') || f.endsWith('.zip')));
  const items: BackupEntry[] = files.map((filename) => {
    const stat = fs.statSync(path.join(BACKUPS_DIR, filename));
    const createdAt = stat.mtime.toISOString();
    return {
      filename,
      type: filename.endsWith('.zip') ? 'full_zip' : 'sqlite',
      size_bytes: stat.size,
      created_at: createdAt,
      created_at_jalali: isoToJalaliDateTime(createdAt),
    };
  });
  return items.sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
}

export function resolveSafeBackupPath(filename: string): string | null {
  if (!filename || /[\/\\]|\.\./.test(filename)) return null;
  if (!filename.endsWith('.db') && !filename.endsWith('.zip')) return null;
  const resolved = path.resolve(BACKUPS_DIR, filename);
  if (!resolved.startsWith(BACKUPS_DIR + path.sep)) return null;
  if (!fs.existsSync(resolved)) return null;
  return resolved;
}
