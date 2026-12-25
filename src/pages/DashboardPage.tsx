import { useEffect, useState } from 'react';
import {
  CheckCircle2,
  AlertTriangle,
  RefreshCw,
  ArrowLeft,
  Radio,
  Sparkles,
  Send,
  MessageSquare,
} from 'lucide-react';
import { apiRequest } from '../lib/api';

export interface DashboardData {
  metrics: {
    active_watchlist_count: number;
    total_watchlist_count: number;
    internal_pending_count: number;
    recipients_total: number;
    recipients_shareholders: number;
    recipients_management: number;
    codal_total_count: number;
    codal_today_count: number;
    summarized_codal_count: number;
    formatted_internal_count: number;
    pending_admin_review_count: number;
    approved_ready_to_send_count: number;
    rejected_count: number;
    bale_posts_sent: number;
    sms_delivered_count: number;
    needs_attention_dispatches: number;
    latest_backup: {
      filename: string;
      created_at_jalali: string;
      type: string;
    } | null;
    latest_sync: {
      id: number;
      status: string;
      started_at_jalali: string;
      new_items_count: number;
    } | null;
  };
  integrations: {
    codal: { status: string; label: string; detail: string };
    ai: { status: string; label: string; detail: string };
    bale: { status: string; label: string; detail: string };
    sms: { status: string; label: string; detail: string };
  };
  readiness_checklist: Array<{
    id: string;
    label: string;
    ok: boolean;
    detail: string;
  }>;
  is_default_password: boolean;
}

interface DashboardPageProps {
  onNavigate: (page: string) => void;
  onRefreshBadge?: () => void;
}

