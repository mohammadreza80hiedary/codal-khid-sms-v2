import { useEffect, useState } from 'react';
import { Download, Search, X, RefreshCw, AlertCircle } from 'lucide-react';
import { apiRequest, downloadAuthenticatedFile } from '../lib/api';

interface DeliveryRow {
  id: number;
  outbox_id: number;
  channel: 'bale' | 'sms';
  provider_name: string;
  status: string;
  outbox_status: string;
  audience_summary_fa: string;
  recipient_count: number;
  succeeded_count: number;
  failed_count: number;
  attempt_number: number;
  error_message_fa: string | null;
  title_fa: string;
  symbol: string | null;
  company_name_fa: string | null;
  started_at_jalali: string;
  finished_at_jalali: string | null;
}

interface DeliveryDetail extends DeliveryRow {
  provider_message_ids: string[];
  raw_response_json: string | null;
  sent_text_fa: string;
  sms_items: Array<{
    id: number;
    recipient_name: string | null;
    phone: string;
    status: string;
    provider_message_id: string | null;
    error_message_fa: string | null;
    sent_at_jalali: string;
  }>;
}

export default function DeliveriesPage() {
  const [channel, setChannel] = useState('all');
  const [status, setStatus] = useState('all');
  const [search, setSearch] = useState('');
  const [items, setItems] = useState<DeliveryRow[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);

  const [detail, setDetail] = useState<DeliveryDetail | null>(null);
  const [smsSearch, setSmsSearch] = useState('');
  const [retrying, setRetrying] = useState(false);

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      const q = new URLSearchParams({ channel, status });
      if (search.trim()) q.set('search', search.trim());
      const res = await apiRequest<{ total: number; items: DeliveryRow[] }>(
        `/deliveries?${q.toString()}`
      );
      setItems(res.items);
      setTotal(res.total);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در دریافت گزارش ارسال‌ها');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, [channel, status]);

  const openDetail = async (id: number) => {
    setSmsSearch('');
    try {
      const data = await apiRequest<DeliveryDetail>(`/deliveries/${id}`);
      setDetail(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در دریافت جزئیات ارسال');
    }
  };

  const handleExportExcel = async () => {
    setExporting(true);
    try {
      const q = new URLSearchParams({ channel, status });
      if (search.trim()) q.set('search', search.trim());
      await downloadAuthenticatedFile(
        `/deliveries/export.xlsx?${q.toString()}`,
        'delivery_report.xlsx'
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در دانلود فایل اکسل');
    } finally {
      setExporting(false);
    }
  };

  const handleRetryFailed = async (outboxId: number) => {
    setRetrying(true);
    setError(null);
    try {
      await apiRequest(`/dispatch/outbox/${outboxId}/retry-failed`, { method: 'POST' });
      setDetail(null);
      setTimeout(() => void load(), 1200);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در تلاش مجدد ارسال');
    } finally {
      setRetrying(false);
    }
  };

  const statusLabel = (st: string) => {
    switch (st) {
      case 'sent':
        return { text: 'ارسال شده', cls: 'text-emerald-700' };
      case 'partially_sent':
        return { text: 'ارسال ناقص', cls: 'text-amber-700' };
      case 'failed':
        return { text: 'ناموفق', cls: 'text-red-700' };
      case 'sending':
        return { text: 'در حال ارسال', cls: 'text-sky-700' };
      default:
        return { text: st, cls: 'text-slate-600' };
    }
  };

  const filteredSmsItems = detail
    ? detail.sms_items.filter((s) => {
        if (!smsSearch.trim()) return true;
        const q = smsSearch.trim().toLowerCase();
        return (
          (s.recipient_name || '').toLowerCase().includes(q) ||
          s.phone.toLowerCase().includes(q)
        );
      })
    : [];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-slate-900">گزارش و لاگ ارسال‌ها</h1>
          <p className="text-sm text-slate-500 mt-1">
            ثبت دقیق تمام ارسال‌های زنده به کانال بله و پنل پیامکی به تفکیک هر گیرنده همراه با خروجی اکسل
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={load}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            بروزرسانی
          </button>
          <button
            type="button"
            disabled={exporting}
            onClick={handleExportExcel}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-[#0F2942] hover:bg-[#163a5c] disabled:opacity-60 rounded-md cursor-pointer whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" />
            {exporting ? 'در حال تولید اکسل...' : 'دانلود گزارش اکسل (.xlsx)'}
          </button>
        </div>
      </div>

      {error && (
        <div className="p-3.5 bg-red-50 border border-red-200 rounded-lg text-sm text-red-700 flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      <div className="bg-white border border-slate-200 rounded-lg">
        <div className="p-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="relative">
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && void load()}
                placeholder="جستجوی عنوان، نماد یا مخاطب..."
                className="w-60 pr-9 pl-3 py-1.5 text-sm border border-slate-300 rounded-md"
              />
              <Search className="w-4 h-4 text-slate-400 absolute right-3 top-2" />
            </div>

            <select
              value={channel}
              onChange={(e) => setChannel(e.target.value)}
              className="px-3 py-1.5 text-xs border border-slate-300 rounded-md bg-white"
            >
              <option value="all">همه کانال‌ها</option>
              <option value="bale">کانال بله</option>
              <option value="sms">پیامک</option>
            </select>

            <select
              value={status}
              onChange={(e) => setStatus(e.target.value)}
              className="px-3 py-1.5 text-xs border border-slate-300 rounded-md bg-white"
            >
              <option value="all">همه وضعیت‌ها</option>
              <option value="sent">ارسال شده</option>
              <option value="partially_sent">ارسال ناقص</option>
              <option value="failed">ناموفق</option>
            </select>
          </div>

          <span className="text-xs text-slate-500 tabular-nums">
            مجموع: {total.toLocaleString('fa-IR')} رکورد
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-right border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                <th className="py-3 px-4 whitespace-nowrap">تاریخ و ساعت (شمسی)</th>
                <th className="py-3 px-4">عنوان و نماد</th>
                <th className="py-3 px-4 whitespace-nowrap">کانال</th>
                <th className="py-3 px-4">مخاطب</th>
                <th className="py-3 px-4 whitespace-nowrap">نتیجه (موفق / ناموفق)</th>
                <th className="py-3 px-4 whitespace-nowrap">وضعیت</th>
                <th className="py-3 px-4 text-left">عملیات</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-sm">
              {loading && items.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-12 text-center text-slate-400">
                    در حال بارگذاری گزارش‌ها...
                  </td>
                </tr>
              ) : items.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-14 text-center text-slate-500">
                    هنوز هیچ ارسال واقعی ثبت نشده است.
                  </td>
                </tr>
              ) : (
                items.map((row) => {
                  const st = statusLabel(row.status);
                  return (
                    <tr key={row.id} className="hover:bg-slate-50">
                      <td className="py-3 px-4 font-mono-num text-xs text-slate-600 whitespace-nowrap">
                        {row.started_at_jalali}
                      </td>
                      <td className="py-3 px-4">
                        <div className="font-medium text-slate-900">{row.title_fa}</div>
                        <div className="text-xs text-slate-500 mt-0.5">
                          {row.symbol || 'توسعه خوزستان'} · تلاش شماره {row.attempt_number}
                        </div>
                      </td>
                      <td className="py-3 px-4 text-xs whitespace-nowrap">
                        <div className="font-semibold text-slate-800">
                          {row.channel === 'bale' ? 'کانال بله' : 'پیامک'}
                        </div>
                        <div className="text-slate-500">{row.provider_name}</div>
                      </td>
                      <td className="py-3 px-4 text-xs text-slate-700">{row.audience_summary_fa}</td>
                      <td className="py-3 px-4 text-xs tabular-nums whitespace-nowrap">
                        <span className="text-emerald-700 font-semibold">{row.succeeded_count}</span>
                        <span className="text-slate-400 mx-1">/</span>
                        <span className={row.failed_count > 0 ? 'text-red-600 font-semibold' : 'text-slate-500'}>
                          {row.failed_count}
                        </span>
                      </td>
                      <td className={`py-3 px-4 text-xs font-semibold whitespace-nowrap ${st.cls}`}>
                        {st.text}
                      </td>
                      <td className="py-3 px-4 text-left whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => openDetail(row.id)}
                          className="px-3 py-1.5 text-xs font-medium text-slate-700 border border-slate-300 rounded hover:bg-slate-50 cursor-pointer"
                        >
                          جزئیات
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Delivery Detail Modal */}
      {detail && (
        <div className="fixed inset-0 bg-slate-900/50 z-50 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-xl w-full max-w-3xl max-h-[88vh] flex flex-col">
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold text-slate-900">
                  جزئیات ارسال #{detail.id} ({detail.channel === 'bale' ? 'کانال بله' : 'پیامک'})
                </h3>
                <div className="text-xs text-slate-500 mt-0.5">
                  {detail.title_fa} · {detail.started_at_jalali}
                </div>
              </div>
              <button type="button" onClick={() => setDetail(null)}>
                <X className="w-5 h-5 text-slate-400 hover:text-slate-700" />
              </button>
            </div>

            <div className="overflow-y-auto p-6 space-y-5 text-xs">
              {detail.error_message_fa && (
                <div className="p-3.5 bg-red-50 border border-red-200 rounded-lg text-red-700">
                  <div className="font-bold mb-1">پیام خطای سرویس‌دهنده:</div>
                  <div>{detail.error_message_fa}</div>
                </div>
              )}

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 bg-slate-50 border border-slate-200 rounded-lg p-3.5">
                <div>
                  <div className="text-slate-500">سرویس‌دهنده</div>
                  <div className="font-semibold text-slate-900 mt-0.5">{detail.provider_name}</div>
                </div>
                <div>
                  <div className="text-slate-500">تعداد کل</div>
                  <div className="font-semibold text-slate-900 mt-0.5 tabular-nums">{detail.recipient_count}</div>
                </div>
                <div>
                  <div className="text-slate-500">موفق</div>
                  <div className="font-semibold text-emerald-700 mt-0.5 tabular-nums">{detail.succeeded_count}</div>
                </div>
                <div>
                  <div className="text-slate-500">ناموفق</div>
                  <div className="font-semibold text-red-700 mt-0.5 tabular-nums">{detail.failed_count}</div>
                </div>
              </div>

              {detail.provider_message_ids.length > 0 && (
                <div>
                  <div className="font-bold text-slate-800 mb-1">شناسه‌های پیام ثبت‌شده در سرویس‌دهنده:</div>
                  <div className="font-mono-num text-slate-600 bg-slate-50 border border-slate-200 rounded p-2 break-all">
                    {detail.provider_message_ids.join(', ')}
                  </div>
                </div>
              )}

              <div>
                <div className="font-bold text-slate-800 mb-1.5">متن دقیق ارسال‌شده (Snapshot):</div>
                <pre className="p-3.5 bg-slate-50 border border-slate-200 rounded-lg whitespace-pre-wrap font-sans text-slate-800 leading-6 max-h-48 overflow-y-auto">
                  {detail.sent_text_fa}
                </pre>
              </div>

              {detail.sms_items.length > 0 && (
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="font-bold text-slate-800">وضعیت به تفکیک هر شماره موبایل</span>
                    <input
                      type="text"
                      value={smsSearch}
                      onChange={(e) => setSmsSearch(e.target.value)}
                      placeholder="جستجوی نام یا شماره..."
                      className="px-2.5 py-1 border border-slate-300 rounded text-xs"
                    />
                  </div>
                  <div className="border border-slate-200 rounded-lg overflow-hidden max-h-60 overflow-y-auto">
                    <table className="w-full text-right border-collapse text-xs">
                      <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                        <tr>
                          <th className="py-2 px-3">نام گیرنده</th>
                          <th className="py-2 px-3">شماره موبایل</th>
                          <th className="py-2 px-3">وضعیت</th>
                          <th className="py-2 px-3">شناسه / علت خطا</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {filteredSmsItems.map((s) => (
                          <tr key={s.id}>
                            <td className="py-2 px-3 text-slate-800">{s.recipient_name || '—'}</td>
                            <td className="py-2 px-3 font-mono-num text-slate-700">{s.phone}</td>
                            <td
                              className={`py-2 px-3 font-semibold ${
                                s.status === 'sent' ? 'text-emerald-700' : 'text-red-700'
                              }`}
                            >
                              {s.status === 'sent' ? 'ارسال شده' : 'ناموفق'}
                            </td>
                            <td className="py-2 px-3 text-slate-600">
                              {s.status === 'sent'
                                ? s.provider_message_id || '—'
                                : s.error_message_fa || 'خطا'}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>

            <div className="px-6 py-3.5 border-t border-slate-200 flex items-center justify-between">
              <div>
                {(detail.outbox_status === 'failed' || detail.outbox_status === 'partially_sent') && (
                  <button
                    type="button"
                    disabled={retrying}
                    onClick={() => handleRetryFailed(detail.outbox_id)}
                    className="px-4 py-2 text-xs font-semibold text-white bg-amber-600 hover:bg-amber-700 disabled:opacity-60 rounded-md cursor-pointer"
                  >
                    {retrying ? 'در حال ارسال مجدد...' : 'تلاش مجدد فقط برای موارد ناموفق'}
                  </button>
                )}
              </div>
              <button
                type="button"
                onClick={() => setDetail(null)}
                className="px-4 py-2 text-xs font-medium text-slate-700 border border-slate-300 rounded-md cursor-pointer"
              >
                بستن
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
