import { useEffect, useState, type FormEvent } from 'react';
import {
  Save,
  Database,
  Archive,
  Download,
  Sparkles,
  Send,
  MessageSquare,
  Plus,
  Trash2,
  CheckCircle2,
  AlertCircle,
  Globe,
} from 'lucide-react';
import { apiRequest, downloadAuthenticatedFile, formatBytesFa } from '../lib/api';

interface SettingItem {
  key: string;
  value: string;
  is_secret: boolean;
  is_configured: boolean;
}

interface BackupEntry {
  filename: string;
  type: 'sqlite' | 'full_zip';
  size_bytes: number;
  created_at_jalali: string;
}

interface SmsPanelGroup {
  id: number;
  name_fa: string;
  panel_group_id: string;
  description: string | null;
}

interface CodalNetworkInfo {
  execution_environment: 'liara_cloud' | 'cloud_sandbox' | 'local_server';
  env_proxy_configured: boolean;
  env_proxy_masked: string | null;
  effective_proxy_source: 'override' | 'settings' | 'env' | 'none';
  effective_proxy_masked: string | null;
  timeout_ms: number;
}

interface CodalDiagnosticResult {
  ok: boolean;
  diagnostic_code?: string;
  category: string;
  category_label_fa: string;
  http_status: number | null;
  latency_ms: number;
  dns_resolved_ips: string[];
  dns_ms: number | null;
  proxy_used: string | null;
  proxy_source: string;
  sanitized_headers: Record<string, string>;
  response_snippet: string | null;
  summary_fa: string;
  root_cause_hint_fa: string;
}

