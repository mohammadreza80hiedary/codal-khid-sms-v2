import { useEffect, useState } from 'react';
import {
  RefreshCw,
  Download,
  Sparkles,
  ExternalLink,
  FileText,
  History,
  X,
  Copy,
  Check,
  AlertCircle,
  ClipboardCheck,
  Search,
  Activity,
  CheckCircle2,
} from 'lucide-react';
import {
  apiRequest,
  addDaysJalaliClient,
  getTodayJalaliClient,
  isSafeExternalHref,
} from '../lib/api';
import JalaliDatePicker from '../components/JalaliDatePicker';

interface WatchlistOption {
  id: number;
  symbol: string;
  company_name_fa: string;
  is_core: boolean;
  is_active: boolean;
}

interface CodalRow {
  id: number;
  tracing_no: string;
  symbol: string;
  company_name_fa: string;
  is_core: boolean;
  title: string;
  letter_code: string | null;
  publish_date_jalali: string;
  codal_url: string;
  has_html: boolean;
  has_pdf: boolean;
  has_excel: boolean;
  pdf_url: string | null;
  excel_url: string | null;
  content_status: string;
  content_error: string | null;
  summary_status: string;
  has_summary: boolean;
  latest_summary_status: string | null;
  announcement_type_fa: string | null;
}

interface SyncErrorEntry {
  symbol: string;
  error: string;
  category?: string;
  category_label_fa?: string;
  http_status?: number | null;
  hint_fa?: string;
}

interface SyncRun {
  id: number;
  mode: string;
  from_date_jalali: string;
  to_date_jalali: string;
  status: string;
  total_symbols: number;
  processed_symbols: number;
  current_symbol: string | null;
  new_items_count: number;
  duplicate_items_count: number;
  failed_symbols_count: number;
  error_log: SyncErrorEntry[];
  started_at_jalali: string;
  finished_at_jalali: string | null;
}

interface CodalDiagnosticResult {
  ok: boolean;
  diagnostic_code?: 'ok' | 'geo_or_waf_block' | 'timeout' | 'network_error' | 'parse_error' | 'upstream_error';
  category: string;
  category_label_fa: string;
  http_status: number | null;
  latency_ms: number;
  dns_resolved_ips: string[];
  dns_ms: number | null;
  tcp_reachable: boolean | null;
  proxy_used: string | null;
  proxy_source: 'override' | 'settings' | 'env' | 'none';
  execution_environment: 'liara_cloud' | 'cloud_sandbox' | 'local_server';
  sanitized_headers: Record<string, string>;
  response_snippet: string | null;
  letters_sample_count: number | null;
  summary_fa: string;
  root_cause_hint_fa: string;
}

interface AiBatchJob {
  id: number;
  status: string;
  total_items: number;
  processed_items: number;
  succeeded_count: number;
  failed_count: number;
  current_item_title: string | null;
  error_log: Array<{ announcement_id: number; title: string; error: string }>;
}

interface CodalDetail {
  id: number;
  tracing_no: string;
  symbol: string;
  company_name_fa: string;
  is_core: boolean;
  title: string;
  letter_code: string | null;
  publish_date_jalali: string;
  codal_url: string;
  pdf_url: string | null;
  excel_url: string | null;
  content_status: string;
  extracted_text: string;
  content_error: string | null;
  summary_status: string;
  latest_summary: {
    id: number;
    version: number;
    announcement_type_fa: string;
    headline_fa: string;
    key_facts: Array<{ label: string; value: string }>;
    sms_text_fa: string;
    bale_text_fa: string;
    warnings: string[];
    model_name: string;
    input_mode: string;
    prompt_tokens: number | null;
    output_tokens: number | null;
    status: string;
    error_message: string | null;
  } | null;
}

interface CodalPageProps {
  onOpenWorkbench: (sourceType: 'codal', sourceId: number) => void;
}

