import { useEffect, useState } from 'react';
import {
  ClipboardCheck,
  AlertTriangle,
  ExternalLink,
  RotateCcw,
  Sparkles,
  Users,
  Send,
  X,
  CheckCircle2,
  Eye,
  RefreshCw,
} from 'lucide-react';
import { apiRequest, isSafeExternalHref } from '../lib/api';

interface InboxItem {
  source_type: 'codal' | 'internal';
  source_id: number;
  outbox_id: number | null;
  symbol: string | null;
  company_name_fa: string;
  is_core_company: boolean;
  title: string;
  announcement_type_fa: string | null;
  date_display: string;
  status_label: string;
  has_draft_outbox: boolean;
  has_summary: boolean;
}

interface OutboxItem {
  id: number;
  source_type: 'codal' | 'internal';
  source_id: number;
  summary_id: number | null;
  symbol: string | null;
  company_name_fa: string | null;
  is_core_company: boolean;
  announcement_type_fa: string | null;
  title_fa: string;
  status: 'draft_review' | 'approved' | 'rejected' | 'sending' | 'sent' | 'partially_sent' | 'failed';
  send_to_bale: boolean;
  final_bale_text_fa: string;
  send_to_sms: boolean;
  final_sms_text_fa: string;
  sms_audience_mode: 'local_group' | 'panel_group';
  sms_target_group: 'all' | 'shareholders' | 'management' | null;
  sms_panel_group_id: string | null;
  sms_panel_group_label: string | null;
  extra_phones: string[];
  excluded_recipient_ids: number[];
  resolved_sms_recipient_count: number;
  admin_note: string | null;
  rejected_reason: string | null;
  approved_at_jalali?: string | null;
  updated_at_jalali?: string | null;
  sms_validation: {
    char_count: number;
    segment_count: number;
    warnings: string[];
  };
}

interface WorkbenchPayload {
  source: Record<string, unknown>;
  summary: {
    announcement_type_fa: string;
    headline_fa: string;
    key_facts: Array<{ label: string; value: string }>;
    sms_text_fa: string;
    bale_text_fa: string;
    warnings: string[];
  } | null;
  outbox: OutboxItem;
  duplicate_history: OutboxItem[];
}

interface SmsPanelGroup {
  id: number;
  name_fa: string;
  panel_group_id: string;
}

interface ResolvedCandidate {
  recipient_id: number | null;
  full_name: string;
  phone: string;
  group_tag: string;
  is_extra: boolean;
  is_excluded: boolean;
}

interface WorkbenchPageProps {
  initialTarget?: { sourceType: 'codal' | 'internal'; sourceId: number } | null;
  onClearTarget?: () => void;
  onNavigate: (page: string) => void;
  onRefreshBadge?: () => void;
}