export default function DashboardPage({ onNavigate, onRefreshBadge }: DashboardPageProps) {
  const [data, setData] = useState<DashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<DashboardData>('/dashboard/summary');
      setData(res);
      if (onRefreshBadge) onRefreshBadge();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در بارگذاری داشبورد');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  if (loading && !data) {
    return (
      <div className="space-y-6">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {[1, 2, 3, 4].map((n) => (
            <div key={n} className="h-28 bg-white border border-slate-200 rounded-lg animate-pulse" />
          ))}
        </div>
        <div className="h-64 bg-white border border-slate-200 rounded-lg animate-pulse" />
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="bg-white border border-red-200 rounded-lg p-6 text-sm text-red-700 flex items-center justify-between">
        <span>{error || 'خطا در دریافت اطلاعات داشبورد'}</span>
        <button
          type="button"
          onClick={load}
          className="px-3 py-1.5 bg-red-600 text-white rounded-md text-xs font-medium"
        >
          تلاش مجدد
        </button>
      </div>
    );
  }

  const m = data.metrics;
  const readyCount = data.readiness_checklist.filter((c) => c.ok).length;

  return (
    <div className="space-y-8">
      {/* Page Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-slate-900">داشبورد اجرایی سامانه</h1>
          <p className="text-sm text-slate-500 mt-1">
            نمای کلی پایش زنده کدال، وضعیت تأیید اطلاعیه‌ها و گزارش ارسال به سهامداران و مدیران
          </p>
        </div>
        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={load}
            className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 transition-colors cursor-pointer whitespace-nowrap"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            بروزرسانی آمار
          </button>
          <button
            type="button"
            onClick={() => onNavigate('codal')}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-[#0F2942] rounded-md hover:bg-[#163a5c] transition-colors cursor-pointer whitespace-nowrap"
          >
            پایش زنده کدال
            <ArrowLeft className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Primary Workflow & Data KPIs */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <button
          type="button"
          onClick={() => onNavigate('workbench')}
          className="text-right bg-white border border-slate-200 hover:border-slate-300 rounded-lg p-5 transition-colors cursor-pointer"
        >
          <div className="text-xs font-medium text-slate-500">در انتظار تأیید ادمین</div>
          <div className="mt-2 text-3xl font-bold text-slate-900 tabular-nums">
            {m.pending_admin_review_count.toLocaleString('fa-IR')}
          </div>
          <div className="mt-2 text-xs text-slate-500 flex items-center justify-between">
            <span>میز کار تأیید (کدال و داخلی)</span>
            <ArrowLeft className="w-3.5 h-3.5 text-slate-400" />
          </div>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('workbench')}
          className="text-right bg-white border border-slate-200 hover:border-slate-300 rounded-lg p-5 transition-colors cursor-pointer"
        >
          <div className="text-xs font-medium text-slate-500">تأیید شده و آماده ارسال</div>
          <div className="mt-2 text-3xl font-bold text-emerald-700 tabular-nums">
            {m.approved_ready_to_send_count.toLocaleString('fa-IR')}
          </div>
          <div className="mt-2 text-xs text-slate-500 flex items-center justify-between">
            <span>رد/بایگانی شده: {m.rejected_count.toLocaleString('fa-IR')}</span>
            <ArrowLeft className="w-3.5 h-3.5 text-slate-400" />
          </div>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('codal')}
          className="text-right bg-white border border-slate-200 hover:border-slate-300 rounded-lg p-5 transition-colors cursor-pointer"
        >
          <div className="text-xs font-medium text-slate-500">آرشیو اطلاعیه‌های کدال</div>
          <div className="mt-2 text-3xl font-bold text-slate-900 tabular-nums">
            {m.codal_total_count.toLocaleString('fa-IR')}
          </div>
          <div className="mt-2 text-xs text-slate-500 tabular-nums">
            امروز: {m.codal_today_count.toLocaleString('fa-IR')} · خلاصه‌شده: {m.summarized_codal_count.toLocaleString('fa-IR')}
          </div>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('recipients')}
          className="text-right bg-white border border-slate-200 hover:border-slate-300 rounded-lg p-5 transition-colors cursor-pointer"
        >
          <div className="text-xs font-medium text-slate-500">مخاطبین فعال</div>
          <div className="mt-2 text-3xl font-bold text-slate-900 tabular-nums">
            {m.recipients_total.toLocaleString('fa-IR')}
          </div>
          <div className="mt-2 text-xs text-slate-500 tabular-nums">
            سهامداران: {m.recipients_shareholders.toLocaleString('fa-IR')} · مدیریتی: {m.recipients_management.toLocaleString('fa-IR')}
          </div>
        </button>
      </div>

      {/* Dispatch & Operations Strip */}
      <div className="bg-white border border-slate-200 rounded-lg divide-y md:divide-y-0 md:divide-x md:divide-x-reverse divide-slate-200 grid grid-cols-1 md:grid-cols-4">
        <div className="p-5">
          <div className="text-xs text-slate-500">ارسال موفق به کانال بله</div>
          <div className="mt-1.5 text-2xl font-bold text-slate-900 tabular-nums">
            {m.bale_posts_sent.toLocaleString('fa-IR')}
          </div>
          <div className="mt-1 text-xs text-slate-500">پست رسمی منتشرشده</div>
        </div>
        <div className="p-5">
          <div className="text-xs text-slate-500">پیامک‌های تحویل‌شده</div>
          <div className="mt-1.5 text-2xl font-bold text-slate-900 tabular-nums">
            {m.sms_delivered_count.toLocaleString('fa-IR')}
          </div>
          <div className="mt-1 text-xs text-slate-500">مجموع ارسال موفق به اپراتور</div>
        </div>
        <div className="p-5">
          <div className="text-xs text-slate-500">نیازمند بررسی / تلاش مجدد</div>
          <div
            className={`mt-1.5 text-2xl font-bold tabular-nums ${
              m.needs_attention_dispatches > 0 ? 'text-amber-600' : 'text-slate-900'
            }`}
          >
            {m.needs_attention_dispatches.toLocaleString('fa-IR')}
          </div>
          <div className="mt-1 text-xs text-slate-500">ارسال ناقص یا خطادار</div>
        </div>
        <div className="p-5">
          <div className="text-xs text-slate-500">واچ‌لیست فعال و آخرین بکاپ</div>
          <div className="mt-1.5 text-2xl font-bold text-slate-900 tabular-nums">
            {m.active_watchlist_count.toLocaleString('fa-IR')}
            <span className="text-sm font-normal text-slate-400 mr-1">
              / {m.total_watchlist_count.toLocaleString('fa-IR')} نماد
            </span>
          </div>
          <div className="mt-1 text-xs text-slate-500 tabular-nums truncate">
            {m.latest_backup ? `بکاپ: ${m.latest_backup.created_at_jalali}` : 'هنوز بکاپ گرفته نشده است'}
          </div>
        </div>
      </div>

      {/* Two-Column Lower Section: Live Integrations & System Readiness */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* 4 Integration Statuses */}
        <div className="lg:col-span-6 bg-white border border-slate-200 rounded-lg">
          <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
            <h2 className="text-sm font-bold text-slate-900">وضعیت اتصالات زنده سامانه</h2>
            <button
              type="button"
              onClick={() => onNavigate('settings')}
              className="text-xs font-medium text-[#0F2942] hover:underline cursor-pointer"
            >
              مدیریت تنظیمات
            </button>
          </div>
          <div className="divide-y divide-slate-100">
            {[
              {
                key: 'codal',
                title: 'سامانه کدال (Codal.ir)',
                icon: Radio,
                info: data.integrations.codal,
              },
              {
                key: 'ai',
                title: 'موتور خلاصه‌سازی هوش مصنوعی',
                icon: Sparkles,
                info: data.integrations.ai,
              },
              {
                key: 'bale',
                title: 'ربات و کانال بله (Bale Bot API)',
                icon: Send,
                info: data.integrations.bale,
              },
              {
                key: 'sms',
                title: 'وب‌سرویس پنل پیامکی',
                icon: MessageSquare,
                info: data.integrations.sms,
              },
            ].map((item) => {
              const Icon = item.icon;
              const isOk = item.info.status === 'connected';
              return (
                <div key={item.key} className="px-5 py-4 flex items-center justify-between gap-4">
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="w-9 h-9 rounded-md bg-slate-100 text-slate-700 flex items-center justify-center shrink-0">
                      <Icon className="w-4 h-4" />
                    </div>
                    <div className="min-w-0">
                      <div className="text-sm font-semibold text-slate-900">{item.title}</div>
                      <div className="text-xs text-slate-500 truncate mt-0.5">{item.info.detail}</div>
                    </div>
                  </div>
                  <div
                    className={`text-xs font-semibold shrink-0 flex items-center gap-1.5 ${
                      isOk ? 'text-emerald-700' : 'text-amber-700'
                    }`}
                  >
                    {isOk ? (
                      <CheckCircle2 className="w-4 h-4" />
                    ) : (
                      <AlertTriangle className="w-4 h-4" />
                    )}
                    <span>{item.info.label}</span>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* System Readiness Checklist */}
        <div className="lg:col-span-6 bg-white border border-slate-200 rounded-lg">
          <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
            <h2 className="text-sm font-bold text-slate-900">چک‌لیست آمادگی سامانه پیش از ارائه</h2>
            <span className="text-xs font-medium text-slate-500 tabular-nums">
              {readyCount.toLocaleString('fa-IR')} از {data.readiness_checklist.length.toLocaleString('fa-IR')} مورد آماده
            </span>
          </div>
          <div className="divide-y divide-slate-100">
            {data.readiness_checklist.map((item) => (
              <div key={item.id} className="px-5 py-3 flex items-start justify-between gap-3">
                <div className="flex items-start gap-2.5">
                  {item.ok ? (
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 mt-0.5 shrink-0" />
                  ) : (
                    <AlertTriangle className="w-4 h-4 text-amber-600 mt-0.5 shrink-0" />
                  )}
                  <div>
                    <div className="text-sm font-medium text-slate-900">{item.label}</div>
                    <div className="text-xs text-slate-500 mt-0.5">{item.detail}</div>
                  </div>
                </div>
                <span
                  className={`text-xs font-medium shrink-0 ${
                    item.ok ? 'text-emerald-700' : 'text-amber-700'
                  }`}
                >
                  {item.ok ? 'آماده' : 'نیاز به اقدام'}
                </span>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