export default function CodalPage({ onOpenWorkbench }: CodalPageProps) {
  const today = getTodayJalaliClient();
  const [fromDate, setFromDate] = useState(addDaysJalaliClient(today, -7));
  const [toDate, setToDate] = useState(today);
  const [watchlist, setWatchlist] = useState<WatchlistOption[]>([]);
  const [selectedSymbolIds, setSelectedSymbolIds] = useState<number[]>([]);
  const [syncCoreOnly, setSyncCoreOnly] = useState(false);

  // Archive filters
  const [search, setSearch] = useState('');
  const [filterSymbol, setFilterSymbol] = useState('');
  const [filterCoreOnly, setFilterCoreOnly] = useState(false);
  const [filterSummaryStatus, setFilterSummaryStatus] = useState('all');
  const [page, setPage] = useState(1);
  const [rows, setRows] = useState<CodalRow[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Active sync run (polled ONLY while status === 'running')
  const [activeSyncRun, setActiveSyncRun] = useState<SyncRun | null>(null);
  const [showSyncErrors, setShowSyncErrors] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [syncHistory, setSyncHistory] = useState<SyncRun[]>([]);

  // Live Codal connectivity diagnostic
  const [diagTesting, setDiagTesting] = useState(false);
  const [diagResult, setDiagResult] = useState<CodalDiagnosticResult | null>(null);
  const [showDiagDetails, setShowDiagDetails] = useState(false);

  // Batch AI summarization
  const [checkedIds, setCheckedIds] = useState<number[]>([]);
  const [activeAiJob, setActiveAiJob] = useState<AiBatchJob | null>(null);
  const [summarizingRowId, setSummarizingRowId] = useState<number | null>(null);

  // Detail Drawer
  const [detail, setDetail] = useState<CodalDetail | null>(null);
  const [detailTab, setDetailTab] = useState<'facts' | 'sms' | 'bale' | 'raw'>('facts');
  const [detailLoading, setDetailLoading] = useState(false);
  const [fetchingContent, setFetchingContent] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const loadWatchlist = async () => {
    try {
      const list = await apiRequest<WatchlistOption[]>('/watchlist');
      setWatchlist(list);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در بارگذاری واچ‌لیست نمادها');
    }
  };

  const loadArchive = async (targetPage = page) => {
    setLoading(true);
    setError(null);
    try {
      const q = new URLSearchParams({
        page: String(targetPage),
        page_size: '20',
      });
      if (search.trim()) q.set('search', search.trim());
      if (filterSymbol) q.set('symbol', filterSymbol);
      if (filterCoreOnly) q.set('core_only', 'true');
      if (filterSummaryStatus !== 'all') q.set('summary_status', filterSummaryStatus);

      const res = await apiRequest<{ total: number; items: CodalRow[] }>(
        `/codal/announcements?${q.toString()}`
      );
      setRows(res.items);
      setTotal(res.total);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در دریافت آرشیو کدال');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadWatchlist();
  }, []);

  useEffect(() => {
    void loadArchive(page);
  }, [page, filterSymbol, filterCoreOnly, filterSummaryStatus]);

  // Poll active Codal sync run ONLY while running
  useEffect(() => {
    if (!activeSyncRun || activeSyncRun.status !== 'running') return;
    const timer = setInterval(async () => {
      try {
        const updated = await apiRequest<SyncRun>(`/codal/sync/runs/${activeSyncRun.id}`);
        setActiveSyncRun(updated);
        if (updated.status !== 'running') {
          clearInterval(timer);
          if (updated.error_log.length > 0) {
            setShowSyncErrors(true);
          }
          void loadArchive(1);
        }
      } catch (err) {
        clearInterval(timer);
        setError(err instanceof Error ? err.message : 'خطا در پیگیری وضعیت همگام‌سازی کدال');
      }
    }, 1500);
    return () => clearInterval(timer);
  }, [activeSyncRun?.id, activeSyncRun?.status]);

  // Poll active AI batch job ONLY while running
  useEffect(() => {
    if (!activeAiJob || activeAiJob.status !== 'running') return;
    const timer = setInterval(async () => {
      try {
        const updated = await apiRequest<AiBatchJob>(`/ai/jobs/${activeAiJob.id}`);
        setActiveAiJob(updated);
        if (updated.status !== 'running') {
          clearInterval(timer);
          setCheckedIds([]);
          void loadArchive(page);
        }
      } catch {
        clearInterval(timer);
      }
    }, 1500);
    return () => clearInterval(timer);
  }, [activeAiJob?.id, activeAiJob?.status]);

  const resolveSyncSymbolIds = (): number[] | undefined => {
    if (syncCoreOnly) {
      const core = watchlist.find((w) => w.is_core);
      return core ? [core.id] : undefined;
    }
    return selectedSymbolIds.length > 0 ? selectedSymbolIds : undefined;
  };

  const handleManualUpdate = async () => {
    setError(null);
    try {
      const res = await apiRequest<{ run_id: number }>('/codal/sync/update', {
        method: 'POST',
        body: { symbol_ids: resolveSyncSymbolIds() },
      });
      const run = await apiRequest<SyncRun>(`/codal/sync/runs/${res.run_id}`);
      setActiveSyncRun(run);
      setShowSyncErrors(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در شروع آپدیت کدال');
    }
  };

  const handleRangeSync = async () => {
    setError(null);
    try {
      const res = await apiRequest<{ run_id: number }>('/codal/sync/range', {
        method: 'POST',
        body: {
          from_date_jalali: fromDate,
          to_date_jalali: toDate,
          symbol_ids: resolveSyncSymbolIds(),
        },
      });
      const run = await apiRequest<SyncRun>(`/codal/sync/runs/${res.run_id}`);
      setActiveSyncRun(run);
      setShowSyncErrors(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در شروع دریافت بازه کدال');
    }
  };

  const handleTestCodalConnection = async () => {
    setDiagTesting(true);
    setError(null);
    try {
      const res = await apiRequest<CodalDiagnosticResult>('/codal/test-connection', {
        method: 'POST',
        body: {},
      });
      setDiagResult(res);
      setShowDiagDetails(!res.ok);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در اجرای تست اتصال کدال');
    } finally {
      setDiagTesting(false);
    }
  };

  const openSyncHistory = async () => {
    setHistoryOpen(true);
    try {
      const runs = await apiRequest<SyncRun[]>('/codal/sync/runs');
      setSyncHistory(runs);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در دریافت تاریخچه همگام‌سازی');
    }
  };

  const openDetailDrawer = async (id: number, defaultTab: 'facts' | 'raw' = 'facts') => {
    setDetailLoading(true);
    setDetailTab(defaultTab);
    try {
      const data = await apiRequest<CodalDetail>(`/codal/announcements/${id}`);
      setDetail(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در دریافت جزئیات اطلاعیه');
    } finally {
      setDetailLoading(false);
    }
  };

  const handleFetchContent = async (id: number) => {
    setFetchingContent(true);
    try {
      await apiRequest(`/codal/announcements/${id}/fetch-content`, { method: 'POST' });
      const updated = await apiRequest<CodalDetail>(`/codal/announcements/${id}`);
      setDetail(updated);
      void loadArchive(page);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در دریافت محتوای اطلاعیه');
    } finally {
      setFetchingContent(false);
    }
  };

  const handleSummarizeSingle = async (id: number, force = false) => {
    setSummarizingRowId(id);
    setError(null);
    try {
      await apiRequest(`/ai/summarize/codal/${id}`, {
        method: 'POST',
        body: { force_regenerate: force },
      });
      void loadArchive(page);
      if (detail && detail.id === id) {
        const updated = await apiRequest<CodalDetail>(`/codal/announcements/${id}`);
        setDetail(updated);
        setDetailTab('facts');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در خلاصه‌سازی هوشمند');
    } finally {
      setSummarizingRowId(null);
    }
  };

  const handleBatchSummarize = async () => {
    if (checkedIds.length === 0) return;
    setError(null);
    try {
      const res = await apiRequest<{ job_id: number }>('/ai/summarize/codal/batch', {
        method: 'POST',
        body: { announcement_ids: checkedIds, force_regenerate: false },
      });
      const job = await apiRequest<AiBatchJob>(`/ai/jobs/${res.job_id}`);
      setActiveAiJob(job);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در خلاصه‌سازی گروهی');
    }
  };

  const applyPreset = (daysBack: number) => {
    const t = getTodayJalaliClient();
    setToDate(t);
    setFromDate(daysBack === 0 ? t : addDaysJalaliClient(t, -daysBack));
  };

  const copyText = (key: string, value: string) => {
    void navigator.clipboard.writeText(value);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 1800);
  };

  const summaryStatusLabel = (status: string) => {
    switch (status) {
      case 'ready':
        return { text: 'خلاصه آماده', cls: 'text-emerald-700' };
      case 'approved':
        return { text: 'تأیید شده', cls: 'text-sky-700' };
      case 'sent':
        return { text: 'ارسال شده', cls: 'text-slate-600' };
      default:
        return { text: 'در انتظار خلاصه', cls: 'text-amber-700' };
    }
  };

  const contentStatusLabel = (status: string) => {
    switch (status) {
      case 'fetched':
        return { text: 'کش شده', cls: 'text-emerald-700' };
      case 'failed':
        return { text: 'خطا', cls: 'text-red-600' };
      default:
        return { text: 'دریافت نشده', cls: 'text-slate-500' };
    }
  };

  const totalPages = Math.max(1, Math.ceil(total / 20));

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-slate-900">آرشیو و پایش زنده اطلاعیه‌های کدال</h1>
          <p className="text-sm text-slate-500 mt-1">
            دریافت مستقیم از سامانه کدال بدون داده ساختگی، کش محلی متن کامل و خلاصه‌سازی ساختاریافته
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={handleTestCodalConnection}
            disabled={diagTesting}
            className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 disabled:opacity-60 cursor-pointer whitespace-nowrap"
          >
            <Activity className={`w-3.5 h-3.5 ${diagTesting ? 'animate-pulse text-sky-700' : ''}`} />
            {diagTesting ? 'در حال تست اتصال کدال...' : 'تست اتصال کدال'}
          </button>
          <button
            type="button"
            onClick={openSyncHistory}
            className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 cursor-pointer whitespace-nowrap"
          >
            <History className="w-3.5 h-3.5" />
            تاریخچه همگام‌سازی
          </button>
          <button
            type="button"
            onClick={handleManualUpdate}
            disabled={activeSyncRun?.status === 'running'}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-[#0F2942] hover:bg-[#163a5c] disabled:opacity-60 rounded-md cursor-pointer whitespace-nowrap"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${activeSyncRun?.status === 'running' ? 'animate-spin' : ''}`} />
            آپدیت (بررسی اطلاعیه‌های جدید)
          </button>
        </div>
      </div>

      {/* Live Codal Diagnostic Panel */}
      {diagResult && (
        <div
          className={`rounded-lg border p-4 space-y-3 ${
            diagResult.ok
              ? 'bg-emerald-50/70 border-emerald-200'
              : 'bg-amber-50/80 border-amber-300'
          }`}
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex items-start gap-2.5">
              {diagResult.ok ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-700 mt-0.5 shrink-0" />
              ) : (
                <AlertCircle className="w-4 h-4 text-amber-700 mt-0.5 shrink-0" />
              )}
              <div className="space-y-1">
                <div className="text-xs font-bold text-slate-900">
                  نتیجه تست اتصال کدال: {diagResult.category_label_fa}
                </div>
                <p className="text-xs text-slate-700 leading-relaxed">{diagResult.summary_fa}</p>
                <p className="text-xs text-slate-800 bg-white/80 border border-slate-200 rounded px-2.5 py-1.5 leading-relaxed">
                  <span className="font-semibold">راهنمای رفع مشکل: </span>
                  {diagResult.root_cause_hint_fa}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setDiagResult(null)}
              className="text-slate-400 hover:text-slate-700 cursor-pointer"
              aria-label="بستن نتیجه تست"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-slate-600 tabular-nums border-t border-slate-200/70 pt-2">
            <span>
              کد تشخیص:{' '}
              <strong className="font-mono-num">{diagResult.diagnostic_code || diagResult.category}</strong>
            </span>
            <span>
              وضعیت HTTP: <strong className="font-mono-num">{diagResult.http_status ?? 'بدون پاسخ'}</strong>
            </span>
            <span>
              زمان پاسخ: <strong className="font-mono-num">{diagResult.latency_ms} ms</strong>
            </span>
            <span>
              DNS:{' '}
              <strong className="font-mono-num">
                {diagResult.dns_resolved_ips.length > 0
                  ? `${diagResult.dns_resolved_ips.join(', ')} (${diagResult.dns_ms ?? 0} ms)`
                  : 'ناموفق'}
              </strong>
            </span>
            <span>
              محیط اجرا:{' '}
              <strong>
                {diagResult.execution_environment === 'liara_cloud'
                  ? 'سرور ابری لیارا (Liara)'
                  : diagResult.execution_environment === 'cloud_sandbox'
                  ? 'سرور ابری (خارج از ایران)'
                  : 'سرور محلی'}
              </strong>
            </span>
            <span>
              پروکسی:{' '}
              <strong className="font-mono-num">
                {diagResult.proxy_used ? `${diagResult.proxy_used} (${diagResult.proxy_source})` : 'مستقیم (بدون پروکسی)'}
              </strong>
            </span>
            {(Object.keys(diagResult.sanitized_headers).length > 0 || diagResult.response_snippet) && (
              <button
                type="button"
                onClick={() => setShowDiagDetails((v) => !v)}
                className="text-[#0F2942] font-semibold hover:underline cursor-pointer mr-auto"
              >
                {showDiagDetails ? 'مخفی‌سازی هدرها و نمونه پاسخ' : 'مشاهده هدرها و نمونه پاسخ'}
              </button>
            )}
          </div>

          {showDiagDetails &&
            (Object.keys(diagResult.sanitized_headers).length > 0 || diagResult.response_snippet) && (
              <div className="bg-white border border-slate-200 rounded-md p-3 space-y-2 text-[11px]">
                {Object.keys(diagResult.sanitized_headers).length > 0 && (
                  <div>
                    <div className="font-semibold text-slate-700 mb-1">هدرهای پاسخ (پاک‌سازی‌شده):</div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-1 font-mono-num text-slate-600" dir="ltr">
                      {Object.entries(diagResult.sanitized_headers).map(([k, v]) => (
                        <div key={k} className="truncate">
                          <span className="font-semibold text-slate-800">{k}:</span> {v}
                        </div>
                      ))}
                    </div>
                  </div>
                )}
                {diagResult.response_snippet && (
                  <div>
                    <div className="font-semibold text-slate-700 mb-1">بخشی از پاسخ دریافتی:</div>
                    <div className="font-mono-num text-slate-600 bg-slate-50 border border-slate-200 rounded p-2 break-all" dir="ltr">
                      {diagResult.response_snippet}
                    </div>
                  </div>
                )}
              </div>
            )}
        </div>
      )}

      {error && (
        <div className="p-3.5 rounded-lg bg-red-50 border border-red-200 text-sm text-red-700 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </div>
          <button type="button" onClick={() => setError(null)} className="text-red-500 hover:text-red-800">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* User-Triggered Jalali Range Sync Control Bar */}
      <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-sm font-bold text-slate-900">دریافت زنده بازه تاریخ شمسی از کدال</h2>
          <div className="flex items-center gap-1 bg-slate-100 p-1 rounded-md">
            {[
              { label: 'امروز', days: 0 },
              { label: '۷ روز اخیر', days: 7 },
              { label: '۳۰ روز اخیر', days: 30 },
              { label: '۳ ماه اخیر', days: 90 },
            ].map((p) => (
              <button
                key={p.label}
                type="button"
                onClick={() => applyPreset(p.days)}
                className="px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-white hover:text-slate-900 rounded transition-colors cursor-pointer whitespace-nowrap"
              >
                {p.label}
              </button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
          <div className="md:col-span-3">
            <JalaliDatePicker label="از تاریخ (شمسی)" value={fromDate} onChange={setFromDate} />
          </div>
          <div className="md:col-span-3">
            <JalaliDatePicker label="تا تاریخ (شمسی)" value={toDate} onChange={setToDate} />
          </div>
          <div className="md:col-span-4">
            <label className="block text-xs font-medium text-slate-600 mb-1">محدوده نمادها</label>
            <div className="flex items-center gap-2">
              <select
                value={syncCoreOnly ? '__core__' : selectedSymbolIds.length === 1 ? String(selectedSymbolIds[0]) : ''}
                onChange={(e) => {
                  const val = e.target.value;
                  if (val === '__core__') {
                    setSyncCoreOnly(true);
                    setSelectedSymbolIds([]);
                  } else if (val === '') {
                    setSyncCoreOnly(false);
                    setSelectedSymbolIds([]);
                  } else {
                    setSyncCoreOnly(false);
                    setSelectedSymbolIds([Number(val)]);
                  }
                }}
                className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900/15"
              >
                <option value="">همه نمادهای فعال واچ‌لیست</option>
                <option value="__core__">فقط شرکت سرمایه‌گذاری توسعه خوزستان</option>
                {watchlist
                  .filter((w) => !w.is_core && w.is_active)
                  .map((w) => (
                    <option key={w.id} value={String(w.id)}>
                      {w.symbol} — {w.company_name_fa}
                    </option>
                  ))}
              </select>
            </div>
          </div>
          <div className="md:col-span-2">
            <button
              type="button"
              onClick={handleRangeSync}
              disabled={activeSyncRun?.status === 'running'}
              className="w-full py-2 px-3 bg-emerald-700 hover:bg-emerald-800 disabled:opacity-60 text-white text-xs font-semibold rounded-md inline-flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" />
              دریافت بازه انتخابی
            </button>
          </div>
        </div>
      </div>

      {/* Active Codal Sync Progress Banner */}
      {activeSyncRun && (
        <div className="bg-white border border-slate-300 rounded-lg p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="font-semibold text-slate-900">
              {activeSyncRun.status === 'running'
                ? `در حال دریافت زنده از کدال (${activeSyncRun.current_symbol || '...'})`
                : activeSyncRun.status === 'completed'
                ? 'همگام‌سازی کدال با موفقیت به پایان رسید'
                : activeSyncRun.status === 'partial_error'
                ? 'همگام‌سازی با برخی خطاها به پایان رسید'
                : 'خطا در اتصال به سرور کدال'}
            </div>
            <div className="flex items-center gap-3 text-slate-600 tabular-nums">
              <span>
                پیشرفت: {activeSyncRun.processed_symbols} / {activeSyncRun.total_symbols} نماد
              </span>
              <span>·</span>
              <span className="text-emerald-700 font-medium">جدید: {activeSyncRun.new_items_count}</span>
              <span>·</span>
              <span>تکراری: {activeSyncRun.duplicate_items_count}</span>
              {activeSyncRun.status !== 'running' && (
                <button
                  type="button"
                  onClick={() => setActiveSyncRun(null)}
                  className="text-slate-400 hover:text-slate-700 mr-2"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>
          </div>
          <div className="w-full h-2 bg-slate-100 rounded-full overflow-hidden">
            <div
              className={`h-full transition-all duration-300 ${
                activeSyncRun.status === 'failed'
                  ? 'bg-red-600'
                  : activeSyncRun.status === 'partial_error'
                  ? 'bg-amber-500'
                  : 'bg-[#0F2942]'
              }`}
              style={{
                width: `${
                  activeSyncRun.total_symbols > 0
                    ? Math.round((activeSyncRun.processed_symbols / activeSyncRun.total_symbols) * 100)
                    : 0
                }%`,
              }}
            />
          </div>
          {activeSyncRun.error_log.length > 0 && (
            <div>
              <button
                type="button"
                onClick={() => setShowSyncErrors((s) => !s)}
                className="text-xs font-medium text-amber-700 hover:underline cursor-pointer"
              >
                {showSyncErrors ? 'بستن جزئیات خطاها' : `مشاهده ${activeSyncRun.error_log.length} خطا / هشدار`}
              </button>
              {showSyncErrors && (
                <ul className="mt-2 space-y-2 text-xs text-red-800 bg-red-50 border border-red-200 rounded-md p-3">
                  {activeSyncRun.error_log.map((e, i) => (
                    <li key={i} className="space-y-0.5 pb-2 border-b border-red-200/60 last:border-b-0 last:pb-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-bold">{e.symbol}</span>
                        {e.category_label_fa && (
                          <span className="text-[11px] font-semibold text-amber-800">
                            ({e.category_label_fa})
                          </span>
                        )}
                        {e.http_status && (
                          <span className="text-[11px] font-mono-num text-red-700">
                            HTTP {e.http_status}
                          </span>
                        )}
                      </div>
                      <div>{e.error}</div>
                      {e.hint_fa && (
                        <div className="text-[11px] text-slate-700 bg-white/80 border border-red-200/70 rounded px-2 py-1 mt-1">
                          <span className="font-semibold">راهنما: </span>
                          {e.hint_fa}
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
      )}

      {/* Active AI Batch Job Progress Banner */}
      {activeAiJob && (
        <div className="bg-white border border-slate-300 rounded-lg p-4 space-y-2">
          <div className="flex items-center justify-between text-xs">
            <span className="font-semibold text-slate-900">
              {activeAiJob.status === 'running'
                ? `خلاصه‌سازی هوشمند گروهی: ${activeAiJob.current_item_title || '...'}`
                : 'خلاصه‌سازی گروهی پایان یافت'}
            </span>
            <div className="flex items-center gap-3 tabular-nums text-slate-600">
              <span>
                {activeAiJob.processed_items} / {activeAiJob.total_items}
              </span>
              <span className="text-emerald-700">موفق: {activeAiJob.succeeded_count}</span>
              {activeAiJob.failed_count > 0 && (
                <span className="text-red-600">خطا: {activeAiJob.failed_count}</span>
              )}
              {activeAiJob.status !== 'running' && (
                <button type="button" onClick={() => setActiveAiJob(null)} className="text-slate-400">
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>
          </div>
          <div className="w-full h-1.5 bg-slate-100 rounded-full overflow-hidden">
            <div
              className="h-full bg-emerald-600 transition-all"
              style={{
                width: `${
                  activeAiJob.total_items > 0
                    ? Math.round((activeAiJob.processed_items / activeAiJob.total_items) * 100)
                    : 0
                }%`,
              }}
            />
          </div>
        </div>
      )}

      {/* Archive Filter & Batch Action Bar */}
      <div className="bg-white border border-slate-200 rounded-lg">
        <div className="p-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="relative">
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    setPage(1);
                    void loadArchive(1);
                  }
                }}
                placeholder="جستجوی عنوان، نماد یا شماره پیگیری..."
                className="w-64 pr-9 pl-3 py-1.5 text-sm border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900/15"
              />
              <Search className="w-4 h-4 text-slate-400 absolute right-3 top-2" />
            </div>

            <select
              value={filterSymbol}
              onChange={(e) => {
                setFilterSymbol(e.target.value);
                setPage(1);
              }}
              className="px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-md"
            >
              <option value="">همه نمادها</option>
              {watchlist
                .filter((w) => w.symbol)
                .map((w) => (
                  <option key={w.id} value={w.symbol}>
                    {w.symbol}
                  </option>
                ))}
            </select>

            <select
              value={filterSummaryStatus}
              onChange={(e) => {
                setFilterSummaryStatus(e.target.value);
                setPage(1);
              }}
              className="px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-md"
            >
              <option value="all">همه وضعیت‌های خلاصه</option>
              <option value="pending">در انتظار خلاصه</option>
              <option value="ready">خلاصه آماده</option>
              <option value="approved">تأیید شده</option>
              <option value="sent">ارسال شده</option>
            </select>

            <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer px-2">
              <input
                type="checkbox"
                checked={filterCoreOnly}
                onChange={(e) => {
                  setFilterCoreOnly(e.target.checked);
                  setPage(1);
                }}
                className="rounded border-slate-300"
              />
              فقط توسعه خوزستان
            </label>
          </div>

          <div className="flex items-center gap-2">
            {checkedIds.length > 0 && (
              <button
                type="button"
                onClick={handleBatchSummarize}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-[#0F2942] text-white text-xs font-medium rounded-md hover:bg-[#163a5c] cursor-pointer whitespace-nowrap"
              >
                <Sparkles className="w-3.5 h-3.5" />
                خلاصه‌سازی موارد انتخاب‌شده ({checkedIds.length})
              </button>
            )}
            <span className="text-xs text-slate-500 tabular-nums">
              مجموع: {total.toLocaleString('fa-IR')} اطلاعیه
            </span>
          </div>
        </div>

        {/* Archive Table */}
        <div className="overflow-x-auto">
          <table className="w-full text-right border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                <th className="py-3 px-3 w-10">
                  <input
                    type="checkbox"
                    checked={rows.length > 0 && checkedIds.length === rows.length}
                    onChange={(e) =>
                      setCheckedIds(e.target.checked ? rows.map((r) => r.id).slice(0, 15) : [])
                    }
                  />
                </th>
                <th className="py-3 px-3">نماد و شرکت</th>
                <th className="py-3 px-3">عنوان اطلاعیه و دسته‌بندی</th>
                <th className="py-3 px-3 whitespace-nowrap">تاریخ انتشار</th>
                <th className="py-3 px-3 whitespace-nowrap">فایل‌ها</th>
                <th className="py-3 px-3 whitespace-nowrap">وضعیت کش و خلاصه</th>
                <th className="py-3 px-3 text-left whitespace-nowrap">عملیات</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-sm">
              {loading && rows.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-12 text-center text-slate-400">
                    در حال بارگذاری آرشیو محلی...
                  </td>
                </tr>
              ) : rows.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-14 text-center">
                    <div className="text-slate-700 font-medium">هیچ اطلاعیه‌ای در آرشیو محلی یافت نشد</div>
                    <p className="text-xs text-slate-500 mt-1">
                      برای دریافت اطلاعیه‌های زنده از کدال، روی دکمه «آپدیت» یا «دریافت بازه انتخابی» در بالا کلیک کنید.
                    </p>
                  </td>
                </tr>
              ) : (
                rows.map((r) => {
                  const cs = contentStatusLabel(r.content_status);
                  const ss = summaryStatusLabel(r.summary_status);
                  return (
                    <tr
                      key={r.id}
                      className={`hover:bg-slate-50/80 transition-colors ${
                        r.is_core ? 'bg-sky-50/30' : ''
                      }`}
                    >
                      <td className="py-3 px-3">
                        <input
                          type="checkbox"
                          checked={checkedIds.includes(r.id)}
                          onChange={(e) => {
                            if (e.target.checked) {
                              setCheckedIds((prev) => [...prev, r.id].slice(0, 15));
                            } else {
                              setCheckedIds((prev) => prev.filter((x) => x !== r.id));
                            }
                          }}
                        />
                      </td>
                      <td className="py-3 px-3 align-top">
                        <div className="font-bold text-slate-900">
                          {r.symbol || 'بدون نماد'}
                          {r.is_core && (
                            <span className="mr-1.5 text-[11px] font-semibold text-sky-800">
                              · شرکت اصلی
                            </span>
                          )}
                        </div>
                        <div className="text-xs text-slate-500 mt-0.5 max-w-[180px] truncate">
                          {r.company_name_fa}
                        </div>
                      </td>
                      <td className="py-3 px-3 align-top max-w-md">
                        <div className="font-medium text-slate-900 leading-snug">{r.title}</div>
                        <div className="text-xs text-slate-500 mt-1 flex flex-wrap items-center gap-1.5">
                          {r.letter_code && <span>کد {r.letter_code}</span>}
                          {r.letter_code && <span>·</span>}
                          <span className="font-mono-num">پیگیری {r.tracing_no}</span>
                          {r.announcement_type_fa && (
                            <>
                              <span>·</span>
                              <span className="text-slate-700 font-medium">{r.announcement_type_fa}</span>
                            </>
                          )}
                        </div>
                      </td>
                      <td className="py-3 px-3 align-top whitespace-nowrap font-mono-num text-xs text-slate-700">
                        {r.publish_date_jalali}
                      </td>
                      <td className="py-3 px-3 align-top whitespace-nowrap text-xs">
                        <div className="flex items-center gap-2 text-slate-600">
                          {r.has_html && isSafeExternalHref(r.codal_url) && (
                            <a
                              href={r.codal_url}
                              target="_blank"
                              rel="noreferrer"
                              className="hover:text-[#0F2942] underline"
                            >
                              HTML
                            </a>
                          )}
                          {r.has_pdf && isSafeExternalHref(r.pdf_url) && (
                            <a
                              href={r.pdf_url!}
                              target="_blank"
                              rel="noreferrer"
                              className="hover:text-[#0F2942] underline"
                            >
                              PDF
                            </a>
                          )}
                          {r.has_excel && isSafeExternalHref(r.excel_url) && (
                            <a
                              href={r.excel_url!}
                              target="_blank"
                              rel="noreferrer"
                              className="hover:text-[#0F2942] underline"
                            >
                              Excel
                            </a>
                          )}
                        </div>
                      </td>
                      <td className="py-3 px-3 align-top whitespace-nowrap text-xs">
                        <div className={`font-medium ${ss.cls}`}>{ss.text}</div>
                        <div className={`mt-0.5 ${cs.cls}`}>متن کامل: {cs.text}</div>
                      </td>
                      <td className="py-3 px-3 align-top text-left whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => openDetailDrawer(r.id, r.has_summary ? 'facts' : 'raw')}
                            className="px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded hover:bg-slate-50 cursor-pointer"
                          >
                            مشاهده
                          </button>
                          <button
                            type="button"
                            disabled={summarizingRowId === r.id}
                            onClick={() => handleSummarizeSingle(r.id, false)}
                            className="px-2.5 py-1.5 text-xs font-medium text-[#0F2942] bg-slate-100 hover:bg-slate-200 disabled:opacity-50 rounded cursor-pointer inline-flex items-center gap-1"
                          >
                            <Sparkles className="w-3 h-3" />
                            {summarizingRowId === r.id ? 'در حال پردازش...' : 'خلاصه هوشمند'}
                          </button>
                          <button
                            type="button"
                            onClick={() => onOpenWorkbench('codal', r.id)}
                            className="px-2.5 py-1.5 text-xs font-medium text-white bg-[#0F2942] hover:bg-[#163a5c] rounded cursor-pointer inline-flex items-center gap-1"
                          >
                            <ClipboardCheck className="w-3 h-3" />
                            میز کار تأیید
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination */}
        {totalPages > 1 && (
          <div className="px-4 py-3 border-t border-slate-200 flex items-center justify-between text-xs text-slate-600">
            <span className="tabular-nums">
              صفحه {page.toLocaleString('fa-IR')} از {totalPages.toLocaleString('fa-IR')}
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="px-3 py-1 border border-slate-300 rounded disabled:opacity-40 cursor-pointer"
              >
                قبلی
              </button>
              <button
                type="button"
                disabled={page >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                className="px-3 py-1 border border-slate-300 rounded disabled:opacity-40 cursor-pointer"
              >
                بعدی
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Sync History Modal */}
      {historyOpen && (
        <div className="fixed inset-0 bg-slate-900/40 z-50 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-xl w-full max-w-3xl max-h-[82vh] flex flex-col">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-900">تاریخچه همگام‌سازی‌های کدال</h3>
              <button type="button" onClick={() => setHistoryOpen(false)} className="text-slate-500">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="overflow-y-auto p-5">
              {syncHistory.length === 0 ? (
                <p className="text-sm text-slate-500 text-center py-8">هنوز همگام‌سازی ثبت نشده است.</p>
              ) : (
                <div className="divide-y divide-slate-100 text-xs">
                  {syncHistory.map((run) => (
                    <div key={run.id} className="py-3 space-y-1">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-semibold text-slate-900">
                          {run.mode === 'manual_update' ? 'آپدیت سریع' : 'دریافت بازه انتخابی'} ({run.from_date_jalali} تا {run.to_date_jalali})
                        </span>
                        <span className="font-mono-num text-slate-500">{run.started_at_jalali}</span>
                      </div>
                      <div className="text-slate-600 tabular-nums">
                        وضعیت: {run.status} · نمادها: {run.processed_symbols}/{run.total_symbols} · جدید: {run.new_items_count} · تکراری: {run.duplicate_items_count} · خطادار: {run.failed_symbols_count}
                      </div>
                      {run.error_log.length > 0 && (
                        <div className="text-red-600 pt-1">
                          {run.error_log.map((e, idx) => (
                            <div key={idx}>
                              {e.symbol}: {e.error}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Detail & 4-Tab AI Summary Drawer */}
      {(detail || detailLoading) && (
        <div className="fixed inset-0 bg-slate-900/40 z-50 flex justify-end">
          <div className="bg-white w-full max-w-3xl h-full flex flex-col border-r border-slate-200 shadow-xl">
            <div className="px-6 py-4 border-b border-slate-200 flex items-start justify-between gap-4">
              <div>
                <div className="text-xs text-slate-500">
                  {detail?.symbol || ''} · {detail?.company_name_fa || ''} · {detail?.publish_date_jalali || ''}
                </div>
                <h3 className="text-base font-bold text-slate-900 mt-1">
                  {detail?.title || 'در حال بارگذاری...'}
                </h3>
              </div>
              <button type="button" onClick={() => setDetail(null)} className="text-slate-400 hover:text-slate-700 p-1">
                <X className="w-5 h-5" />
              </button>
            </div>

            {detail && (
              <>
                <div className="px-6 py-2.5 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1">
                    {[
                      { id: 'facts', label: 'خلاصه ساختاریافته' },
                      { id: 'sms', label: 'پیش‌نمایش پیامک (گوشی دکمه‌ای)' },
                      { id: 'bale', label: 'پیش‌نمایش کانال بله' },
                      { id: 'raw', label: 'متن کامل کش‌شده کدال' },
                    ].map((t) => (
                      <button
                        key={t.id}
                        type="button"
                        onClick={() => setDetailTab(t.id as typeof detailTab)}
                        className={`px-3 py-1.5 text-xs font-medium rounded-md cursor-pointer whitespace-nowrap ${
                          detailTab === t.id
                            ? 'bg-white text-slate-900 border border-slate-200'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        {t.label}
                      </button>
                    ))}
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      const id = detail.id;
                      setDetail(null);
                      onOpenWorkbench('codal', id);
                    }}
                    className="px-3 py-1.5 text-xs font-semibold text-white bg-[#0F2942] rounded-md hover:bg-[#163a5c] cursor-pointer whitespace-nowrap"
                  >
                    ارسال به میز کار تأیید
                  </button>
                </div>

                <div className="flex-1 overflow-y-auto p-6 space-y-5">
                  {detailTab === 'facts' && (
                    <>
                      {!detail.latest_summary || detail.latest_summary.status === 'failed' ? (
                        <div className="p-6 border border-slate-200 rounded-lg text-center space-y-3">
                          <p className="text-sm text-slate-700">
                            {detail.latest_summary?.error_message ||
                              'هنوز خلاصه ساختاریافته برای این اطلاعیه تولید نشده است.'}
                          </p>
                          <button
                            type="button"
                            disabled={summarizingRowId === detail.id}
                            onClick={() => handleSummarizeSingle(detail.id, true)}
                            className="px-4 py-2 bg-[#0F2942] text-white text-xs font-semibold rounded-md cursor-pointer"
                          >
                            {summarizingRowId === detail.id
                              ? 'در حال استخراج حقایق با هوش مصنوعی...'
                              : 'تولید خلاصه ساختاریافته (بدون تحلیل)'}
                          </button>
                        </div>
                      ) : (
                        <div className="space-y-4">
                          <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-100">
                            <div>
                              <div className="text-xs text-slate-500">
                                دسته‌بندی: {detail.latest_summary.announcement_type_fa} · نسخه{' '}
                                {detail.latest_summary.version} · مدل {detail.latest_summary.model_name}
                              </div>
                              <h4 className="text-base font-bold text-slate-900 mt-1">
                                {detail.latest_summary.headline_fa}
                              </h4>
                            </div>
                            <button
                              type="button"
                              disabled={summarizingRowId === detail.id}
                              onClick={() => handleSummarizeSingle(detail.id, true)}
                              className="px-3 py-1.5 text-xs font-medium border border-slate-300 rounded-md hover:bg-slate-50 cursor-pointer"
                            >
                              {summarizingRowId === detail.id ? 'در حال تولید مجدد...' : 'تولید مجدد خلاصه'}
                            </button>
                          </div>

                          {detail.latest_summary.warnings.length > 0 && (
                            <div className="p-3.5 bg-amber-50 border border-amber-200 rounded-lg text-xs text-amber-900 space-y-1">
                              <div className="font-bold">هشدارهای منبع اصلی:</div>
                              {detail.latest_summary.warnings.map((w, i) => (
                                <div key={i}>• {w}</div>
                              ))}
                            </div>
                          )}

                          <table className="w-full text-sm border border-slate-200 rounded-lg overflow-hidden">
                            <tbody className="divide-y divide-slate-200">
                              {detail.latest_summary.key_facts.map((kf, i) => (
                                <tr key={i} className="bg-white">
                                  <td className="py-2.5 px-4 bg-slate-50 font-medium text-slate-700 w-1/3">
                                    {kf.label}
                                  </td>
                                  <td className="py-2.5 px-4 text-slate-900 tabular-nums">{kf.value}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </>
                  )}

                  {detailTab === 'sms' && (
                    <div className="space-y-3">
                      <div className="flex items-center justify-between text-xs text-slate-600">
                        <span className="tabular-nums">
                          تعداد کاراکتر: {(detail.latest_summary?.sms_text_fa || '').length} | حدود{' '}
                          {Math.max(
                            1,
                            Math.ceil((detail.latest_summary?.sms_text_fa || '').length / 67)
                          )}{' '}
                          بخش پیامکی (صرفاً جهت اطلاع، بدون حذف داده)
                        </span>
                        {detail.latest_summary?.sms_text_fa && (
                          <button
                            type="button"
                            onClick={() => copyText('sms', detail.latest_summary!.sms_text_fa)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 border border-slate-300 rounded text-slate-700 hover:bg-slate-50 cursor-pointer"
                          >
                            {copiedKey === 'sms' ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                            کپی متن پیامک
                          </button>
                        )}
                      </div>
                      <pre className="p-4 bg-slate-50 border border-slate-200 rounded-lg text-sm text-slate-900 whitespace-pre-wrap font-sans leading-7">
                        {detail.latest_summary?.sms_text_fa || 'خلاصه پیامکی هنوز تولید نشده است.'}
                      </pre>
                    </div>
                  )}

                  {detailTab === 'bale' && (
                    <div className="space-y-3">
                      <div className="flex items-center justify-end">
                        {detail.latest_summary?.bale_text_fa && (
                          <button
                            type="button"
                            onClick={() => copyText('bale', detail.latest_summary!.bale_text_fa)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 text-xs border border-slate-300 rounded text-slate-700 hover:bg-slate-50 cursor-pointer"
                          >
                            {copiedKey === 'bale' ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                            کپی متن کانال بله
                          </button>
                        )}
                      </div>
                      <div className="p-4 bg-emerald-50/40 border border-emerald-200 rounded-lg text-sm text-slate-900 whitespace-pre-wrap leading-7">
                        {detail.latest_summary?.bale_text_fa || 'متن کانال بله هنوز تولید نشده است.'}
                      </div>
                    </div>
                  )}

                  {detailTab === 'raw' && (
                    <div className="space-y-4">
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div className="flex items-center gap-3 text-xs">
                          {isSafeExternalHref(detail.codal_url) && (
                            <a
                              href={detail.codal_url}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-1 text-[#0F2942] font-medium hover:underline"
                            >
                              <ExternalLink className="w-3.5 h-3.5" />
                              مشاهده در کدال
                            </a>
                          )}
                          {isSafeExternalHref(detail.pdf_url) && (
                            <a
                              href={detail.pdf_url!}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-1 text-[#0F2942] font-medium hover:underline"
                            >
                              <FileText className="w-3.5 h-3.5" />
                              فایل PDF
                            </a>
                          )}
                        </div>
                        <button
                          type="button"
                          disabled={fetchingContent}
                          onClick={() => handleFetchContent(detail.id)}
                          className="px-3 py-1.5 text-xs font-medium bg-white border border-slate-300 rounded-md hover:bg-slate-50 cursor-pointer"
                        >
                          {fetchingContent
                            ? 'در حال دریافت از کدال...'
                            : detail.content_status === 'fetched'
                            ? 'بروزرسانی متن محلی'
                            : 'دریافت و کش متن کامل'}
                        </button>
                      </div>

                      {detail.content_error && (
                        <div className="p-3 bg-amber-50 border border-amber-200 rounded-md text-xs text-amber-800">
                          {detail.content_error}
                        </div>
                      )}

                      <pre className="p-4 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-800 whitespace-pre-wrap font-sans leading-6 max-h-[55vh] overflow-y-auto">
                        {detail.extracted_text ||
                          'متن کامل هنوز کش نشده است. روی «دریافت و کش متن کامل» کلیک کنید.'}
                      </pre>
                    </div>
                  )}
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
