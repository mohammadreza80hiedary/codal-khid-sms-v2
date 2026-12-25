import { useEffect, useState, type FormEvent } from 'react';
import { Plus, Upload, Search, Trash2, Edit2, X, Check } from 'lucide-react';
import { apiRequest } from '../lib/api';

interface RecipientRow {
  id: number;
  full_name: string;
  phone: string;
  group_tag: 'shareholders' | 'management';
  shareholder_code: string | null;
  is_active: boolean;
}

interface ImportReport {
  total_rows: number;
  imported_count: number;
  skipped_duplicates_count: number;
  invalid_count: number;
  invalid_rows: Array<{ row_number: number; reason: string; raw_phone: string }>;
}

export default function RecipientsPage() {
  const [rows, setRows] = useState<RecipientRow[]>([]);
  const [groupFilter, setGroupFilter] = useState('all');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Add/Edit Modal
  const [modalOpen, setModalOpen] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [fullName, setFullName] = useState('');
  const [phone, setPhone] = useState('');
  const [groupTag, setGroupTag] = useState<'shareholders' | 'management'>('shareholders');
  const [shareholderCode, setShareholderCode] = useState('');

  // Excel / CSV Import
  const [importing, setImporting] = useState(false);
  const [importReport, setImportReport] = useState<ImportReport | null>(null);

  const load = async () => {
    setLoading(true);
    try {
      const q = new URLSearchParams({ group_tag: groupFilter });
      if (search.trim()) q.set('search', search.trim());
      const data = await apiRequest<RecipientRow[]>(`/recipients?${q.toString()}`);
      setRows(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در دریافت لیست مخاطبین');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, [groupFilter]);

  const openAdd = () => {
    setEditingId(null);
    setFullName('');
    setPhone('');
    setGroupTag('shareholders');
    setShareholderCode('');
    setModalOpen(true);
  };

  const openEdit = (r: RecipientRow) => {
    setEditingId(r.id);
    setFullName(r.full_name);
    setPhone(r.phone);
    setGroupTag(r.group_tag);
    setShareholderCode(r.shareholder_code || '');
    setModalOpen(true);
  };

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      const payload = {
        full_name: fullName,
        phone,
        group_tag: groupTag,
        shareholder_code: shareholderCode || null,
      };
      if (editingId) {
        await apiRequest(`/recipients/${editingId}`, { method: 'PUT', body: payload });
      } else {
        await apiRequest('/recipients', { method: 'POST', body: payload });
      }
      setModalOpen(false);
      void load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در ذخیره مخاطب');
    }
  };

  const toggleActive = async (r: RecipientRow) => {
    try {
      await apiRequest(`/recipients/${r.id}`, {
        method: 'PUT',
        body: { is_active: !r.is_active },
      });
      void load();
    } catch {
      // ignore
    }
  };

  const handleDelete = async (id: number) => {
    try {
      await apiRequest(`/recipients/${id}`, { method: 'DELETE' });
      void load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در حذف مخاطب');
    }
  };

  const handleFileImport = async (file: File | null) => {
    if (!file) return;
    setImporting(true);
    setError(null);
    setImportReport(null);
    try {
      const fd = new FormData();
      fd.append('file', file);
      const report = await apiRequest<ImportReport>('/recipients/import', {
        method: 'POST',
        formData: fd,
      });
      setImportReport(report);
      void load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در ورود فایل اکسل/CSV');
    } finally {
      setImporting(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-slate-900">مخاطبین و سهامداران</h1>
          <p className="text-sm text-slate-500 mt-1">
            مدیریت فهرست سهامداران و مدیران با نرمال‌سازی خودکار شماره‌های موبایل ایران و ورود گروهی از Excel / CSV
          </p>
        </div>
        <div className="flex items-center gap-2">
          <label className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 cursor-pointer whitespace-nowrap">
            <Upload className="w-3.5 h-3.5" />
            {importing ? 'در حال پردازش فایل...' : 'ورود گروهی Excel / CSV'}
            <input
              type="file"
              accept=".xlsx,.xls,.csv"
              className="hidden"
              onChange={(e) => {
                void handleFileImport(e.target.files?.[0] || null);
                e.target.value = '';
              }}
            />
          </label>
          <button
            type="button"
            onClick={openAdd}
            className="inline-flex items-center gap-1.5 px-4 py-2 bg-[#0F2942] hover:bg-[#163a5c] text-white text-xs font-semibold rounded-md cursor-pointer whitespace-nowrap"
          >
            <Plus className="w-4 h-4" />
            افزودن مخاطب
          </button>
        </div>
      </div>

      {error && (
        <div className="p-3.5 bg-red-50 border border-red-200 rounded-lg text-sm text-red-700 flex items-center justify-between">
          <span>{error}</span>
          <button type="button" onClick={() => setError(null)}>
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Excel/CSV Column Format Hint & Import Summary */}
      <div className="bg-white border border-slate-200 rounded-lg p-4 text-xs text-slate-600 flex flex-wrap items-center justify-between gap-2">
        <span>
          ستون‌های قابل تشخیص در فایل اکسل / CSV: <strong className="text-slate-900">نام</strong>،{' '}
          <strong className="text-slate-900">شماره موبایل</strong>،{' '}
          <strong className="text-slate-900">گروه</strong> (سهامداران یا مدیریتی) و{' '}
          <strong className="text-slate-900">کد سهامداری</strong> (اختیاری).
        </span>
      </div>

      {importReport && (
        <div className="bg-emerald-50 border border-emerald-200 rounded-lg p-4 space-y-2 text-xs">
          <div className="flex items-center justify-between font-bold text-emerald-900">
            <span className="inline-flex items-center gap-1.5">
              <Check className="w-4 h-4" />
              گزارش ورود گروهی فایل
            </span>
            <button type="button" onClick={() => setImportReport(null)}>
              <X className="w-4 h-4" />
            </button>
          </div>
          <div className="text-emerald-800 tabular-nums">
            کل ردیف‌ها: {importReport.total_rows} · ثبت موفق: {importReport.imported_count} · تکراری (رد شده):{' '}
            {importReport.skipped_duplicates_count} · نامعتبر: {importReport.invalid_count}
          </div>
          {importReport.invalid_rows.length > 0 && (
            <div className="mt-2 bg-white border border-amber-200 rounded p-2.5 text-amber-900 max-h-36 overflow-y-auto space-y-1">
              {importReport.invalid_rows.map((r, i) => (
                <div key={i}>
                  ردیف {r.row_number} ({r.raw_phone || 'خالی'}): {r.reason}
                </div>
              ))}
            </div>
          )}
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
                placeholder="جستجوی نام، موبایل یا کد سهامداری..."
                className="w-64 pr-9 pl-3 py-1.5 text-sm border border-slate-300 rounded-md"
              />
              <Search className="w-4 h-4 text-slate-400 absolute right-3 top-2" />
            </div>

            <div className="flex items-center gap-1 bg-slate-100 p-1 rounded-md">
              {[
                { id: 'all', label: 'همه' },
                { id: 'shareholders', label: 'سهامداران' },
                { id: 'management', label: 'مدیریتی' },
              ].map((g) => (
                <button
                  key={g.id}
                  type="button"
                  onClick={() => setGroupFilter(g.id)}
                  className={`px-3 py-1 text-xs font-medium rounded cursor-pointer ${
                    groupFilter === g.id ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                  }`}
                >
                  {g.label}
                </button>
              ))}
            </div>
          </div>

          <span className="text-xs text-slate-500 tabular-nums">
            تعداد: {rows.length.toLocaleString('fa-IR')} مخاطب
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-right border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                <th className="py-3 px-4">نام و نام خانوادگی</th>
                <th className="py-3 px-4">شماره موبایل</th>
                <th className="py-3 px-4">گروه</th>
                <th className="py-3 px-4">کد سهامداری</th>
                <th className="py-3 px-4">وضعیت</th>
                <th className="py-3 px-4 text-left">عملیات</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-sm">
              {loading && rows.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-10 text-center text-slate-400">
                    در حال بارگذاری...
                  </td>
                </tr>
              ) : rows.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-12 text-center text-slate-500">
                    هیچ مخاطبی ثبت نشده است. می‌توانید به‌صورت دستی یا با فایل اکسل مخاطبین را اضافه کنید.
                  </td>
                </tr>
              ) : (
                rows.map((r) => (
                  <tr key={r.id} className="hover:bg-slate-50">
                    <td className="py-3 px-4 font-medium text-slate-900">{r.full_name}</td>
                    <td className="py-3 px-4 font-mono-num text-xs text-slate-700">{r.phone}</td>
                    <td className="py-3 px-4 text-xs text-slate-700">
                      {r.group_tag === 'management' ? 'مدیریتی' : 'سهامداران'}
                    </td>
                    <td className="py-3 px-4 font-mono-num text-xs text-slate-500">
                      {r.shareholder_code || '—'}
                    </td>
                    <td className="py-3 px-4 text-xs">
                      <button
                        type="button"
                        onClick={() => toggleActive(r)}
                        className={`font-semibold cursor-pointer ${
                          r.is_active ? 'text-emerald-700' : 'text-slate-400'
                        }`}
                      >
                        {r.is_active ? 'فعال' : 'غیرفعال'}
                      </button>
                    </td>
                    <td className="py-3 px-4 text-left whitespace-nowrap">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => openEdit(r)}
                          className="p-1.5 text-slate-600 hover:bg-slate-100 rounded cursor-pointer"
                        >
                          <Edit2 className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDelete(r.id)}
                          className="p-1.5 text-red-600 hover:bg-red-50 rounded cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Add / Edit Modal */}
      {modalOpen && (
        <div className="fixed inset-0 bg-slate-900/40 z-50 flex items-center justify-center p-4">
          <form
            onSubmit={handleSave}
            className="bg-white border border-slate-200 rounded-xl w-full max-w-md p-6 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900">
                {editingId ? 'ویرایش مخاطب' : 'افزودن مخاطب جدید'}
              </h3>
              <button type="button" onClick={() => setModalOpen(false)}>
                <X className="w-4 h-4 text-slate-500" />
              </button>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">نام و نام خانوادگی</label>
              <input
                type="text"
                required
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">شماره موبایل</label>
              <input
                type="text"
                required
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="09123456789"
                className="w-full px-3 py-2 text-sm font-mono-num border border-slate-300 rounded-md"
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">گروه مخاطب</label>
                <select
                  value={groupTag}
                  onChange={(e) => setGroupTag(e.target.value as 'shareholders' | 'management')}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
                >
                  <option value="shareholders">سهامداران</option>
                  <option value="management">مدیریتی</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">کد سهامداری (اختیاری)</label>
                <input
                  type="text"
                  value={shareholderCode}
                  onChange={(e) => setShareholderCode(e.target.value)}
                  className="w-full px-3 py-2 text-sm font-mono-num border border-slate-300 rounded-md"
                />
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="px-4 py-2 text-xs border border-slate-300 rounded-md cursor-pointer"
              >
                انصراف
              </button>
              <button
                type="submit"
                className="px-5 py-2 text-xs font-semibold text-white bg-[#0F2942] rounded-md cursor-pointer"
              >
                ذخیره
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