export default function WorkbenchPage({
  initialTarget,
  onClearTarget,
  onNavigate,
  onRefreshBadge,
}: WorkbenchPageProps) {
  const [activeTab, setActiveTab] = useState<'inbox' | 'editor' | 'outbox'>('inbox');
  const [inbox, setInbox] = useState<InboxItem[]>([]);
  const [inboxFilter, setInboxFilter] = useState<'all' | 'core' | 'codal' | 'internal'>('all');
  const [includeUnsummarized, setIncludeUnsummarized] = useState(false);

  const [outboxList, setOutboxList] = useState<OutboxItem[]>([]);
  const [outboxStatusFilter, setOutboxStatusFilter] = useState('all');

  const [workbench, setWorkbench] = useState<WorkbenchPayload | null>(null);
  const [rightTab, setRightTab] = useState<'facts' | 'raw'>('facts');
  const [showBalePreview, setShowBalePreview] = useState(false);
  const [panelGroups, setPanelGroups] = useState<SmsPanelGroup[]>([]);
  const [extraPhonesInput, setExtraPhonesInput] = useState('');
  const [saving, setSaving] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Modals
  const [recipientModalOpen, setRecipientModalOpen] = useState(false);
  const [candidates, setCandidates] = useState<ResolvedCandidate[]>([]);
  const [approveModalOpen, setApproveModalOpen] = useState(false);
  const [confirmDuplicate, setConfirmDuplicate] = useState(false);
  const [rejectModalOpen, setRejectModalOpen] = useState(false);
  const [rejectReason, setRejectReason] = useState('');

  // Final Live Dispatch Confirmation Modal
  const [dispatchTarget, setDispatchTarget] = useState<OutboxItem | null>(null);
  const [pollingIds, setPollingIds] = useState<number[]>([]);

  const loadInbox = async () => {
    try {
      const q = new URLSearchParams();
      if (inboxFilter === 'core') q.set('core_only', 'true');
      if (inboxFilter === 'codal') q.set('source_type', 'codal');
      if (inboxFilter === 'internal') q.set('source_type', 'internal');
      if (includeUnsummarized) q.set('include_unsummarized', 'true');
      const items = await apiRequest<InboxItem[]>(`/workbench/inbox?${q.toString()}`);
      setInbox(items);
      if (onRefreshBadge) onRefreshBadge();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در بارگذاری صف بررسی');
    }
  };

  const loadOutbox = async () => {
    try {
      const q = new URLSearchParams();
      if (outboxStatusFilter !== 'all') q.set('status', outboxStatusFilter);
      const items = await apiRequest<OutboxItem[]>(`/workbench/outbox?${q.toString()}`);
      setOutboxList(items);
      const sending = items.filter((i) => i.status === 'sending').map((i) => i.id);
      if (sending.length > 0) setPollingIds(sending);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در بارگذاری صف ارسال');
    }
  };

  const loadPanelGroups = async () => {
    try {
      const groups = await apiRequest<SmsPanelGroup[]>('/settings/sms-panel-groups');
      setPanelGroups(groups);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    void loadPanelGroups();
  }, []);

  useEffect(() => {
    void loadInbox();
  }, [inboxFilter, includeUnsummarized]);

  useEffect(() => {
    void loadOutbox();
  }, [outboxStatusFilter]);

  useEffect(() => {
    if (initialTarget) {
      void openInWorkbench(initialTarget.sourceType, initialTarget.sourceId);
      if (onClearTarget) onClearTarget();
    }
  }, [initialTarget]);

  // Poll ONLY while any outbox item is in 'sending' state
  useEffect(() => {
    if (pollingIds.length === 0) return;
    const timer = setInterval(async () => {
      const stillSending: number[] = [];
      for (const id of pollingIds) {
        try {
          const st = await apiRequest<{ outbox: OutboxItem }>(`/dispatch/outbox/${id}/status`);
          if (st.outbox.status === 'sending') {
            stillSending.push(id);
          }
        } catch {
          // stop polling on error
        }
      }
      setPollingIds(stillSending);
      void loadOutbox();
    }, 1500);
    return () => clearInterval(timer);
  }, [pollingIds.join(',')]);

  const openInWorkbench = async (sourceType: 'codal' | 'internal', sourceId: number) => {
    setError(null);
    setStatusMessage(null);
    try {
      const payload = await apiRequest<WorkbenchPayload>('/workbench/open', {
        method: 'POST',
        body: { source_type: sourceType, source_id: sourceId },
      });
      setWorkbench(payload);
      setExtraPhonesInput(payload.outbox.extra_phones.join('\n'));
      setRightTab(payload.summary ? 'facts' : 'raw');
      setConfirmDuplicate(false);
      setActiveTab('editor');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در باز کردن میز کار');
    }
  };

  const patchLocalOutbox = (partial: Partial<OutboxItem>) => {
    setWorkbench((prev) =>
      prev ? { ...prev, outbox: { ...prev.outbox, ...partial } } : null
    );
  };

  const saveDraft = async (override?: Partial<OutboxItem>) => {
    if (!workbench) return null;
    setSaving(true);
    setError(null);
    const cur = { ...workbench.outbox, ...(override || {}) };
    const extras = extraPhonesInput
      .split(/[\n,،\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);

    try {
      const res = await apiRequest<{ outbox: OutboxItem }>(`/workbench/outbox/${cur.id}`, {
        method: 'PUT',
        body: {
          send_to_bale: cur.send_to_bale,
          final_bale_text_fa: cur.final_bale_text_fa,
          send_to_sms: cur.send_to_sms,
          final_sms_text_fa: cur.final_sms_text_fa,
          sms_audience_mode: cur.sms_audience_mode,
          sms_target_group: cur.sms_target_group,
          sms_panel_group_id: cur.sms_panel_group_id,
          extra_phones: extras,
          excluded_recipient_ids: cur.excluded_recipient_ids,
          admin_note: cur.admin_note,
        },
      });
      setWorkbench((prev) => (prev ? { ...prev, outbox: res.outbox } : null));
      setStatusMessage('پیش‌نویس با موفقیت ذخیره شد.');
      return res.outbox;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در ذخیره پیش‌نویس');
      return null;
    } finally {
      setSaving(false);
    }
  };

  const handleCleanSms = async () => {
    if (!workbench) return;
    try {
      const res = await apiRequest<{
        cleaned_text: string;
        sms_validation: OutboxItem['sms_validation'];
      }>('/workbench/clean-sms', {
        method: 'POST',
        body: { text: workbench.outbox.final_sms_text_fa },
      });
      patchLocalOutbox({
        final_sms_text_fa: res.cleaned_text,
        sms_validation: res.sms_validation,
      });
    } catch {
      // ignore
    }
  };

  const openRecipientInspector = async () => {
    if (!workbench) return;
    const saved = await saveDraft();
    if (!saved) return;
    try {
      const res = await apiRequest<{ all_candidates: ResolvedCandidate[] }>(
        `/workbench/outbox/${saved.id}/preview-recipients`,
        { method: 'POST', body: {} }
      );
      setCandidates(res.all_candidates);
      setRecipientModalOpen(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در دریافت لیست گیرندگان');
    }
  };

  const handleConfirmApprove = async () => {
    if (!workbench) return;
    const saved = await saveDraft();
    if (!saved) return;
    try {
      await apiRequest(`/workbench/outbox/${saved.id}/approve`, {
        method: 'POST',
        body: { confirm_duplicate: confirmDuplicate },
      });
      setApproveModalOpen(false);
      setWorkbench(null);
      setActiveTab('outbox');
      void loadInbox();
      void loadOutbox();
      setStatusMessage('آیتم با موفقیت تأیید نهایی شد و به صف آماده ارسال منتقل گردید.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در تأیید نهایی');
    }
  };

  const handleReject = async () => {
    if (!workbench) return;
    try {
      await apiRequest(`/workbench/outbox/${workbench.outbox.id}/reject`, {
        method: 'POST',
        body: { rejected_reason: rejectReason },
      });
      setRejectModalOpen(false);
      setRejectReason('');
      setWorkbench(null);
      setActiveTab('outbox');
      void loadInbox();
      void loadOutbox();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در رد آیتم');
    }
  };

  const handleReopen = async (outboxItem: OutboxItem) => {
    try {
      await apiRequest(`/workbench/outbox/${outboxItem.id}/reopen`, { method: 'POST' });
      void loadOutbox();
      await openInWorkbench(outboxItem.source_type, outboxItem.source_id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در بازگشت به ویرایش');
    }
  };

  const handleRealDispatch = async (item: OutboxItem) => {
    setError(null);
    try {
      await apiRequest(`/dispatch/outbox/${item.id}/send`, { method: 'POST' });
      setDispatchTarget(null);
      setPollingIds((prev) => [...new Set([...prev, item.id])]);
      void loadOutbox();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در شروع ارسال واقعی');
    }
  };

  const handleRetryFailed = async (item: OutboxItem) => {
    setError(null);
    try {
      await apiRequest(`/dispatch/outbox/${item.id}/retry-failed`, { method: 'POST' });
      setPollingIds((prev) => [...new Set([...prev, item.id])]);
      void loadOutbox();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در تلاش مجدد ارسال');
    }
  };

  const outboxStatusMeta = (st: OutboxItem['status']) => {
    switch (st) {
      case 'approved':
        return { label: 'تأیید شده (آماده ارسال)', cls: 'text-emerald-700' };
      case 'sending':
        return { label: 'در حال ارسال زنده...', cls: 'text-sky-700' };
      case 'sent':
        return { label: 'ارسال شده', cls: 'text-emerald-800' };
      case 'partially_sent':
        return { label: 'ارسال ناقص', cls: 'text-amber-700' };
      case 'failed':
        return { label: 'خطا در ارسال', cls: 'text-red-700' };
      case 'rejected':
        return { label: 'رد / بایگانی شده', cls: 'text-slate-500' };
      default:
        return { label: 'در حال بررسی', cls: 'text-slate-700' };
    }
  };

  const groupLabelFa = (g: string | null) => {
    if (g === 'shareholders') return 'سهامداران';
    if (g === 'management') return 'مدیریتی';
    return 'همه مخاطبین';
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-slate-900">میز کار تأیید و صف ارسال</h1>
          <p className="text-sm text-slate-500 mt-1">
            مقایسه متن اصلی با خروجی هوش مصنوعی، ویرایش دستی، تعیین مخاطبین و ارسال واقعی به کانال بله و پنل پیامکی
          </p>
        </div>

        {/* 3 Top Interactive Tabs */}
        <div className="flex items-center gap-1 p-1 bg-slate-200/70 rounded-lg">
          <button
            type="button"
            onClick={() => setActiveTab('inbox')}
            className={`px-3.5 py-1.5 text-xs font-semibold rounded-md transition-colors cursor-pointer whitespace-nowrap ${
              activeTab === 'inbox' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            در انتظار بررسی ادمین ({inbox.length})
          </button>
          <button
            type="button"
            onClick={() => workbench && setActiveTab('editor')}
            disabled={!workbench}
            className={`px-3.5 py-1.5 text-xs font-semibold rounded-md transition-colors cursor-pointer whitespace-nowrap disabled:opacity-40 ${
              activeTab === 'editor' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            میز کار مقایسه و ویرایش
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('outbox')}
            className={`px-3.5 py-1.5 text-xs font-semibold rounded-md transition-colors cursor-pointer whitespace-nowrap ${
              activeTab === 'outbox' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            صف آماده ارسال و بایگانی ({outboxList.length})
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

      {statusMessage && (
        <div className="p-3.5 bg-emerald-50 border border-emerald-200 rounded-lg text-sm text-emerald-800 flex items-center justify-between">
          <span>{statusMessage}</span>
          <button type="button" onClick={() => setStatusMessage(null)}>
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* TAB 1: UNIFIED INBOX QUEUE */}
      {activeTab === 'inbox' && (
        <div className="bg-white border border-slate-200 rounded-lg">
          <div className="p-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-md">
              {[
                { id: 'all', label: 'همه' },
                { id: 'core', label: 'فقط توسعه خوزستان' },
                { id: 'codal', label: 'کدال' },
                { id: 'internal', label: 'اطلاعیه داخلی' },
              ].map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setInboxFilter(f.id as typeof inboxFilter)}
                  className={`px-3 py-1 text-xs font-medium rounded cursor-pointer whitespace-nowrap ${
                    inboxFilter === f.id ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>

            <label className="inline-flex items-center gap-2 text-xs text-slate-600 cursor-pointer">
              <input
                type="checkbox"
                checked={includeUnsummarized}
                onChange={(e) => setIncludeUnsummarized(e.target.checked)}
              />
              نمایش اطلاعیه‌های کدالِ خلاصه‌نشده
            </label>
          </div>

          <div className="divide-y divide-slate-100">
            {inbox.length === 0 ? (
              <div className="py-14 text-center">
                <div className="text-sm font-medium text-slate-700">موردی در صف بررسی ادمین وجود ندارد</div>
                <p className="text-xs text-slate-500 mt-1">
                  اطلاعیه‌های کدال پس از خلاصه‌سازی یا اطلاعیه‌های داخلی جدید در این بخش ظاهر می‌شوند.
                </p>
              </div>
            ) : (
              inbox.map((item) => (
                <div
                  key={`${item.source_type}-${item.source_id}`}
                  className="px-5 py-4 flex flex-wrap items-center justify-between gap-4 hover:bg-slate-50"
                >
                  <div className="space-y-1 max-w-2xl">
                    <div className="text-xs text-slate-500 flex flex-wrap items-center gap-1.5">
                      <span className="font-semibold text-slate-800">
                        {item.source_type === 'codal' ? `کدال · ${item.symbol || 'بدون نماد'}` : 'اطلاعیه داخلی'}
                      </span>
                      {item.is_core_company && (
                        <>
                          <span>·</span>
                          <span className="text-sky-800 font-semibold">شرکت سرمایه‌گذاری توسعه خوزستان</span>
                        </>
                      )}
                      {item.announcement_type_fa && (
                        <>
                          <span>·</span>
                          <span>{item.announcement_type_fa}</span>
                        </>
                      )}
                      <span>·</span>
                      <span className="font-mono-num">{item.date_display}</span>
                    </div>
                    <div className="text-sm font-semibold text-slate-900">{item.title}</div>
                    <div className="text-xs text-slate-500">{item.status_label}</div>
                  </div>
                  <button
                    type="button"
                    onClick={() => openInWorkbench(item.source_type, item.source_id)}
                    className="px-4 py-2 bg-[#0F2942] hover:bg-[#163a5c] text-white text-xs font-semibold rounded-md inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                  >
                    <ClipboardCheck className="w-3.5 h-3.5" />
                    بررسی و تأیید
                  </button>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {/* TAB 2: SIDE-BY-SIDE SPLIT-SCREEN WORKBENCH */}
      {activeTab === 'editor' && workbench && (
        <div className="space-y-4">
          {/* Header Strip */}
          <div className="bg-white border border-slate-200 rounded-lg p-4 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="text-xs text-slate-500 flex flex-wrap items-center gap-1.5">
                  <span className="font-bold text-slate-900">
                    {workbench.outbox.company_name_fa || 'شرکت سرمایه‌گذاری توسعه خوزستان'}
                  </span>
                  {workbench.outbox.symbol && (
                    <>
                      <span>·</span>
                      <span className="font-semibold text-slate-800">نماد {workbench.outbox.symbol}</span>
                    </>
                  )}
                  {workbench.outbox.is_core_company && (
                    <>
                      <span>·</span>
                      <span className="text-sky-800 font-bold">شرکت اصلی</span>
                    </>
                  )}
                  {workbench.outbox.announcement_type_fa && (
                    <>
                      <span>·</span>
                      <span>{workbench.outbox.announcement_type_fa}</span>
                    </>
                  )}
                </div>
                <h2 className="text-base font-bold text-slate-900 mt-1">{workbench.outbox.title_fa}</h2>
              </div>
              <button
                type="button"
                onClick={() => setActiveTab('inbox')}
                className="text-xs text-slate-600 hover:text-slate-900 cursor-pointer"
              >
                بازگشت به فهرست
              </button>
            </div>

            {workbench.duplicate_history.length > 0 && (
              <div className="p-3 bg-amber-50 border border-amber-300 rounded-md flex items-start gap-2 text-xs text-amber-900">
                <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                <span>
                  هشدار جلوگیری از ارسال تکراری: این اطلاعیه قبلاً {workbench.duplicate_history.length} بار تأیید یا ارسال شده است (آخرین وضعیت: {workbench.duplicate_history[0].status}).
                </span>
              </div>
            )}
          </div>

          {/* Split Screen Two Columns */}
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
            {/* RIGHT COLUMN (Original Source & Key Facts) */}
            <div className="xl:col-span-5 bg-white border border-slate-200 rounded-lg">
              <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
                <span className="text-xs font-bold text-slate-900">منبع اصلی و حقایق استخراج‌شده</span>
                <div className="flex items-center gap-1 bg-slate-100 p-0.5 rounded">
                  <button
                    type="button"
                    onClick={() => setRightTab('facts')}
                    className={`px-2.5 py-1 text-xs rounded cursor-pointer ${
                      rightTab === 'facts' ? 'bg-white text-slate-900 font-medium' : 'text-slate-600'
                    }`}
                  >
                    فیلدهای کلیدی
                  </button>
                  <button
                    type="button"
                    onClick={() => setRightTab('raw')}
                    className={`px-2.5 py-1 text-xs rounded cursor-pointer ${
                      rightTab === 'raw' ? 'bg-white text-slate-900 font-medium' : 'text-slate-600'
                    }`}
                  >
                    متن کامل اصلی
                  </button>
                </div>
              </div>

              <div className="p-4 space-y-4 max-h-[680px] overflow-y-auto">
                {rightTab === 'facts' ? (
                  workbench.summary ? (
                    <>
                      {workbench.summary.warnings.length > 0 && (
                        <div className="p-3 bg-amber-50 border border-amber-200 rounded-md text-xs text-amber-900 space-y-1">
                          <div className="font-bold">نکات و هشدارهای استخراج:</div>
                          {workbench.summary.warnings.map((w, i) => (
                            <div key={i}>• {w}</div>
                          ))}
                        </div>
                      )}
                      <table className="w-full text-xs border border-slate-200">
                        <tbody className="divide-y divide-slate-200">
                          {workbench.summary.key_facts.map((kf, idx) => (
                            <tr key={idx}>
                              <td className="py-2 px-3 bg-slate-50 font-medium text-slate-700 w-2/5">
                                {kf.label}
                              </td>
                              <td className="py-2 px-3 text-slate-900 tabular-nums">{kf.value}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </>
                  ) : (
                    <p className="text-xs text-slate-500">
                      خلاصه هوش مصنوعی برای این مورد ثبت نشده است؛ از تب «متن کامل اصلی» برای بررسی استفاده کنید.
                    </p>
                  )
                ) : (
                  <div className="space-y-3">
                    {workbench.outbox.source_type === 'codal' && (
                      <div className="flex items-center gap-3 text-xs">
                        {isSafeExternalHref(String(workbench.source.codal_url || '')) && (
                          <a
                            href={String(workbench.source.codal_url)}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 text-[#0F2942] font-medium hover:underline"
                          >
                            <ExternalLink className="w-3.5 h-3.5" />
                            لینک رسمی کدال
                          </a>
                        )}
                        {isSafeExternalHref(String(workbench.source.pdf_url || '')) && (
                          <a
                            href={String(workbench.source.pdf_url)}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 text-[#0F2942] font-medium hover:underline"
                          >
                            فایل PDF
                          </a>
                        )}
                      </div>
                    )}
                    <pre className="p-3 bg-slate-50 border border-slate-200 rounded-md text-xs text-slate-800 whitespace-pre-wrap font-sans leading-6">
                      {workbench.outbox.source_type === 'codal'
                        ? String(workbench.source.extracted_text || 'متن کامل کش نشده است.')
                        : String(workbench.source.body_fa || '')}
                    </pre>
                  </div>
                )}
              </div>
            </div>

            {/* LEFT COLUMN (Editable Output, Channels & Audience Routing) */}
            <div className="xl:col-span-7 space-y-4">
              {/* Bale Channel Card */}
              <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="inline-flex items-center gap-2 text-sm font-bold text-slate-900 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={workbench.outbox.send_to_bale}
                      onChange={(e) => patchLocalOutbox({ send_to_bale: e.target.checked })}
                    />
                    ارسال به کانال بله (Bale Channel)
                  </label>
                  <div className="flex items-center gap-2">
                    {workbench.summary?.bale_text_fa && (
                      <button
                        type="button"
                        onClick={() =>
                          patchLocalOutbox({ final_bale_text_fa: workbench.summary!.bale_text_fa })
                        }
                        className="text-xs text-slate-600 hover:text-slate-900 inline-flex items-center gap-1 cursor-pointer"
                      >
                        <RotateCcw className="w-3 h-3" />
                        بازگردانی متن هوش مصنوعی
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setShowBalePreview((v) => !v)}
                      className="text-xs text-[#0F2942] hover:underline inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Eye className="w-3.5 h-3.5" />
                      {showBalePreview ? 'حالت ویرایش' : 'پیش‌نمایش کانال'}
                    </button>
                  </div>
                </div>

                {workbench.outbox.send_to_bale &&
                  (showBalePreview ? (
                    <div className="p-4 rounded-lg bg-emerald-50/50 border border-emerald-200 text-sm text-slate-900 whitespace-pre-wrap leading-7">
                      {workbench.outbox.final_bale_text_fa}
                    </div>
                  ) : (
                    <textarea
                      rows={7}
                      value={workbench.outbox.final_bale_text_fa}
                      onChange={(e) => patchLocalOutbox({ final_bale_text_fa: e.target.value })}
                      className="w-full p-3 text-sm border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900/15 leading-6"
                    />
                  ))}
              </div>

              {/* SMS Card (Feature-Phone Safe + Audience Routing) */}
              <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="inline-flex items-center gap-2 text-sm font-bold text-slate-900 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={workbench.outbox.send_to_sms}
                      onChange={(e) => patchLocalOutbox({ send_to_sms: e.target.checked })}
                    />
                    ارسال پیامک (SMS — ویژه گوشی دکمه‌ای)
                  </label>
                  <div className="flex items-center gap-2.5 text-xs">
                    <span className="text-slate-500 tabular-nums">
                      {workbench.outbox.final_sms_text_fa.length} کاراکتر · حدود{' '}
                      {workbench.outbox.final_sms_text_fa.length === 0
                        ? 0
                        : workbench.outbox.final_sms_text_fa.length <= 70
                        ? 1
                        : Math.ceil(workbench.outbox.final_sms_text_fa.length / 67)}{' '}
                      بخش پیامکی
                    </span>
                    {workbench.summary?.sms_text_fa && (
                      <button
                        type="button"
                        onClick={() =>
                          patchLocalOutbox({ final_sms_text_fa: workbench.summary!.sms_text_fa })
                        }
                        className="text-slate-600 hover:text-slate-900 cursor-pointer"
                      >
                        بازگردانی
                      </button>
                    )}
                  </div>
                </div>

                {workbench.outbox.send_to_sms && (
                  <>
                    <textarea
                      rows={6}
                      value={workbench.outbox.final_sms_text_fa}
                      onChange={(e) => patchLocalOutbox({ final_sms_text_fa: e.target.value })}
                      className="w-full p-3 text-sm border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900/15 leading-6"
                    />

                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <button
                        type="button"
                        onClick={handleCleanSms}
                        className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        <Sparkles className="w-3.5 h-3.5" />
                        پاک‌سازی فرمت برای گوشی دکمه‌ای
                      </button>
                    </div>

                    {workbench.outbox.sms_validation.warnings.length > 0 && (
                      <div className="p-3 bg-amber-50 border border-amber-200 rounded-md text-xs text-amber-900 space-y-1">
                        {workbench.outbox.sms_validation.warnings.map((w, i) => (
                          <div key={i}>• {w}</div>
                        ))}
                      </div>
                    )}

                    {/* Audience Routing */}
                    <div className="pt-4 border-t border-slate-200 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-xs font-bold text-slate-800">انتخاب مخاطب پیامک</span>
                        <div className="flex items-center gap-1 bg-slate-100 p-1 rounded-md">
                          <button
                            type="button"
                            onClick={() => patchLocalOutbox({ sms_audience_mode: 'local_group' })}
                            className={`px-2.5 py-1 text-xs rounded cursor-pointer ${
                              workbench.outbox.sms_audience_mode === 'local_group'
                                ? 'bg-white text-slate-900 font-semibold'
                                : 'text-slate-600'
                            }`}
                          >
                            گروه‌بندی داخلی سیستم
                          </button>
                          <button
                            type="button"
                            onClick={() => patchLocalOutbox({ sms_audience_mode: 'panel_group' })}
                            className={`px-2.5 py-1 text-xs rounded cursor-pointer ${
                              workbench.outbox.sms_audience_mode === 'panel_group'
                                ? 'bg-white text-slate-900 font-semibold'
                                : 'text-slate-600'
                            }`}
                          >
                            گروه دفترچه تلفن پنل پیامکی
                          </button>
                        </div>
                      </div>

                      {workbench.outbox.sms_audience_mode === 'local_group' ? (
                        <div className="space-y-3">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-1 bg-slate-100 p-1 rounded-md">
                              {[
                                { id: 'shareholders', label: 'گروه سهامداران' },
                                { id: 'management', label: 'گروه مدیریتی' },
                                { id: 'all', label: 'همه مخاطبین فعال' },
                              ].map((g) => (
                                <button
                                  key={g.id}
                                  type="button"
                                  onClick={() => {
                                    patchLocalOutbox({
                                      sms_target_group: g.id as OutboxItem['sms_target_group'],
                                    });
                                    void saveDraft({
                                      sms_target_group: g.id as OutboxItem['sms_target_group'],
                                    });
                                  }}
                                  className={`px-3 py-1.5 text-xs rounded cursor-pointer ${
                                    workbench.outbox.sms_target_group === g.id
                                      ? 'bg-[#0F2942] text-white font-semibold'
                                      : 'text-slate-700 hover:bg-white'
                                  }`}
                                >
                                  {g.label}
                                </button>
                              ))}
                            </div>

                            <div className="flex items-center gap-3">
                              <span className="text-xs font-bold text-emerald-700 tabular-nums">
                                ارسال به {workbench.outbox.resolved_sms_recipient_count.toLocaleString('fa-IR')} نفر
                              </span>
                              <button
                                type="button"
                                onClick={openRecipientInspector}
                                className="px-2.5 py-1.5 text-xs font-medium text-slate-700 border border-slate-300 rounded hover:bg-slate-50 inline-flex items-center gap-1 cursor-pointer"
                              >
                                <Users className="w-3.5 h-3.5" />
                                مشاهده و مدیریت گیرندگان
                              </button>
                            </div>
                          </div>
                        </div>
                      ) : (
                        <div className="space-y-2">
                          <div className="flex items-center gap-2">
                            <select
                              value={workbench.outbox.sms_panel_group_id || ''}
                              onChange={(e) =>
                                patchLocalOutbox({ sms_panel_group_id: e.target.value || null })
                              }
                              className="flex-1 px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
                            >
                              <option value="">انتخاب گروه دفترچه تلفن پنل...</option>
                              {panelGroups.map((pg) => (
                                <option key={pg.id} value={pg.panel_group_id}>
                                  {pg.name_fa} (شناسه: {pg.panel_group_id})
                                </option>
                              ))}
                            </select>
                            <button
                              type="button"
                              onClick={() => onNavigate('settings')}
                              className="text-xs text-[#0F2942] hover:underline whitespace-nowrap cursor-pointer"
                            >
                              مدیریت گروه‌ها
                            </button>
                          </div>
                        </div>
                      )}

                      <div>
                        <label className="block text-xs font-medium text-slate-600 mb-1">
                          شماره‌های اضافه موردی (اختیاری — هر شماره در یک خط یا با ویرگول جدا شود)
                        </label>
                        <input
                          type="text"
                          value={extraPhonesInput}
                          onChange={(e) => setExtraPhonesInput(e.target.value)}
                          placeholder="مثلاً 09123456789, 09161234567"
                          className="w-full px-3 py-2 text-xs font-mono-num border border-slate-300 rounded-md"
                        />
                      </div>
                    </div>
                  </>
                )}
              </div>

              {/* Admin Note & Sticky Action Bar */}
              <div className="bg-white border border-slate-200 rounded-lg p-4 space-y-3">
                <input
                  type="text"
                  value={workbench.outbox.admin_note || ''}
                  onChange={(e) => patchLocalOutbox({ admin_note: e.target.value })}
                  placeholder="یادداشت داخلی ادمین (اختیاری)..."
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md"
                />
                <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100">
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => void saveDraft()}
                      className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 cursor-pointer"
                    >
                      {saving ? 'در حال ذخیره...' : 'ذخیره پیش‌نویس'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setRejectModalOpen(true)}
                      className="px-3.5 py-2 text-xs font-medium text-red-700 bg-white border border-red-200 rounded-md hover:bg-red-50 cursor-pointer"
                    >
                      رد / بایگانی
                    </button>
                  </div>
                  <button
                    type="button"
                    onClick={async () => {
                      const saved = await saveDraft();
                      if (saved) setApproveModalOpen(true);
                    }}
                    className="px-5 py-2 text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 rounded-md inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <CheckCircle2 className="w-4 h-4" />
                    تأیید نهایی و انتقال به صف ارسال
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TAB 3: APPROVED DISPATCH OUTBOX & ARCHIVE */}
      {activeTab === 'outbox' && (
        <div className="bg-white border border-slate-200 rounded-lg">
          <div className="p-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-1 bg-slate-100 p-1 rounded-md">
              {[
                { id: 'all', label: 'همه' },
                { id: 'approved', label: 'آماده ارسال' },
                { id: 'sent', label: 'ارسال شده' },
                { id: 'partially_sent', label: 'ارسال ناقص' },
                { id: 'failed', label: 'خطادار' },
                { id: 'rejected', label: 'رد شده' },
              ].map((s) => (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => setOutboxStatusFilter(s.id)}
                  className={`px-3 py-1 text-xs font-medium rounded cursor-pointer whitespace-nowrap ${
                    outboxStatusFilter === s.id ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                  }`}
                >
                  {s.label}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={loadOutbox}
              className="text-xs text-slate-600 hover:text-slate-900 inline-flex items-center gap-1 cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              بروزرسانی صف
            </button>
          </div>

          <div className="divide-y divide-slate-100">
            {outboxList.length === 0 ? (
              <div className="py-14 text-center text-sm text-slate-500">
                آیتمی با این فیلتر در صف ارسال وجود ندارد.
              </div>
            ) : (
              outboxList.map((item) => {
                const st = outboxStatusMeta(item.status);
                return (
                  <div
                    key={item.id}
                    className="px-5 py-4 flex flex-wrap items-center justify-between gap-4 hover:bg-slate-50/70"
                  >
                    <div className="space-y-1 max-w-2xl">
                      <div className="text-xs text-slate-500 flex flex-wrap items-center gap-1.5">
                        <span className={`font-bold ${st.cls}`}>{st.label}</span>
                        <span>·</span>
                        <span>{item.symbol || 'توسعه خوزستان'}</span>
                        <span>·</span>
                        <span>
                          کانال‌ها: {[item.send_to_bale ? 'بله' : '', item.send_to_sms ? 'پیامک' : ''].filter(Boolean).join(' + ')}
                        </span>
                        {item.send_to_sms && (
                          <>
                            <span>·</span>
                            <span className="tabular-nums">
                              {item.sms_audience_mode === 'panel_group'
                                ? `گروه پنل: ${item.sms_panel_group_label || item.sms_panel_group_id}`
                                : `${groupLabelFa(item.sms_target_group)} (${item.resolved_sms_recipient_count} نفر)`}
                            </span>
                          </>
                        )}
                        {item.approved_at_jalali && (
                          <>
                            <span>·</span>
                            <span className="font-mono-num">تأیید: {item.approved_at_jalali}</span>
                          </>
                        )}
                      </div>
                      <div className="text-sm font-semibold text-slate-900">{item.title_fa}</div>
                      {item.rejected_reason && (
                        <div className="text-xs text-red-600">دلیل رد: {item.rejected_reason}</div>
                      )}
                    </div>

                    <div className="flex items-center gap-2">
                      {(item.status === 'approved' || item.status === 'rejected') && (
                        <button
                          type="button"
                          onClick={() => handleReopen(item)}
                          className="px-3 py-1.5 text-xs font-medium text-slate-700 border border-slate-300 rounded-md hover:bg-slate-50 cursor-pointer whitespace-nowrap"
                        >
                          بازگشت به ویرایش
                        </button>
                      )}

                      {item.status === 'approved' && (
                        <button
                          type="button"
                          onClick={() => setDispatchTarget(item)}
                          className="px-4 py-1.5 text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 rounded-md inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                        >
                          <Send className="w-3.5 h-3.5" />
                          ارسال واقعی
                        </button>
                      )}

                      {(item.status === 'failed' || item.status === 'partially_sent') && (
                        <button
                          type="button"
                          onClick={() => handleRetryFailed(item)}
                          className="px-3.5 py-1.5 text-xs font-semibold text-white bg-amber-600 hover:bg-amber-700 rounded-md cursor-pointer whitespace-nowrap"
                        >
                          تلاش مجدد برای موارد ناموفق
                        </button>
                      )}

                      {(item.status === 'sent' ||
                        item.status === 'partially_sent' ||
                        item.status === 'failed') && (
                        <button
                          type="button"
                          onClick={() => onNavigate('deliveries')}
                          className="px-3 py-1.5 text-xs font-medium text-[#0F2942] border border-slate-300 rounded-md hover:bg-slate-50 cursor-pointer whitespace-nowrap"
                        >
                          گزارش ارسال
                        </button>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}

      {/* Recipient Inspector Modal */}
      {recipientModalOpen && workbench && (
        <div className="fixed inset-0 bg-slate-900/40 z-50 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-xl w-full max-w-2xl max-h-[80vh] flex flex-col">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-900">مدیریت لیست گیرندگان این پیامک</h3>
              <button type="button" onClick={() => setRecipientModalOpen(false)}>
                <X className="w-4 h-4 text-slate-500" />
              </button>
            </div>
            <div className="overflow-y-auto p-5 divide-y divide-slate-100 text-xs">
              {candidates.length === 0 ? (
                <p className="text-center text-slate-500 py-6">گیرنده‌ای در این گروه یافت نشد.</p>
              ) : (
                candidates.map((c, idx) => {
                  const isExcluded =
                    c.recipient_id !== null &&
                    workbench.outbox.excluded_recipient_ids.includes(c.recipient_id);
                  return (
                    <div key={idx} className="py-2.5 flex items-center justify-between">
                      <label className="inline-flex items-center gap-2.5 cursor-pointer">
                        {c.recipient_id !== null && (
                          <input
                            type="checkbox"
                            checked={!isExcluded}
                            onChange={(e) => {
                              const nextExcluded = e.target.checked
                                ? workbench.outbox.excluded_recipient_ids.filter(
                                    (id) => id !== c.recipient_id
                                  )
                                : [...workbench.outbox.excluded_recipient_ids, c.recipient_id!];
                              patchLocalOutbox({ excluded_recipient_ids: nextExcluded });
                            }}
                          />
                        )}
                        <span className="font-medium text-slate-900">{c.full_name}</span>
                        <span className="text-slate-400">·</span>
                        <span className="text-slate-600">{groupLabelFa(c.group_tag)}</span>
                      </label>
                      <span className="font-mono-num text-slate-700">{c.phone}</span>
                    </div>
                  );
                })
              )}
            </div>
            <div className="px-5 py-3 border-t border-slate-200 flex justify-end gap-2">
              <button
                type="button"
                onClick={async () => {
                  await saveDraft();
                  setRecipientModalOpen(false);
                }}
                className="px-4 py-2 bg-[#0F2942] text-white text-xs font-semibold rounded-md cursor-pointer"
              >
                اعمال تغییرات گیرندگان
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Approve Confirmation Dialog */}
      {approveModalOpen && workbench && (
        <div className="fixed inset-0 bg-slate-900/40 z-50 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-xl w-full max-w-lg p-6 space-y-4">
            <h3 className="text-base font-bold text-slate-900">تأیید نهایی و قفل کردن متن ارسال</h3>
            <div className="text-xs text-slate-600 space-y-2 bg-slate-50 border border-slate-200 rounded-lg p-4">
              <div>عنوان: <span className="font-semibold text-slate-900">{workbench.outbox.title_fa}</span></div>
              <div>کانال بله: <span className="font-semibold">{workbench.outbox.send_to_bale ? 'فعال' : 'غیرفعال'}</span></div>
              <div>
                پیامک:{' '}
                <span className="font-semibold">
                  {workbench.outbox.send_to_sms
                    ? workbench.outbox.sms_audience_mode === 'panel_group'
                      ? `فعال (گروه پنل: ${workbench.outbox.sms_panel_group_label || workbench.outbox.sms_panel_group_id})`
                      : `فعال (${groupLabelFa(workbench.outbox.sms_target_group)} — ${workbench.outbox.resolved_sms_recipient_count} نفر)`
                    : 'غیرفعال'}
                </span>
              </div>
            </div>

            {workbench.duplicate_history.length > 0 && (
              <label className="flex items-start gap-2 text-xs text-amber-900 bg-amber-50 border border-amber-200 p-3 rounded-md cursor-pointer">
                <input
                  type="checkbox"
                  checked={confirmDuplicate}
                  onChange={(e) => setConfirmDuplicate(e.target.checked)}
                  className="mt-0.5"
                />
                <span>می‌دانم این اطلاعیه قبلاً تأیید/ارسال شده است و مایل به تأیید مجدد آن هستم.</span>
              </label>
            )}

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setApproveModalOpen(false)}
                className="px-4 py-2 text-xs font-medium text-slate-700 border border-slate-300 rounded-md cursor-pointer"
              >
                انصراف
              </button>
              <button
                type="button"
                disabled={workbench.duplicate_history.length > 0 && !confirmDuplicate}
                onClick={handleConfirmApprove}
                className="px-4 py-2 text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50 rounded-md cursor-pointer"
              >
                تأیید نهایی
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Reject Modal */}
      {rejectModalOpen && (
        <div className="fixed inset-0 bg-slate-900/40 z-50 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-xl w-full max-w-md p-6 space-y-4">
            <h3 className="text-base font-bold text-slate-900">رد / بایگانی کردن اطلاعیه</h3>
            <textarea
              rows={3}
              value={rejectReason}
              onChange={(e) => setRejectReason(e.target.value)}
              placeholder="دلیل رد یا بایگانی (اختیاری)..."
              className="w-full p-3 text-sm border border-slate-300 rounded-md"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setRejectModalOpen(false)}
                className="px-4 py-2 text-xs border border-slate-300 rounded-md cursor-pointer"
              >
                انصراف
              </button>
              <button
                type="button"
                onClick={handleReject}
                className="px-4 py-2 text-xs font-semibold text-white bg-red-600 hover:bg-red-700 rounded-md cursor-pointer"
              >
                ثبت رد / بایگانی
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Final Live Dispatch Confirmation Modal */}
      {dispatchTarget && (
        <div className="fixed inset-0 bg-slate-900/50 z-50 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-xl w-full max-w-xl p-6 space-y-4 max-h-[88vh] overflow-y-auto">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900">تأیید نهایی ارسال زنده و آنلاین</h3>
              <button type="button" onClick={() => setDispatchTarget(null)}>
                <X className="w-4 h-4 text-slate-500" />
              </button>
            </div>

            <div className="p-3 bg-amber-50 border border-amber-300 rounded-lg text-xs font-semibold text-amber-900">
              توجه: این ارسال به‌صورت واقعی و آنلاین به کانال بله و/یا پنل پیامکی انجام می‌شود و قابل بازگشت نیست.
            </div>

            <div className="space-y-3 text-xs">
              <div>
                <span className="text-slate-500">اطلاعیه: </span>
                <span className="font-bold text-slate-900">
                  {dispatchTarget.symbol ? `${dispatchTarget.symbol} — ` : ''}
                  {dispatchTarget.title_fa}
                </span>
              </div>

              {dispatchTarget.send_to_bale && (
                <div className="p-3 bg-slate-50 border border-slate-200 rounded-md space-y-1">
                  <div className="font-bold text-slate-800">متن نهایی کانال بله:</div>
                  <div className="whitespace-pre-wrap text-slate-700 max-h-36 overflow-y-auto leading-6">
                    {dispatchTarget.final_bale_text_fa}
                  </div>
                </div>
              )}

              {dispatchTarget.send_to_sms && (
                <div className="p-3 bg-slate-50 border border-slate-200 rounded-md space-y-1">
                  <div className="font-bold text-slate-800">
                    متن نهایی پیامک (
                    {dispatchTarget.sms_audience_mode === 'panel_group'
                      ? `گروه پنل: ${dispatchTarget.sms_panel_group_label || dispatchTarget.sms_panel_group_id}`
                      : `${groupLabelFa(dispatchTarget.sms_target_group)} — ${dispatchTarget.resolved_sms_recipient_count} نفر`}
                    ):
                  </div>
                  <div className="whitespace-pre-wrap text-slate-700 max-h-36 overflow-y-auto leading-6">
                    {dispatchTarget.final_sms_text_fa}
                  </div>
                </div>
              )}
            </div>

            <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
              <button
                type="button"
                onClick={() => setDispatchTarget(null)}
                className="px-4 py-2 text-xs font-medium text-slate-700 border border-slate-300 rounded-md cursor-pointer"
              >
                انصراف
              </button>
              <button
                type="button"
                onClick={() => handleRealDispatch(dispatchTarget)}
                className="px-5 py-2 text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 rounded-md inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Send className="w-3.5 h-3.5" />
                اجرای ارسال واقعی
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
