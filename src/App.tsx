import { useEffect, useState } from 'react';
import {
  LayoutDashboard,
  Radio,
  ClipboardCheck,
  Send,
  FileText,
  ListChecks,
  Users,
  Settings,
  LogOut,
  Building2,
  AlertTriangle,
  Menu,
  X,
} from 'lucide-react';
import { apiRequest, setAuthToken, setOnUnauthorized } from './lib/api';
import LoginPage from './pages/LoginPage';
import DashboardPage from './pages/DashboardPage';
import CodalPage from './pages/CodalPage';
import WorkbenchPage from './pages/WorkbenchPage';
import DeliveriesPage from './pages/DeliveriesPage';
import InternalAnnouncementsPage from './pages/InternalAnnouncementsPage';
import WatchlistPage from './pages/WatchlistPage';
import RecipientsPage from './pages/RecipientsPage';
import SettingsPage from './pages/SettingsPage';

type PageId =
  | 'dashboard'
  | 'codal'
  | 'workbench'
  | 'deliveries'
  | 'internal'
  | 'watchlist'
  | 'recipients'
  | 'settings';

export default function App() {
  const [bootLoading, setBootLoading] = useState(true);
  const [needsSetup, setNeedsSetup] = useState(false);
  const [authenticated, setAuthenticated] = useState(false);
  const [isDefaultPassword, setIsDefaultPassword] = useState(false);

  const [activePage, setActivePage] = useState<PageId>('dashboard');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [pendingReviewBadge, setPendingReviewBadge] = useState(0);
  const [workbenchTarget, setWorkbenchTarget] = useState<{
    sourceType: 'codal' | 'internal';
    sourceId: number;
  } | null>(null);

  useEffect(() => {
    setOnUnauthorized(() => {
      setAuthenticated(false);
    });

    apiRequest<{ needs_setup: boolean; is_default_password: boolean }>('/auth/status')
      .then((res) => {
        setNeedsSetup(res.needs_setup);
        setIsDefaultPassword(res.is_default_password);
      })
      .catch(() => {
        // ignore
      })
      .finally(() => setBootLoading(false));
  }, []);

  const refreshBadge = async () => {
    try {
      const items = await apiRequest<unknown[]>('/workbench/inbox');
      setPendingReviewBadge(Array.isArray(items) ? items.length : 0);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    if (authenticated) {
      void refreshBadge();
    }
  }, [authenticated]);

  const handleOpenWorkbench = (sourceType: 'codal' | 'internal', sourceId: number) => {
    setWorkbenchTarget({ sourceType, sourceId });
    setActivePage('workbench');
  };

  const handleLogout = () => {
    setAuthToken(null);
    setAuthenticated(false);
  };

  if (bootLoading) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center text-sm text-slate-500">
        در حال بارگذاری سامانه...
      </div>
    );
  }

  if (!authenticated) {
    return (
      <LoginPage
        needsSetup={needsSetup}
        onAuthenticated={(defaultPass) => {
          setNeedsSetup(false);
          setIsDefaultPassword(defaultPass);
          setAuthenticated(true);
        }}
      />
    );
  }

  const navItems: Array<{ id: PageId; label: string; icon: typeof LayoutDashboard; badge?: number }> = [
    { id: 'dashboard', label: 'داشبورد', icon: LayoutDashboard },
    { id: 'codal', label: 'اطلاعیه‌های کدال', icon: Radio },
    { id: 'workbench', label: 'میز کار تأیید و صف ارسال', icon: ClipboardCheck, badge: pendingReviewBadge },
    { id: 'deliveries', label: 'گزارش و لاگ ارسال‌ها', icon: Send },
    { id: 'internal', label: 'اطلاعیه‌های داخلی', icon: FileText },
    { id: 'watchlist', label: 'واچ‌لیست نمادها', icon: ListChecks },
    { id: 'recipients', label: 'مخاطبین و سهامداران', icon: Users },
    { id: 'settings', label: 'تنظیمات و بکاپ', icon: Settings },
  ];

  const currentNav = navItems.find((n) => n.id === activePage);

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex">
      {/* Desktop RTL Sidebar */}
      <aside className="hidden lg:flex lg:flex-col w-64 shrink-0 bg-[#0F2942] text-slate-100 border-l border-slate-800">
        <div className="px-5 py-5 border-b border-white/10 flex items-center gap-3">
          <div className="w-9 h-9 rounded-lg bg-white/10 flex items-center justify-center shrink-0">
            <Building2 className="w-5 h-5 text-white" />
          </div>
          <div className="min-w-0">
            <div className="text-sm font-bold text-white leading-snug truncate">
              توسعه خوزستان
            </div>
            <div className="text-[11px] text-slate-300 truncate">
              پایش کدال و اطلاع‌رسانی
            </div>
          </div>
        </div>

        <nav className="flex-1 p-3 space-y-1 overflow-y-auto">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = activePage === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActivePage(item.id)}
                className={`w-full flex items-center justify-between gap-2 px-3 py-2.5 rounded-md text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                  active
                    ? 'bg-white/15 text-white font-semibold'
                    : 'text-slate-300 hover:bg-white/8 hover:text-white'
                }`}
              >
                <span className="flex items-center gap-2.5 min-w-0">
                  <Icon className="w-4 h-4 shrink-0" />
                  <span className="truncate">{item.label}</span>
                </span>
                {item.badge !== undefined && item.badge > 0 && (
                  <span className="text-[11px] font-bold text-amber-300 tabular-nums">
                    {item.badge.toLocaleString('fa-IR')}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        <div className="p-3 border-t border-white/10">
          <button
            type="button"
            onClick={handleLogout}
            className="w-full flex items-center gap-2.5 px-3 py-2 rounded-md text-xs font-medium text-slate-300 hover:bg-white/10 hover:text-white transition-colors cursor-pointer"
          >
            <LogOut className="w-4 h-4" />
            خروج از پنل مدیریت
          </button>
        </div>
      </aside>

      {/* Mobile Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div className="w-64 bg-[#0F2942] text-white flex flex-col h-full">
            <div className="px-4 py-4 border-b border-white/10 flex items-center justify-between">
              <span className="text-sm font-bold">توسعه خوزستان</span>
              <button type="button" onClick={() => setMobileMenuOpen(false)}>
                <X className="w-5 h-5" />
              </button>
            </div>
            <nav className="flex-1 p-3 space-y-1">
              {navItems.map((item) => {
                const Icon = item.icon;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setActivePage(item.id);
                      setMobileMenuOpen(false);
                    }}
                    className={`w-full flex items-center justify-between px-3 py-2.5 rounded-md text-xs ${
                      activePage === item.id ? 'bg-white/15 font-semibold' : 'text-slate-300'
                    }`}
                  >
                    <span className="flex items-center gap-2.5">
                      <Icon className="w-4 h-4" />
                      {item.label}
                    </span>
                    {item.badge !== undefined && item.badge > 0 && (
                      <span className="text-amber-300 tabular-nums">{item.badge}</span>
                    )}
                  </button>
                );
              })}
            </nav>
          </div>
          <div className="flex-1 bg-slate-900/40" onClick={() => setMobileMenuOpen(false)} />
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col min-w-0">
        <header className="h-14 bg-white border-b border-slate-200 px-6 flex items-center justify-between gap-4 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden p-1.5 text-slate-600 hover:bg-slate-100 rounded"
              aria-label="منو"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="text-xs text-slate-500 truncate">
              <span>شرکت سرمایه‌گذاری توسعه خوزستان</span>
              <span className="mx-2 text-slate-300">/</span>
              <span className="font-semibold text-slate-900">{currentNav?.label}</span>
            </div>
          </div>

          <button
            type="button"
            onClick={handleLogout}
            className="text-xs font-medium text-slate-600 hover:text-slate-900 whitespace-nowrap shrink-0 cursor-pointer"
          >
            خروج
          </button>
        </header>

        {isDefaultPassword && (
          <div className="bg-amber-50 border-b border-amber-200 px-6 py-2.5 text-xs text-amber-900 flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
            <span>
              هشدار امنیتی: رمز عبور پیش‌فرض مدیر همچنان فعال است. پیش از استفاده عملیاتی، مقدار <code className="font-mono-num">ADMIN_PASSWORD</code> را تغییر دهید.
            </span>
          </div>
        )}

        <main className="flex-1 p-6 max-w-[1440px] w-full mx-auto">
          {activePage === 'dashboard' && (
            <DashboardPage
              onNavigate={(p) => setActivePage(p as PageId)}
              onRefreshBadge={refreshBadge}
            />
          )}
          {activePage === 'codal' && <CodalPage onOpenWorkbench={handleOpenWorkbench} />}
          {activePage === 'workbench' && (
            <WorkbenchPage
              initialTarget={workbenchTarget}
              onClearTarget={() => setWorkbenchTarget(null)}
              onNavigate={(p) => setActivePage(p as PageId)}
              onRefreshBadge={refreshBadge}
            />
          )}
          {activePage === 'deliveries' && <DeliveriesPage />}
          {activePage === 'internal' && (
            <InternalAnnouncementsPage onOpenWorkbench={handleOpenWorkbench} />
          )}
          {activePage === 'watchlist' && <WatchlistPage />}
          {activePage === 'recipients' && <RecipientsPage />}
          {activePage === 'settings' && <SettingsPage />}
        </main>
      </div>
    </div>
  );
}