export default function SettingsPage() {
  const [form, setForm] = useState<Record<string, string>>({
    ai_model: 'gemini-helium',
    bale_bot_token: '',
    bale_channel_id: '',
    sms_provider: 'kavenegar',
    sms_api_key: '',
    sms_username: '',
    sms_password: '',
    sms_sender_number: '',
    sms_api_url: '',
    sms_group_api_url: '',
    sms_custom_config_json: '',
    codal_proxy_url: '',
    codal_timeout_ms: '20000',
  });
  const [aiServerKeyConfigured, setAiServerKeyConfigured] = useState(false);
  const [codalNetwork, setCodalNetwork] = useState<CodalNetworkInfo | null>(null);
  const [codalCache, setCodalCache] = useState({ bytes: 0, file_count: 0 });
  const [backups, setBackups] = useState<BackupEntry[]>([]);
  const [panelGroups, setPanelGroups] = useState<SmsPanelGroup[]>([]);
  const [newGroupName, setNewGroupName] = useState('');
  const [newGroupId, setNewGroupId] = useState('');

  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ ok: boolean; msg: string } | null>(null);

  // Live tests
  const [codalTesting, setCodalTesting] = useState(false);
  const [codalTestResult, setCodalTestResult] = useState<CodalDiagnosticResult | null>(null);

  const [aiTesting, setAiTesting] = useState(false);
  const [aiTestResult, setAiTestResult] = useState<{ ok: boolean; text: string } | null>(null);

  const [baleTesting, setBaleTesting] = useState(false);
  const [baleTestResult, setBaleTestResult] = useState<{ ok: boolean; text: string } | null>(null);

  const [testSmsPhone, setTestSmsPhone] = useState('');
  const [smsTesting, setSmsTesting] = useState(false);
  const [smsTestResult, setSmsTestResult] = useState<{ ok: boolean; text: string } | null>(null);

  const [creatingBackup, setCreatingBackup] = useState<'sqlite' | 'zip' | null>(null);

  const loadAll = async () => {
    try {
      const [settingsRes, backupsRes, groupsRes] = await Promise.all([
        apiRequest<{
          settings: SettingItem[];
          ai_server_key_configured: boolean;
          codal_cache: { bytes: number; file_count: number };
          codal_network?: CodalNetworkInfo;
        }>('/settings'),
        apiRequest<{ backups: BackupEntry[]; codal_cache: { bytes: number; file_count: number } }>(
          '/backups'
        ),
        apiRequest<SmsPanelGroup[]>('/settings/sms-panel-groups'),
      ]);

      const next: Record<string, string> = { ...form };
      for (const s of settingsRes.settings) {
        next[s.key] = s.value;
      }
      setForm(next);
      setAiServerKeyConfigured(settingsRes.ai_server_key_configured);
      if (settingsRes.codal_network) {
        setCodalNetwork(settingsRes.codal_network);
      }
      setCodalCache(backupsRes.codal_cache);
      setBackups(backupsRes.backups);
      setPanelGroups(groupsRes);
    } catch (err) {
      setFeedback({
        ok: false,
        msg: err instanceof Error ? err.message : 'خطا در بارگذاری تنظیمات',
      });
    }
  };

  useEffect(() => {
    void loadAll();
  }, []);

  const handleSaveSettings = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setFeedback(null);
    try {
      const res = await apiRequest<{ settings: SettingItem[]; codal_network?: CodalNetworkInfo }>(
        '/settings',
        {
          method: 'PUT',
          body: { updates: form },
        }
      );
      const next: Record<string, string> = { ...form };
      for (const s of res.settings) {
        next[s.key] = s.value;
      }
      setForm(next);
      if (res.codal_network) {
        setCodalNetwork(res.codal_network);
      }
      setFeedback({ ok: true, msg: 'تنظیمات با موفقیت در پایگاه داده ذخیره شد.' });
    } catch (err) {
      setFeedback({
        ok: false,
        msg: err instanceof Error ? err.message : 'خطا در ذخیره تنظیمات',
      });
    } finally {
      setSaving(false);
    }
  };

  const handleTestCodal = async () => {
    setCodalTesting(true);
    setCodalTestResult(null);
    try {
      const overrideProxy =
        form.codal_proxy_url && !form.codal_proxy_url.includes('•')
          ? form.codal_proxy_url.trim()
          : undefined;
      const res = await apiRequest<CodalDiagnosticResult>('/codal/test-connection', {
        method: 'POST',
        body: {
          override_proxy_url: overrideProxy,
          timeout_ms: Number(form.codal_timeout_ms || 20000),
        },
      });
      setCodalTestResult(res);
    } catch (err) {
      setFeedback({
        ok: false,
        msg: err instanceof Error ? err.message : 'خطا در اجرای تست اتصال کدال',
      });
    } finally {
      setCodalTesting(false);
    }
  };

  const handleTestAi = async () => {
    setAiTesting(true);
    setAiTestResult(null);
    try {
      const res = await apiRequest<{
        ok: boolean;
        model_name: string;
        latency_ms: number;
        error_fa: string | null;
      }>('/ai/test-connection', { method: 'POST' });
      setAiTestResult({
        ok: res.ok,
        text: res.ok
          ? `اتصال موفق با مدل ${res.model_name} (زمان پاسخ: ${res.latency_ms} میلی‌ثانیه)`
          : res.error_fa || 'خطا در اتصال به هوش مصنوعی',
      });
    } catch (err) {
      setAiTestResult({ ok: false, text: err instanceof Error ? err.message : 'خطا' });
    } finally {
      setAiTesting(false);
    }
  };

  const handleTestBale = async (sendMessage: boolean) => {
    setBaleTesting(true);
    setBaleTestResult(null);
    try {
      const res = await apiRequest<{
        ok: boolean;
        bot_username?: string | null;
        channel_title?: string | null;
        message_ids?: string[];
        error_fa?: string | null;
      }>('/dispatch/test-bale', {
        method: 'POST',
        body: { send_message: sendMessage },
      });
      if (sendMessage) {
        setBaleTestResult({
          ok: res.ok,
          text: res.ok
            ? `پیام تست زنده با موفقیت در کانال بله منتشر شد (شناسه پیام: ${(res.message_ids || []).join(', ')})`
            : res.error_fa || 'خطا در ارسال پیام تست به کانال بله',
        });
      } else {
        setBaleTestResult({
          ok: res.ok,
          text: res.ok
            ? `اتصال برقرار است · ربات: ${res.bot_username || 'تأیید شد'} · کانال: ${res.channel_title || ''}`
            : res.error_fa || 'خطا در بررسی ربات و کانال بله',
        });
      }
    } catch (err) {
      setBaleTestResult({ ok: false, text: err instanceof Error ? err.message : 'خطا' });
    } finally {
      setBaleTesting(false);
    }
  };

  const handleTestSms = async () => {
    if (!testSmsPhone.trim()) return;
    setSmsTesting(true);
    setSmsTestResult(null);
    try {
      const res = await apiRequest<{
        ok: boolean;
        provider: string;
        provider_message_ids: string[];
        error_message_fa: string | null;
      }>('/dispatch/test-sms', {
        method: 'POST',
        body: { phone: testSmsPhone.trim() },
      });
      setSmsTestResult({
        ok: res.ok,
        text: res.ok
          ? `پیامک تست واقعی از طریق ${res.provider} ارسال شد.`
          : res.error_message_fa || 'ارسال پیامک تست ناموفق بود.',
      });
    } catch (err) {
      setSmsTestResult({ ok: false, text: err instanceof Error ? err.message : 'خطا' });
    } finally {
      setSmsTesting(false);
    }
  };

  const handleCreateBackup = async (type: 'sqlite' | 'zip') => {
    setCreatingBackup(type);
    setFeedback(null);
    try {
      const endpoint = type === 'zip' ? '/backups/full-zip' : '/backups';
      await apiRequest(endpoint, { method: 'POST' });
      await loadAll();
      setFeedback({
        ok: true,
        msg:
          type === 'zip'
            ? 'بکاپ کامل قابل حمل (ZIP شامل دیتابیس پاک‌سازی‌شده و فایل‌های کدال) ایجاد شد.'
            : 'بکاپ آنلاین پایگاه داده SQLite با موفقیت ایجاد شد.',
      });
    } catch (err) {
      setFeedback({ ok: false, msg: err instanceof Error ? err.message : 'خطا در ساخت بکاپ' });
    } finally {
      setCreatingBackup(null);
    }
  };

  const handleAddPanelGroup = async (e: FormEvent) => {
    e.preventDefault();
    if (!newGroupName.trim() || !newGroupId.trim()) return;
    try {
      await apiRequest('/settings/sms-panel-groups', {
        method: 'POST',
        body: { name_fa: newGroupName.trim(), panel_group_id: newGroupId.trim() },
      });
      setNewGroupName('');
      setNewGroupId('');
      void loadAll();
    } catch (err) {
      setFeedback({ ok: false, msg: err instanceof Error ? err.message : 'خطا در افزودن گروه' });
    }
  };

  const handleDeletePanelGroup = async (id: number) => {
    try {
      await apiRequest(`/settings/sms-panel-groups/${id}`, { method: 'DELETE' });
      void loadAll();
    } catch {
      // ignore
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-bold text-slate-900">تنظیمات اتصالات و بکاپ محلی</h1>
        <p className="text-sm text-slate-500 mt-1">
          پیکربندی موتور هوش مصنوعی، ربات کانال بله، وب‌سرویس پنل پیامکی و پشتیبان‌گیری آنلاین پایگاه داده
        </p>
      </div>

      {feedback && (
        <div
          className={`p-3.5 rounded-lg border text-sm flex items-center gap-2 ${
            feedback.ok
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-red-50 border-red-200 text-red-700'
          }`}
        >
          {feedback.ok ? <CheckCircle2 className="w-4 h-4" /> : <AlertCircle className="w-4 h-4" />}
          <span>{feedback.msg}</span>
        </div>
      )}

      <form onSubmit={handleSaveSettings} className="space-y-6">
        {/* Codal Network & Proxy Card */}
        <div className="bg-white border border-slate-200 rounded-lg p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-100">
            <div className="flex items-center gap-2">
              <Globe className="w-4 h-4 text-[#0F2942]" />
              <h2 className="text-sm font-bold text-slate-900">اتصال به سامانه کدال و پروکسی شبکه</h2>
            </div>
            {codalNetwork && (
              <span className="text-xs text-slate-600">
                محیط اجرا:{' '}
                <strong className="text-slate-900">
                  {codalNetwork.execution_environment === 'liara_cloud'
                    ? 'سرور ابری لیارا (Liara)'
                    : codalNetwork.execution_environment === 'cloud_sandbox'
                    ? 'سرور ابری (نیازمند پروکسی ایرانی یا اجرای محلی)'
                    : 'سرور محلی'}
                </strong>
                {codalNetwork.effective_proxy_masked && (
                  <>
                    {' '}· پروکسی فعال:{' '}
                    <span className="font-mono-num text-emerald-700">
                      {codalNetwork.effective_proxy_masked}
                    </span>
                  </>
                )}
              </span>
            )}
          </div>

          <p className="text-xs text-slate-600 leading-relaxed">
            سامانه کدال (<span className="font-mono-num">search.codal.ir</span>) دسترسی مستقیم از آی‌پی‌های
            خارج از ایران را محدود یا بدون پاسخ مسدود می‌کند. در محیط محلی با اینترنت ایران نیازی به پروکسی
            نیست؛ اما در سرورهای ابری یا شبکه دارای محدودیت، می‌توانید نشانی پروکسی{' '}
            <span className="font-mono-num">HTTP / HTTPS / SOCKS5</span> با آی‌پی ایران را اینجا یا از طریق
            متغیر محیطی <span className="font-mono-num">CODAL_PROXY_URL</span> تنظیم کنید.
          </p>

          <div className="grid grid-cols-1 md:grid-cols-12 gap-4 items-end">
            <div className="md:col-span-6">
              <label className="block text-xs font-medium text-slate-700 mb-1">
                نشانی پروکسی کدال (اختیاری — محرمانه / ماسک‌شده)
              </label>
              <input
                type="password"
                value={form.codal_proxy_url}
                onChange={(e) => setForm({ ...form, codal_proxy_url: e.target.value })}
                placeholder="socks5://127.0.0.1:1080 یا http://user:pass@proxy.ir:8080"
                className="w-full px-3 py-2 text-sm font-mono-num border border-slate-300 rounded-md"
                dir="ltr"
              />
            </div>
            <div className="md:col-span-3">
              <label className="block text-xs font-medium text-slate-700 mb-1">
                مهلت زمانی درخواست (میلی‌ثانیه)
              </label>
              <input
                type="number"
                min={5000}
                max={60000}
                step={1000}
                value={form.codal_timeout_ms}
                onChange={(e) => setForm({ ...form, codal_timeout_ms: e.target.value })}
                className="w-full px-3 py-2 text-sm font-mono-num border border-slate-300 rounded-md"
              />
            </div>
            <div className="md:col-span-3">
              <button
                type="button"
                disabled={codalTesting}
                onClick={handleTestCodal}
                className="w-full px-4 py-2 text-xs font-semibold text-[#0F2942] bg-slate-100 hover:bg-slate-200 disabled:opacity-60 rounded-md cursor-pointer whitespace-nowrap"
              >
                {codalTesting ? 'در حال تست اتصال...' : 'تست اتصال کدال'}
              </button>
            </div>
          </div>

          {codalNetwork?.env_proxy_configured && (
            <div className="text-[11px] text-slate-600">
              متغیر محیطی <span className="font-mono-num">CODAL_PROXY_URL</span> روی سرور تنظیم شده است (
              <span className="font-mono-num">{codalNetwork.env_proxy_masked}</span>) و در صورت خالی بودن فیلد
              بالا به صورت خودکار استفاده می‌شود.
            </div>
          )}

          {codalTestResult && (
            <div
              className={`p-3.5 rounded-md text-xs space-y-2 border ${
                codalTestResult.ok
                  ? 'bg-emerald-50 text-emerald-900 border-emerald-200'
                  : 'bg-amber-50 text-amber-950 border-amber-300'
              }`}
            >
              <div className="font-bold">
                {codalTestResult.category_label_fa}
                {codalTestResult.diagnostic_code ? ` [${codalTestResult.diagnostic_code}]` : ''}
                {codalTestResult.http_status ? ` (HTTP ${codalTestResult.http_status})` : ''} ·{' '}
                <span className="font-mono-num">{codalTestResult.latency_ms} ms</span>
              </div>
              <div>{codalTestResult.summary_fa}</div>
              <div className="bg-white/80 border border-slate-200 rounded px-2.5 py-1.5 text-slate-800">
                <span className="font-semibold">علت و راهکار: </span>
                {codalTestResult.root_cause_hint_fa}
              </div>
              {codalTestResult.dns_resolved_ips.length > 0 && (
                <div className="text-[11px] text-slate-600 font-mono-num" dir="ltr">
                  DNS: {codalTestResult.dns_resolved_ips.join(', ')} ({codalTestResult.dns_ms ?? 0}ms)
                  {codalTestResult.proxy_used ? ` | Proxy: ${codalTestResult.proxy_used}` : ' | Direct'}
                </div>
              )}
            </div>
          )}
        </div>

        {/* AI Engine Card */}
        <div className="bg-white border border-slate-200 rounded-lg p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-100">
            <div className="flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-[#0F2942]" />
              <h2 className="text-sm font-bold text-slate-900">موتور خلاصه‌سازی هوش مصنوعی (Gemini)</h2>
            </div>
            <span
              className={`text-xs font-semibold ${
                aiServerKeyConfigured ? 'text-emerald-700' : 'text-amber-700'
              }`}
            >
              {aiServerKeyConfigured
                ? 'کلید سرور (GEMINI_API_KEY) متصل است'
                : 'کلید GEMINI_API_KEY در تنظیمات Secrets سرور یافت نشد'}
            </span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-12 gap-4 items-end">
            <div className="md:col-span-6">
              <label className="block text-xs font-medium text-slate-700 mb-1">مدل هوش مصنوعی</label>
              <select
                value={form.ai_model}
                onChange={(e) => setForm({ ...form, ai_model: e.target.value })}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
              >
                <option value="gemini-helium">gemini-helium (توصیه‌شده — سریع و دقیق)</option>
                <option value="gemini-3.5-flash-lite">gemini-3.5-flash-lite (سبک و پرسرعت)</option>
                <option value="gemini-2.5-flash">gemini-2.5-flash</option>
              </select>
            </div>
            <div className="md:col-span-6 flex items-center gap-2">
              <button
                type="button"
                disabled={aiTesting}
                onClick={handleTestAi}
                className="px-4 py-2 text-xs font-semibold text-[#0F2942] bg-slate-100 hover:bg-slate-200 rounded-md cursor-pointer"
              >
                {aiTesting ? 'در حال تست اتصال...' : 'تست اتصال هوش مصنوعی'}
              </button>
            </div>
          </div>

          {aiTestResult && (
            <div
              className={`p-3 rounded-md text-xs ${
                aiTestResult.ok
                  ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                  : 'bg-red-50 text-red-700 border border-red-200'
              }`}
            >
              {aiTestResult.text}
            </div>
          )}
        </div>

        {/* Bale Bot API Card */}
        <div className="bg-white border border-slate-200 rounded-lg p-6 space-y-4">
          <div className="flex items-center gap-2 pb-3 border-b border-slate-100">
            <Send className="w-4 h-4 text-[#0F2942]" />
            <h2 className="text-sm font-bold text-slate-900">تنظیمات کانال بله (Bale Bot API)</h2>
          </div>
          <p className="text-xs text-slate-600 leading-relaxed">
            پس از ساخت ربات در <span className="font-mono-num">@BotFather</span> بله، حتماً ربات را به عنوان{' '}
            <strong className="text-slate-900">مدیر (Admin)</strong> با مجوز انتشار پیام به کانال بله اضافه کنید.
          </p>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                توکن ربات بله (محرمانه / ماسک‌شده)
              </label>
              <input
                type="password"
                value={form.bale_bot_token}
                onChange={(e) => setForm({ ...form, bale_bot_token: e.target.value })}
                placeholder="123456789:XXXXXXXX..."
                className="w-full px-3 py-2 text-sm font-mono-num border border-slate-300 rounded-md"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                شناسه کانال بله (@channel یا chat_id عددی)
              </label>
              <input
                type="text"
                value={form.bale_channel_id}
                onChange={(e) => setForm({ ...form, bale_channel_id: e.target.value })}
                placeholder="@khuzestan_dev_news"
                className="w-full px-3 py-2 text-sm font-mono-num border border-slate-300 rounded-md"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              disabled={baleTesting}
              onClick={() => handleTestBale(false)}
              className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 cursor-pointer"
            >
              تست اتصال ربات و کانال
            </button>
            <button
              type="button"
              disabled={baleTesting}
              onClick={() => handleTestBale(true)}
              className="px-3.5 py-2 text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 rounded-md cursor-pointer"
            >
              ارسال پیام تست واقعی به کانال
            </button>
          </div>

          {baleTestResult && (
            <div
              className={`p-3 rounded-md text-xs ${
                baleTestResult.ok
                  ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                  : 'bg-red-50 text-red-700 border border-red-200'
              }`}
            >
              {baleTestResult.text}
            </div>
          )}
        </div>

        {/* SMS Panel API Card */}
        <div className="bg-white border border-slate-200 rounded-lg p-6 space-y-4">
          <div className="flex items-center gap-2 pb-3 border-b border-slate-100">
            <MessageSquare className="w-4 h-4 text-[#0F2942]" />
            <h2 className="text-sm font-bold text-slate-900">تنظیمات پنل پیامکی (SMS Panel API)</h2>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">سرویس‌دهنده پیامک</label>
              <select
                value={form.sms_provider}
                onChange={(e) => setForm({ ...form, sms_provider: e.target.value })}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
              >
                <option value="kavenegar">کاوه‌نگار (Kavenegar)</option>
                <option value="sms_ir">SMS.ir</option>
                <option value="melipayamak">ملی‌پیامک (Melipayamak)</option>
                <option value="ippanel">فراز اس‌ام‌اس / IPPanel</option>
                <option value="custom_rest">وب‌سرویس اختصاصی REST</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">شماره خط ارسال‌کننده</label>
              <input
                type="text"
                value={form.sms_sender_number}
                onChange={(e) => setForm({ ...form, sms_sender_number: e.target.value })}
                placeholder="3000xxxx یا 5000xxxx"
                className="w-full px-3 py-2 text-sm font-mono-num border border-slate-300 rounded-md"
              />
            </div>

            {form.sms_provider !== 'melipayamak' && (
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  کلید API پنل پیامکی (محرمانه)
                </label>
                <input
                  type="password"
                  value={form.sms_api_key}
                  onChange={(e) => setForm({ ...form, sms_api_key: e.target.value })}
                  className="w-full px-3 py-2 text-sm font-mono-num border border-slate-300 rounded-md"
                />
              </div>
            )}

            {form.sms_provider === 'melipayamak' && (
              <>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">نام کاربری ملی‌پیامک</label>
                  <input
                    type="text"
                    value={form.sms_username}
                    onChange={(e) => setForm({ ...form, sms_username: e.target.value })}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">رمز عبور ملی‌پیامک</label>
                  <input
                    type="password"
                    value={form.sms_password}
                    onChange={(e) => setForm({ ...form, sms_password: e.target.value })}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
                  />
                </div>
              </>
            )}
          </div>

          {(form.sms_provider === 'ippanel' || form.sms_provider === 'custom_rest') && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">آدرس وب‌سرویس ارسال (API URL)</label>
                <input
                  type="url"
                  value={form.sms_api_url}
                  onChange={(e) => setForm({ ...form, sms_api_url: e.target.value })}
                  placeholder="https://..."
                  className="w-full px-3 py-2 text-sm font-mono-num border border-slate-300 rounded-md"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  آدرس ارسال به گروه دفترچه تلفن (اختیاری)
                </label>
                <input
                  type="url"
                  value={form.sms_group_api_url}
                  onChange={(e) => setForm({ ...form, sms_group_api_url: e.target.value })}
                  placeholder="https://..."
                  className="w-full px-3 py-2 text-sm font-mono-num border border-slate-300 rounded-md"
                />
              </div>
            </div>
          )}

          {form.sms_provider === 'custom_rest' && (
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                نگاشت فیلدهای وب‌سرویس اختصاصی (JSON)
              </label>
              <textarea
                rows={3}
                value={form.sms_custom_config_json}
                onChange={(e) => setForm({ ...form, sms_custom_config_json: e.target.value })}
                placeholder='{"method":"POST","auth_mode":"header","auth_field":"x-api-key","sender_field":"sender","recipients_field":"recipients","recipients_format":"array","message_field":"message"}'
                className="w-full p-2.5 text-xs font-mono-num border border-slate-300 rounded-md"
                dir="ltr"
              />
            </div>
          )}

          {/* Inline Real Test SMS Box */}
          <div className="pt-3 border-t border-slate-100 flex flex-wrap items-end gap-2.5">
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">
                تست زنده ارسال پیامک (شماره موبایل مدیر)
              </label>
              <input
                type="text"
                value={testSmsPhone}
                onChange={(e) => setTestSmsPhone(e.target.value)}
                placeholder="09123456789"
                className="w-52 px-3 py-2 text-xs font-mono-num border border-slate-300 rounded-md"
              />
            </div>
            <button
              type="button"
              disabled={smsTesting || !testSmsPhone.trim()}
              onClick={handleTestSms}
              className="px-4 py-2 text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50 rounded-md cursor-pointer"
            >
              {smsTesting ? 'در حال ارسال...' : 'ارسال پیامک تست واقعی'}
            </button>
          </div>

          {smsTestResult && (
            <div
              className={`p-3 rounded-md text-xs ${
                smsTestResult.ok
                  ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                  : 'bg-red-50 text-red-700 border border-red-200'
              }`}
            >
              {smsTestResult.text}
            </div>
          )}
        </div>

        <div className="flex justify-end">
          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center gap-2 px-6 py-2.5 bg-[#0F2942] hover:bg-[#163a5c] text-white text-xs font-semibold rounded-md cursor-pointer"
          >
            <Save className="w-4 h-4" />
            {saving ? 'در حال ذخیره...' : 'ذخیره تمام تنظیمات'}
          </button>
        </div>
      </form>

      {/* External SMS Panel Phonebook Groups */}
      <div className="bg-white border border-slate-200 rounded-lg p-6 space-y-4">
        <h2 className="text-sm font-bold text-slate-900">گروه‌های دفترچه تلفن پنل پیامکی</h2>
        <form onSubmit={handleAddPanelGroup} className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
          <div className="md:col-span-5">
            <label className="block text-xs font-medium text-slate-600 mb-1">عنوان فارسی گروه</label>
            <input
              type="text"
              value={newGroupName}
              onChange={(e) => setNewGroupName(e.target.value)}
              placeholder="مثلاً: گروه سهامداران (پنل پیامکی)"
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
            />
          </div>
          <div className="md:col-span-4">
            <label className="block text-xs font-medium text-slate-600 mb-1">شناسه گروه در پنل (Group ID)</label>
            <input
              type="text"
              value={newGroupId}
              onChange={(e) => setNewGroupId(e.target.value)}
              placeholder="مثلاً: 14502"
              className="w-full px-3 py-2 text-sm font-mono-num border border-slate-300 rounded-md"
            />
          </div>
          <div className="md:col-span-3">
            <button
              type="submit"
              className="w-full py-2 px-4 bg-slate-800 hover:bg-slate-900 text-white text-xs font-semibold rounded-md inline-flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              افزودن گروه پنل
            </button>
          </div>
        </form>

        {panelGroups.length > 0 && (
          <div className="divide-y divide-slate-100 border-t border-slate-100 pt-2">
            {panelGroups.map((pg) => (
              <div key={pg.id} className="py-2.5 flex items-center justify-between text-xs">
                <div>
                  <span className="font-semibold text-slate-900">{pg.name_fa}</span>
                  <span className="text-slate-400 mx-2">·</span>
                  <span className="font-mono-num text-slate-600">شناسه: {pg.panel_group_id}</span>
                </div>
                <button
                  type="button"
                  onClick={() => handleDeletePanelGroup(pg.id)}
                  className="text-red-600 hover:text-red-800 p-1 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Local Backup System */}
      <div className="bg-white border border-slate-200 rounded-lg p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-4 pb-3 border-b border-slate-100">
          <div>
            <h2 className="text-sm font-bold text-slate-900">سیستم پشتیبان‌گیری محلی (Local Backup)</h2>
            <p className="text-xs text-slate-500 mt-1 tabular-nums">
              فضای فایل‌های کش‌شده کدال: {formatBytesFa(codalCache.bytes)} ({codalCache.file_count} فایل)
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={creatingBackup !== null}
              onClick={() => handleCreateBackup('sqlite')}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 cursor-pointer"
            >
              <Database className="w-3.5 h-3.5" />
              {creatingBackup === 'sqlite' ? 'در حال ساخت بکاپ...' : 'بکاپ فوری SQLite'}
            </button>
            <button
              type="button"
              disabled={creatingBackup !== null}
              onClick={() => handleCreateBackup('zip')}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-[#0F2942] hover:bg-[#163a5c] rounded-md cursor-pointer"
            >
              <Archive className="w-3.5 h-3.5" />
              {creatingBackup === 'zip'
                ? 'در حال بسته‌بندی ZIP...'
                : 'ساخت بکاپ کامل قابل حمل (ZIP)'}
            </button>
          </div>
        </div>

        {backups.length === 0 ? (
          <p className="text-xs text-slate-500 py-4 text-center">
            هنوز فایل پشتیبانی ایجاد نشده است.
          </p>
        ) : (
          <div className="divide-y divide-slate-100 text-xs">
            {backups.map((b) => (
              <div key={b.filename} className="py-3 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="font-mono-num font-semibold text-slate-900">{b.filename}</div>
                  <div className="text-slate-500 mt-0.5 tabular-nums">
                    {b.type === 'full_zip' ? 'بکاپ کامل ZIP (بدون کلیدهای محرمانه)' : 'بکاپ آنلاین SQLite'} ·{' '}
                    {formatBytesFa(b.size_bytes)} · {b.created_at_jalali}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    void downloadAuthenticatedFile(`/backups/${encodeURIComponent(b.filename)}/download`, b.filename)
                  }
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#0F2942] border border-slate-300 rounded hover:bg-slate-50 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  دانلود
                </button>
              </div>
            ))}
          </div>
        )}

        <div className="pt-3 border-t border-slate-100 text-xs text-slate-600 leading-relaxed">
          <strong>راهنمای تغییر رمز عبور مدیریت:</strong> برای تنظیم یا تغییر رمز عبور پنل مدیریت از طریق متغیرهای محیطی، مقدار <code className="font-mono-num bg-slate-100 px-1.5 py-0.5 rounded">ADMIN_PASSWORD</code> را در تنظیمات Secrets سرور یا فایل <code className="font-mono-num bg-slate-100 px-1.5 py-0.5 rounded">.env</code> تعریف کرده و سرویس را راه‌اندازی مجدد کنید.
        </div>
      </div>
    </div>
  );
}
