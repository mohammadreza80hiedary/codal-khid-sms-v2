import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import type { Request, Response, NextFunction } from 'express';
import { getSetting, setSetting, writeAuditLog } from './db.ts';

const JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');
const JWT_EXPIRES_IN = '12h';

let envPasswordHashCache: { raw: string; hash: string } | null = null;

function getEnvAdminPassword(): string {
  return (process.env.ADMIN_PASSWORD || '').trim();
}

export function getAuthBootstrapState(): {
  needs_setup: boolean;
  is_default_password: boolean;
  source: 'env' | 'claimed' | 'unclaimed';
} {
  const envPass = getEnvAdminPassword();
  if (envPass.length > 0) {
    return {
      needs_setup: false,
      is_default_password: envPass === 'Admin@1234',
      source: 'env',
    };
  }
  const claimedHash = getSetting('admin_password_hash');
  if (claimedHash) {
    return {
      needs_setup: false,
      is_default_password: bcrypt.compareSync('Admin@1234', claimedHash),
      source: 'claimed',
    };
  }
  return {
    needs_setup: true,
    is_default_password: false,
    source: 'unclaimed',
  };
}

export function claimInitialAdminPassword(password: string): { ok: boolean; error_fa?: string } {
  const state = getAuthBootstrapState();
  if (!state.needs_setup) {
    return { ok: false, error_fa: 'رمز عبور مدیریت قبلاً تنظیم شده است.' };
  }
  if (!password || password.length < 6) {
    return { ok: false, error_fa: 'رمز عبور باید حداقل ۶ کاراکتر باشد.' };
  }
  const hash = bcrypt.hashSync(password, 10);
  setSetting('admin_password_hash', hash, true);
  writeAuditLog('admin', 'admin_password_claimed', 'رمز عبور اولیه پنل مدیریت با موفقیت تنظیم شد.');
  return { ok: true };
}

export function verifyAdminPassword(candidate: string): boolean {
  if (!candidate) return false;
  const envPass = getEnvAdminPassword();
  if (envPass.length > 0) {
    if (!envPasswordHashCache || envPasswordHashCache.raw !== envPass) {
      envPasswordHashCache = { raw: envPass, hash: bcrypt.hashSync(envPass, 10) };
    }
    return bcrypt.compareSync(candidate, envPasswordHashCache.hash);
  }
  const claimedHash = getSetting('admin_password_hash');
  if (!claimedHash) return false;
  return bcrypt.compareSync(candidate, claimedHash);
}

export function issueAdminToken(): { token: string; expires_in: string } {
  const token = jwt.sign({ sub: 'admin', role: 'admin' }, JWT_SECRET, {
    expiresIn: JWT_EXPIRES_IN,
  });
  return { token, expires_in: JWT_EXPIRES_IN };
}

export interface AuthenticatedRequest extends Request {
  adminActor?: string;
}

export function requireAdminAuth(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  const authHeader = req.headers.authorization || '';
  if (!authHeader.startsWith('Bearer ')) {
    res.status(401).json({ detail: 'دسترسی غیرمجاز؛ لطفاً ابتدا وارد پنل مدیریت شوید.' });
    return;
  }
  const token = authHeader.slice(7).trim();
  try {
    const decoded = jwt.verify(token, JWT_SECRET) as { sub?: string; role?: string };
    if (decoded.role !== 'admin') {
      res.status(403).json({ detail: 'سطح دسترسی نامعتبر است.' });
      return;
    }
    req.adminActor = decoded.sub || 'admin';
    next();
  } catch {
    res.status(401).json({ detail: 'نشست شما منقضی شده یا نامعتبر است. لطفاً مجدداً وارد شوید.' });
  }
}

/**
 * Validate outbound HTTP/HTTPS URLs to prevent SSRF to loopback, link-local, or private network ranges.
 */
export function assertSafeExternalUrl(rawUrl: string, allowedHostSuffixes?: string[]): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('نشانی اینترنتی نامعتبر است.');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('فقط پروتکل‌های HTTP و HTTPS مجاز هستند.');
  }
  const host = parsed.hostname.toLowerCase();
  if (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '::1' ||
    host === '0.0.0.0' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    /^10\./.test(host) ||
    /^127\./.test(host) ||
    /^169\.254\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[0-1])\./.test(host)
  ) {
    throw new Error('دسترسی به نشانی‌های شبکه داخلی یا محلی مجاز نیست.');
  }
  if (allowedHostSuffixes && allowedHostSuffixes.length > 0) {
    const ok = allowedHostSuffixes.some(
      (suffix) => host === suffix || host.endsWith('.' + suffix)
    );
    if (!ok) {
      throw new Error(`دامنه ${host} در فهرست دامنه‌های مجاز قرار ندارد.`);
    }
  }
  return parsed;
}
