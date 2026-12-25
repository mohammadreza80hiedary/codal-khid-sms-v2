import { useEffect, useState, type FormEvent } from 'react';
import { Plus, Trash2, Edit2, Sparkles, ClipboardCheck, X } from 'lucide-react';
import { apiRequest } from '../lib/api';

interface InternalRow {
  id: number;
  title: string;
  body_fa: string;
  target_group: 'all' | 'shareholders' | 'management';
  status: 'draft' | 'pending_approval' | 'approved' | 'sent';
  has_summary: boolean;
  updated_at_jalali: string;
}

interface FormattedPreview {
  headline_fa: string;
  sms_text_fa: string;
  bale_text_fa: string;
  key_facts: Array<{ label: string; value: string }>;
}

interface InternalAnnouncementsPageProps {
  onOpenWorkbench: (sourceType: 'internal', sourceId: number) => void;
}

export default function InternalAnnouncementsPage({
  onOpenWorkbench,
}: InternalAnnouncementsPageProps) {
  const [rows, setRows] = useState<InternalRow[]>([]);
  const [filterStatus, setFilterStatus] = useState('all');
  const [filterGroup, setFilterGroup] = useState('all');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Create/Edit Modal
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [title, setTitle] = useState('');
  const [bodyFa, setBodyFa] = useState('');
  const [targetGroup, setTargetGroup] = useState<'all' | 'shareholders' | 'management'>('shareholders');
  const [status, setStatus] = useState<'draft' | 'pending_approval'>('draft');
  const [submitting, setSubmitting] = useState(false);

  // AI Format Preview Modal
  const [formattingId, setFormattingId] = useState<number | null>(null);
  const [previewData, setPreviewData] = useState<{
    internalId: number;
    summary: FormattedPreview;
  } | null>(null);

  const load = async () => {
    setLoading(true);
    try {
      const q = new URLSearchParams({ status: filterStatus, target_group: filterGroup });
      const data = await apiRequest<InternalRow[]>(`/internal-announcements?${q.toString()}`);
      setRows(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در دریافت اطلاعیه‌های داخلی');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, [filterStatus, filterGroup]);

  const openCreate = () => {
    setEditingId(null);
    setTitle('');
    setBodyFa('');
    setTargetGroup('shareholders');
    setStatus('draft');
    setEditorOpen(true);
  };

  const openEdit = (r: InternalRow) => {
    setEditingId(r.id);
    setTitle(r.title);
    setBodyFa(r.body_fa);
    setTargetGroup(r.target_group);
    setStatus(r.status === 'pending_approval' ? 'pending_approval' : 'draft');
    setEditorOpen(true);
  };

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      if (editingId) {
        await apiRequest(`/internal-announcements/${editingId}`, {
          method: 'PUT',
          body: { title, body_fa: bodyFa, target_group: targetGroup, status },
        });
      } else {
        await apiRequest('/internal-announcements', {
          method: 'POST',
          body: { title, body_fa: bodyFa, target_group: targetGroup, status },
        });
      }
      setEditorOpen(false);
      void load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در ذخیره اطلاعیه');
    } finally {
      setSubmitting(false);
    }
  };

  const toggleDraftPending = async (r: InternalRow) => {
    const nextStatus = r.status === 'draft' ? 'pending_approval' : 'draft';
    try {
      await apiRequest(`/internal-announcements/${r.id}`, {
        method: 'PUT',
        body: { status: nextStatus },
      });
      void load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در تغییر وضعیت');
    }
  };

  const handleDelete = async (id: number) => {
    try {
      await apiRequest(`/internal-announcements/${id}`, { method: 'DELETE' });
      void load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در حذف اطلاعیه');
    }
  };

  const handleAiFormat = async (id: number) => {
    setFormattingId(id);
    setError(null);
    try {
      const summary = await apiRequest<FormattedPreview>(`/ai/format/internal/${id}`, {
        method: 'POST',
        body: { force_regenerate: true },
      });
      setPreviewData({ internalId: id, summary });
      void load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در قالب‌بندی هوشمند');
    } finally {
      setFormattingId(null);
    }
  };

  const groupLabel = (g: string) =>
    g === 'shareholders' ? 'سهامداران' : g === 'management' ? 'مدیریتی' : 'همه';
  const statusLabel = (s: string) =>
    s === 'draft'
      ? 'پیش‌نویس'
      : s === 'pending_approval'
      ? 'آماده تأیید'
      : s === 'approved'
      ? 'تأیید شده'
      : 'ارسال شده';

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-slate-900">اطلاعیه‌های داخلی شرکت</h1>
          <p className="text-sm text-slate-500 mt-1">
            تدوین اطلاعیه‌های مستقیم شرکت سرمایه‌گذاری توسعه خوزستان، قالب‌بندی استاندارد و ارسال به میز کار تأیید
          </p>
        </div>
        <button
          type="button"
          onClick={openCreate}
          className="inline-flex items-center gap-1.5 px-4 py-2 bg-[#0F2942] hover:bg-[#163a5c] text-white text-xs font-semibold rounded-md cursor-pointer"
        >
          <Plus className="w-4 h-4" />
          ایجاد اطلاعیه داخلی جدید
        </button>
      </div>

      {error && (
        <div className="p-3.5 bg-red-50 border border-red-200 rounded-lg text-sm text-red-700 flex items-center justify-between">
          <span>{error}</span>
          <button type="button" onClick={() => setError(null)}>
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      <div className="bg-white border border-slate-200 rounded-lg">
        <div className="p-4 border-b border-slate-200 flex flex-wrap items-center gap-3">
          <select
            value={filterStatus}
            onChange={(e) => setFilterStatus(e.target.value)}
            className="px-3 py-1.5 text-xs border border-slate-300 rounded-md bg-white"
          >
            <option value="all">همه وضعیت‌ها</option>
            <option value="draft">پیش‌نویس</option>
            <option value="pending_approval">آماده تأیید</option>
            <option value="approved">تأیید شده</option>
            <option value="sent">ارسال شده</option>
          </select>

          <select
            value={filterGroup}
            onChange={(e) => setFilterGroup(e.target.value)}
            className="px-3 py-1.5 text-xs border border-slate-300 rounded-md bg-white"
          >
            <option value="all">همه گروه‌های مخاطب</option>
            <option value="shareholders">سهامداران</option>
            <option value="management">مدیریتی</option>
          </select>
        </div>

        <div className="divide-y divide-slate-100">
          {loading && rows.length === 0 ? (
            <div className="py-12 text-center text-sm text-slate-400">در حال بارگذاری...</div>
          ) : rows.length === 0 ? (
            <div className="py-14 text-center">
              <div className="text-sm font-medium text-slate-700">هنوز اطلاعیه داخلی ثبت نشده است</div>
              <button
                type="button"
                onClick={openCreate}
                className="mt-3 px-4 py-2 text-xs font-semibold text-white bg-[#0F2942] rounded-md cursor-pointer"
              >
                ثبت اولین اطلاعیه داخلی
              </button>
            </div>
          ) : (
            rows.map((r) => (
              <div key={r.id} className="p-5 flex flex-wrap items-start justify-between gap-4">
                <div className="space-y-1.5 max-w-2xl">
                  <div className="text-xs text-slate-500 flex flex-wrap items-center gap-1.5">
                    <span className="font-semibold text-slate-800">{statusLabel(r.status)}</span>
                    <span>·</span>
                    <span>گروه مخاطب: {groupLabel(r.target_group)}</span>
                    <span>·</span>
                    <span className="font-mono-num">آخرین ویرایش: {r.updated_at_jalali}</span>
                    {r.has_summary && (
                      <>
                        <span>·</span>
                        <span className="text-emerald-700 font-medium">قالب‌بندی هوشمند انجام شده</span>
                      </>
                    )}
                  </div>
                  <h3 className="text-sm font-bold text-slate-900">{r.title}</h3>
                  <p className="text-xs text-slate-600 leading-6 whitespace-pre-line line-clamp-3">
                    {r.body_fa}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  {(r.status === 'draft' || r.status === 'pending_approval') && (
                    <button
                      type="button"
                      onClick={() => toggleDraftPending(r)}
                      className="px-2.5 py-1.5 text-xs font-medium text-slate-700 border border-slate-300 rounded hover:bg-slate-50 cursor-pointer"
                    >
                      {r.status === 'draft' ? 'تغییر به آماده تأیید' : 'بازگشت به پیش‌نویس'}
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={formattingId === r.id}
                    onClick={() => handleAiFormat(r.id)}
                    className="px-2.5 py-1.5 text-xs font-medium text-[#0F2942] bg-slate-100 hover:bg-slate-200 rounded inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    {formattingId === r.id ? 'در حال قالب‌بندی...' : 'قالب‌بندی استاندارد با هوش مصنوعی'}
                  </button>
                  <button
                    type="button"
                    onClick={() => onOpenWorkbench('internal', r.id)}
                    className="px-3 py-1.5 text-xs font-semibold text-white bg-[#0F2942] hover:bg-[#163a5c] rounded inline-flex items-center gap-1 cursor-pointer"
                  >
                    <ClipboardCheck className="w-3.5 h-3.5" />
                    میز کار تأیید
                  </button>
                  <button
                    type="button"
                    onClick={() => openEdit(r)}
                    className="p-1.5 text-slate-500 hover:text-slate-800 border border-slate-200 rounded cursor-pointer"
                    aria-label="ویرایش"
                  >
                    <Edit2 className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDelete(r.id)}
                    className="p-1.5 text-red-500 hover:text-red-700 border border-red-200 rounded cursor-pointer"
                    aria-label="حذف"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      </div>

      {/* Create / Edit Modal */}
      {editorOpen && (
        <div className="fixed inset-0 bg-slate-900/40 z-50 flex items-center justify-center p-4">
          <form
            onSubmit={handleSave}
            className="bg-white border border-slate-200 rounded-xl w-full max-w-xl p-6 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900">
                {editingId ? 'ویرایش اطلاعیه داخلی' : 'ایجاد اطلاعیه داخلی جدید'}
              </h3>
              <button type="button" onClick={() => setEditorOpen(false)}>
                <X className="w-4 h-4 text-slate-500" />
              </button>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">عنوان اطلاعیه</label>
              <input
                type="text"
                required
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="مثلاً: اطلاعیه زمان‌بندی پرداخت سود سهام سال مالی ۱۴۰۴"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">متن کامل اطلاعیه</label>
              <textarea
                rows={6}
                required
                value={bodyFa}
                onChange={(e) => setBodyFa(e.target.value)}
                placeholder="تمام تاریخ‌ها، مبالغ، نشانی و جزئیات دقیق را وارد کنید..."
                className="w-full p-3 text-sm border border-slate-300 rounded-md leading-6"
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">گروه مخاطب</label>
                <select
                  value={targetGroup}
                  onChange={(e) => setTargetGroup(e.target.value as typeof targetGroup)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
                >
                  <option value="all">همه</option>
                  <option value="shareholders">سهامداران</option>
                  <option value="management">مدیریتی</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">وضعیت اولیه</label>
                <select
                  value={status}
                  onChange={(e) => setStatus(e.target.value as typeof status)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
                >
                  <option value="draft">پیش‌نویس</option>
                  <option value="pending_approval">آماده تأیید</option>
                </select>
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setEditorOpen(false)}
                className="px-4 py-2 text-xs border border-slate-300 rounded-md cursor-pointer"
              >
                انصراف
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="px-5 py-2 text-xs font-semibold text-white bg-[#0F2942] rounded-md cursor-pointer"
              >
                {submitting ? 'در حال ذخیره...' : 'ذخیره اطلاعیه'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* AI Formatted Preview Modal */}
      {previewData && (
        <div className="fixed inset-0 bg-slate-900/50 z-50 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-xl w-full max-w-2xl max-h-[85vh] flex flex-col">
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-900">خروجی قالب‌بندی استاندارد هوش مصنوعی</h3>
              <button type="button" onClick={() => setPreviewData(null)}>
                <X className="w-4 h-4 text-slate-500" />
              </button>
            </div>
            <div className="overflow-y-auto p-6 space-y-4 text-xs">
              <div>
                <div className="font-bold text-slate-800 mb-1.5">پیش‌نمایش پیامک (گوشی دکمه‌ای):</div>
                <pre className="p-3.5 bg-slate-50 border border-slate-200 rounded-lg whitespace-pre-wrap font-sans leading-6 text-slate-900">
                  {previewData.summary.sms_text_fa}
                </pre>
              </div>
              <div>
                <div className="font-bold text-slate-800 mb-1.5">پیش‌نمایش کانال بله:</div>
                <pre className="p-3.5 bg-emerald-50/40 border border-emerald-200 rounded-lg whitespace-pre-wrap font-sans leading-6 text-slate-900">
                  {previewData.summary.bale_text_fa}
                </pre>
              </div>
            </div>
            <div className="px-6 py-3.5 border-t border-slate-200 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setPreviewData(null)}
                className="px-4 py-2 text-xs border border-slate-300 rounded-md cursor-pointer"
              >
                بستن
              </button>
              <button
                type="button"
                onClick={() => {
                  const id = previewData.internalId;
                  setPreviewData(null);
                  onOpenWorkbench('internal', id);
                }}
                className="px-4 py-2 text-xs font-semibold text-white bg-[#0F2942] rounded-md cursor-pointer"
              >
                ادامه در میز کار تأیید
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
