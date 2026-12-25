import { useEffect, useState, type FormEvent } from 'react';
import { Plus, Search, Trash2, Check, X, Edit2 } from 'lucide-react';
import { apiRequest } from '../lib/api';

interface WatchlistItem {
  id: number;
  symbol: string;
  company_name_fa: string;
  is_core: boolean;
  is_active: boolean;
}

export default function WatchlistPage() {
  const [items, setItems] = useState<WatchlistItem[]>([]);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Add new symbol form
  const [newSymbol, setNewSymbol] = useState('');
  const [newCompany, setNewCompany] = useState('');
  const [adding, setAdding] = useState(false);

  // Inline edit state
  const [editId, setEditId] = useState<number | null>(null);
  const [editSymbol, setEditSymbol] = useState('');
  const [editCompany, setEditCompany] = useState('');

  const load = async () => {
    setLoading(true);
    try {
      const q = search.trim() ? `?search=${encodeURIComponent(search.trim())}` : '';
      const data = await apiRequest<WatchlistItem[]>(`/watchlist${q}`);
      setItems(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در دریافت واچ‌لیست');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const handleAdd = async (e: FormEvent) => {
    e.preventDefault();
    if (!newCompany.trim()) return;
    setAdding(true);
    setError(null);
    try {
      await apiRequest('/watchlist', {
        method: 'POST',
        body: { symbol: newSymbol.trim(), company_name_fa: newCompany.trim() },
      });
      setNewSymbol('');
      setNewCompany('');
      void load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در افزودن نماد');
    } finally {
      setAdding(false);
    }
  };

  const startInlineEdit = (item: WatchlistItem) => {
    setEditId(item.id);
    setEditSymbol(item.symbol);
    setEditCompany(item.company_name_fa);
  };

  const saveInlineEdit = async (id: number) => {
    try {
      await apiRequest(`/watchlist/${id}`, {
        method: 'PUT',
        body: { symbol: editSymbol.trim(), company_name_fa: editCompany.trim() },
      });
      setEditId(null);
      void load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در ذخیره ویرایش');
    }
  };

  const toggleActive = async (item: WatchlistItem) => {
    try {
      await apiRequest(`/watchlist/${item.id}`, {
        method: 'PUT',
        body: { is_active: !item.is_active },
      });
      void load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در تغییر وضعیت نماد');
    }
  };

  const handleDelete = async (id: number) => {
    try {
      await apiRequest(`/watchlist/${id}`, { method: 'DELETE' });
      void load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در حذف نماد');
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-bold text-slate-900">واچ‌لیست نمادهای تحت پایش کدال</h1>
        <p className="text-sm text-slate-500 mt-1">
          مدیریت نماد اصلی شرکت سرمایه‌گذاری توسعه خوزستان و ۲۰ نماد شاخص بازار سرمایه ایران
        </p>
      </div>

      {error && (
        <div className="p-3.5 bg-red-50 border border-red-200 rounded-lg text-sm text-red-700">
          {error}
        </div>
      )}

      {/* Add Symbol Form */}
      <form
        onSubmit={handleAdd}
        className="bg-white border border-slate-200 rounded-lg p-4 grid grid-cols-1 md:grid-cols-12 gap-3 items-end"
      >
        <div className="md:col-span-3">
          <label className="block text-xs font-medium text-slate-600 mb-1">نماد بورسی</label>
          <input
            type="text"
            value={newSymbol}
            onChange={(e) => setNewSymbol(e.target.value)}
            placeholder="مثلاً: خوزستان یا فولاد"
            className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
          />
        </div>
        <div className="md:col-span-6">
          <label className="block text-xs font-medium text-slate-600 mb-1">نام فارسی شرکت</label>
          <input
            type="text"
            required
            value={newCompany}
            onChange={(e) => setNewCompany(e.target.value)}
            placeholder="نام کامل فارسی شرکت..."
            className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
          />
        </div>
        <div className="md:col-span-3">
          <button
            type="submit"
            disabled={adding}
            className="w-full py-2 px-4 bg-[#0F2942] hover:bg-[#163a5c] text-white text-xs font-semibold rounded-md inline-flex items-center justify-center gap-1.5 cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            افزودن به واچ‌لیست
          </button>
        </div>
      </form>

      {/* Search & Table */}
      <div className="bg-white border border-slate-200 rounded-lg">
        <div className="p-4 border-b border-slate-200 flex items-center justify-between gap-3">
          <div className="relative">
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && void load()}
              placeholder="جستجوی نماد یا نام شرکت..."
              className="w-64 pr-9 pl-3 py-1.5 text-sm border border-slate-300 rounded-md"
            />
            <Search className="w-4 h-4 text-slate-400 absolute right-3 top-2" />
          </div>
          <span className="text-xs text-slate-500 tabular-nums">
            تعداد کل: {items.length.toLocaleString('fa-IR')} نماد
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-right border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                <th className="py-3 px-4">نماد</th>
                <th className="py-3 px-4">نام شرکت</th>
                <th className="py-3 px-4">نقش</th>
                <th className="py-3 px-4">وضعیت پایش</th>
                <th className="py-3 px-4 text-left">عملیات</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-sm">
              {loading && items.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-10 text-center text-slate-400">
                    در حال بارگذاری...
                  </td>
                </tr>
              ) : (
                items.map((item) => {
                  const isEditing = editId === item.id;
                  return (
                    <tr
                      key={item.id}
                      className={item.is_core ? 'bg-sky-50/50' : 'hover:bg-slate-50'}
                    >
                      <td className="py-3 px-4 font-bold text-slate-900">
                        {isEditing ? (
                          <input
                            type="text"
                            value={editSymbol}
                            onChange={(e) => setEditSymbol(e.target.value)}
                            placeholder="نماد کدال"
                            className="w-32 px-2 py-1 text-xs border border-slate-300 rounded"
                          />
                        ) : item.symbol ? (
                          item.symbol
                        ) : (
                          <span className="text-xs font-medium text-amber-700">
                            نماد ثبت نشده (ویرایش کنید)
                          </span>
                        )}
                      </td>
                      <td className="py-3 px-4 text-slate-800">
                        {isEditing ? (
                          <input
                            type="text"
                            value={editCompany}
                            onChange={(e) => setEditCompany(e.target.value)}
                            className="w-full max-w-sm px-2 py-1 text-xs border border-slate-300 rounded"
                          />
                        ) : (
                          item.company_name_fa
                        )}
                      </td>
                      <td className="py-3 px-4 text-xs">
                        {item.is_core ? (
                          <span className="font-bold text-sky-800">شرکت اصلی</span>
                        ) : (
                          <span className="text-slate-500">واچ‌لیست بازار</span>
                        )}
                      </td>
                      <td className="py-3 px-4 text-xs">
                        <button
                          type="button"
                          onClick={() => toggleActive(item)}
                          className={`font-semibold cursor-pointer ${
                            item.is_active ? 'text-emerald-700' : 'text-slate-400'
                          }`}
                        >
                          {item.is_active ? 'فعال' : 'غیرفعال'}
                        </button>
                      </td>
                      <td className="py-3 px-4 text-left whitespace-nowrap">
                        {isEditing ? (
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => saveInlineEdit(item.id)}
                              className="p-1.5 text-emerald-700 hover:bg-emerald-50 rounded cursor-pointer"
                            >
                              <Check className="w-4 h-4" />
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditId(null)}
                              className="p-1.5 text-slate-500 hover:bg-slate-100 rounded cursor-pointer"
                            >
                              <X className="w-4 h-4" />
                            </button>
                          </div>
                        ) : (
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => startInlineEdit(item)}
                              className="p-1.5 text-slate-600 hover:bg-slate-100 rounded cursor-pointer"
                              aria-label="ویرایش"
                            >
                              <Edit2 className="w-3.5 h-3.5" />
                            </button>
                            {!item.is_core && (
                              <button
                                type="button"
                                onClick={() => handleDelete(item.id)}
                                className="p-1.5 text-red-600 hover:bg-red-50 rounded cursor-pointer"
                                aria-label="حذف"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
