import { useState, type FormEvent } from 'react';
import { Lock, ShieldCheck, AlertCircle, Building2 } from 'lucide-react';
import { apiRequest, setAuthToken } from '../lib/api';

interface LoginPageProps {
  needsSetup: boolean;
  onAuthenticated: (isDefaultPassword: boolean) => void;
}

export default function LoginPage({ needsSetup, onAuthenticated }: LoginPageProps) {
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);

    if (needsSetup) {
      if (password.length < 6) {
        setError('رمز عبور باید حداقل ۶ کاراکتر باشد.');
        return;
      }
      if (password !== confirmPassword) {
        setError('تکرار رمز عبور مطابقت ندارد.');
        return;
      }
    }

    setLoading(true);
    try {
      const endpoint = needsSetup ? '/auth/setup' : '/auth/login';
      const data = await apiRequest<{
        access_token: string;
        is_default_password: boolean;
      }>(endpoint, {
        method: 'POST',
        body: { password },
      });
      setAuthToken(data.access_token);
      onAuthenticated(Boolean(data.is_default_password));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در احراز هویت');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
      <div className="w-full max-w-md bg-white border border-slate-200 rounded-xl p-8">
        <div className="flex items-center gap-3 mb-6 pb-5 border-b border-slate-100">
          <div className="w-11 h-11 rounded-lg bg-[#0F2942] text-white flex items-center justify-center shrink-0">
            <Building2 className="w-6 h-6" />
          </div>
          <div>
            <h1 className="text-base font-bold text-slate-900 leading-snug">
              شرکت سرمایه‌گذاری توسعه خوزستان
            </h1>
            <p className="text-xs text-slate-500 mt-0.5">
              سامانه پایش کدال، خلاصه‌سازی هوشمند و اطلاع‌رسانی سهامداران
            </p>
          </div>
        </div>

        <div className="mb-6">
          <h2 className="text-lg font-bold text-slate-900">
            {needsSetup ? 'تنظیم اولیه رمز عبور مدیر' : 'ورود به پنل مدیریت'}
          </h2>
          <p className="text-sm text-slate-600 mt-1.5 leading-relaxed">
            {needsSetup
              ? 'برای راه‌اندازی امن سامانه، رمز عبور اختصاصی پنل مدیریت را انتخاب کنید. این رمز با الگوریتم bcrypt روی سرور ذخیره می‌شود.'
              : 'برای دسترسی به آرشیو کدال، میز کار تأیید و ارسال پیام، رمز عبور مدیریت را وارد کنید.'}
          </p>
        </div>

        {error && (
          <div className="mb-5 p-3.5 rounded-lg bg-red-50 border border-red-200 flex items-start gap-2.5 text-sm text-red-700">
            <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label htmlFor="admin-password" className="block text-sm font-medium text-slate-700 mb-1.5">
              {needsSetup ? 'رمز عبور جدید مدیر' : 'رمز عبور مدیریت'}
            </label>
            <div className="relative">
              <input
                id="admin-password"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
                autoFocus
                placeholder="حداقل ۶ کاراکتر"
                className="w-full pr-10 pl-3.5 py-2.5 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0F2942]/20 focus:border-[#0F2942]"
              />
              <Lock className="w-4 h-4 text-slate-400 absolute right-3.5 top-3" />
            </div>
          </div>

          {needsSetup && (
            <div>
              <label htmlFor="confirm-password" className="block text-sm font-medium text-slate-700 mb-1.5">
                تکرار رمز عبور
              </label>
              <div className="relative">
                <input
                  id="confirm-password"
                  type="password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  required
                  placeholder="تکرار رمز عبور جدید"
                  className="w-full pr-10 pl-3.5 py-2.5 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0F2942]/20 focus:border-[#0F2942]"
                />
                <ShieldCheck className="w-4 h-4 text-slate-400 absolute right-3.5 top-3" />
              </div>
            </div>
          )}

          <button
            type="submit"
            disabled={loading}
            className="w-full py-2.5 px-4 bg-[#0F2942] hover:bg-[#163a5c] disabled:opacity-60 text-white text-sm font-semibold rounded-lg transition-colors cursor-pointer"
          >
            {loading
              ? 'در حال بررسی...'
              : needsSetup
              ? 'ذخیره رمز عبور و ورود به سامانه'
              : 'ورود به سامانه'}
          </button>
        </form>

        <p className="mt-6 pt-4 border-t border-slate-100 text-xs text-slate-500 leading-relaxed">
          نشست کاربری با توکن امضاشده JWT محافظت می‌شود و کلیدهای امنیتی صرفاً در سمت سرور نگهداری می‌شوند.
        </p>
      </div>
    </div>
  );
}
