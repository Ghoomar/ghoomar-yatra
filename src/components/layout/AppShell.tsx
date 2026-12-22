'use client';

import React, { useState, createContext, useContext, useEffect, useCallback } from 'react';
import Image from 'next/image';
import { usePathname, useRouter } from 'next/navigation';
import { Sidebar } from '@/components/navigation/Sidebar';
import { RoleName } from '@/lib/types/database';
import { ServiceWorkerRegister } from '@/components/pwa/ServiceWorkerRegister';
import { getDeviceEnrollment } from '@/lib/gate/offline-store';
import { createClient } from '@/lib/supabase/client';
import { hasPermission as evaluatePermission, getRequiredPermissionForPath } from '@/lib/rbac';
import { ShieldAlert, RefreshCw, ArrowLeft, Menu } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { I18nProvider, useI18n } from '@/lib/i18n/context';
import { useUserTelemetry } from '@/lib/telemetry/useUserTelemetry';
import { CommandPalette } from '@/components/navigation/CommandPalette';

interface RoleContextType {
  role: RoleName;
  actualRole: RoleName;
  user: any | null;
  profile: any | null;
  permissions: string[];
  hasPermission: (code: string) => boolean;
  loading: boolean;
  setRole: (role: RoleName) => void;
  signOut: () => Promise<void>;
}

const RoleContext = createContext<RoleContextType>({
  role: 'Viewer',
  actualRole: 'Viewer',
  user: null,
  profile: null,
  permissions: [],
  hasPermission: () => false,
  loading: true,
  setRole: () => {},
  signOut: async () => {},
});

export const useAppRole = () => useContext(RoleContext);

export function AppShell({ children }: { children: React.ReactNode }) {
  const supabase = createClient();
  const pathname = usePathname();
  const router = useRouter();

  const [loading, setLoading] = useState(true);
  const [user, setUser] = useState<any | null>(null);
  const [profile, setProfile] = useState<any | null>(null);
  const [actualRole, setActualRole] = useState<RoleName>('Viewer');
  const [activeRole, setActiveRole] = useState<RoleName>('Viewer');
  const [permissions, setPermissions] = useState<string[]>([]);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [offlineGateMode, setOfflineGateMode] = useState(false);
  const [gateTelemetryUser, setGateTelemetryUser] = useState<any | null>(null);

  // Mount lightweight user telemetry & usage tracking (zero-blocking, offline-safe, silent for Gate Staff)
  useUserTelemetry(user || gateTelemetryUser, offlineGateMode && !gateTelemetryUser);

  // Gesture state refs
  const touchStartX = React.useRef<number | null>(null);
  const touchStartY = React.useRef<number | null>(null);
  const isEdgeSwipe = React.useRef<boolean>(false);
  const isCloseSwipe = React.useRef<boolean>(false);

  const fetchRolePermissions = useCallback(async (roleId: string): Promise<string[]> => {
    try {
      const { data, error } = await supabase
        .from('role_permissions')
        .select('permissions(code)')
        .eq('role_id', roleId);

      if (error || !data) return [];
      return data
        .map((row: any) => row.permissions?.code)
        .filter(Boolean);
    } catch {
      return [];
    }
  }, [supabase]);

  const handleSignOut = useCallback(async (reason: string = 'USER_INITIATED') => {
    console.info(`[AppShell] Initiating sign out. Reason: ${reason}`);
    if (user?.id) {
      try {
        fetch('/api/auth/record-event', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            user_id: user.id,
            identifier: user.email || 'unknown',
            event_type: 'logout',
            status: 'success',
            metadata: { reason },
          }),
          keepalive: true,
        }).catch(() => {});
      } catch {}
    }
    try {
      await supabase.auth.signOut();
    } catch (err) {
      console.warn('[AppShell] supabase.auth.signOut error:', err);
    }
    try {
      localStorage.removeItem('ghoomar_active_role');
      sessionStorage.clear();
    } catch {}
    window.location.replace('/login');
  }, [supabase]);

  // Global Auth Session & Profile Bootstrap
  useEffect(() => {
    let isMounted = true;

    async function checkAuthSession() {
      // 1. If on login page, skip blocking checks
      if (pathname === '/login') {
        if (isMounted) setLoading(false);
        return;
      }

      // 2. Offline Gate Counter check
      if (pathname === '/operations/gate') {
        try {
          const enrollment = await getDeviceEnrollment();
          if (enrollment && enrollment.status === 'active') {
            if (isMounted) {
              setOfflineGateMode(true);
              setActualRole('Gate Staff');
              setActiveRole('Gate Staff');
              setPermissions(['operations.gate']);
              setLoading(false);
            }
            // Non-blocking online session lookup strictly so background usage tracking still runs for online Gate Staff
            if (typeof navigator !== 'undefined' && navigator.onLine) {
              supabase.auth
                .getSession()
                .then(({ data }) => {
                  if (isMounted && data?.session?.user) {
                    setGateTelemetryUser(data.session.user);
                  }
                })
                .catch(() => {});
            }
            return;
          }
        } catch {}
      }

      // 3. Normal Online Session Validation
      try {
        const { data: { session } } = await supabase.auth.getSession();

        if (!session?.user) {
          if (isMounted) {
            setLoading(true);
            router.replace('/login');
          }
          return;
        }

        const currentUser = session.user;
        if (isMounted) {
          setUser(currentUser);
        }

        // Fetch User Profile with Assigned Role
        const { data: userProfile, error: profErr } = await supabase
          .from('profiles')
          .select('*, role:roles(id, name, is_system)')
          .eq('id', currentUser.id)
          .maybeSingle();

        if (profErr) {
          console.warn('[AppShell] Transient error loading user profile, keeping session alive:', profErr);
          if (isMounted) setLoading(false);
          return;
        }

        if (!userProfile) {
          console.warn('[AppShell] Profile record not found for user ID:', currentUser.id);
          if (isMounted) setLoading(false);
          return;
        }

        // Deactivated user check: Immediately terminate and redirect
        if (userProfile.is_active === false) {
          console.warn('[AppShell] User account is deactivated by admin. Signing out.');
          if (isMounted) {
            await handleSignOut('ACCOUNT_DEACTIVATED');
          }
          return;
        }

        const roleName = (userProfile.role?.name as RoleName) || 'Viewer';
        const rolePerms = await fetchRolePermissions(userProfile.role_id);

        if (isMounted) {
          setProfile(userProfile);
          setActualRole(roleName);

          // Admin can switch perspectives for preview; normal staff stay strictly with assigned role
          const savedRole = localStorage.getItem('ghoomar_active_role') as RoleName;
          if (roleName === 'Admin' && savedRole) {
            setActiveRole(savedRole);
          } else {
            setActiveRole(roleName);
          }

          setPermissions(rolePerms);
          setLoading(false);
        }
      } catch (err) {
        console.warn('[AppShell] Session validation transient exception; maintaining session:', err);
        if (isMounted) {
          setLoading(false);
        }
      }
    }

    checkAuthSession();

    // Listen to Supabase Auth state changes
    const { data: { subscription } } = supabase.auth.onAuthStateChange(async (event) => {
      if (event === 'SIGNED_OUT') {
        if (isMounted && pathname !== '/login' && !offlineGateMode) {
          window.location.replace('/login');
        }
      }
    });

    return () => {
      isMounted = false;
      subscription.unsubscribe();
    };
  }, [pathname, router, supabase, fetchRolePermissions, handleSignOut, offlineGateMode]);

  // Strict Route Protection for Gate Staff: Access restricted solely to /operations/gate
  useEffect(() => {
    if (activeRole === 'Gate Staff') {
      if (pathname !== '/operations/gate' && pathname !== '/login') {
        router.replace('/operations/gate');
      }
    }
  }, [activeRole, pathname, router]);

  // Global Edge Swipe Navigation Handler
  useEffect(() => {
    const isGateLocked = (activeRole === 'Gate Staff' || offlineGateMode) && pathname === '/operations/gate';
    if (isGateLocked) return;

    const handleTouchStart = (e: TouchEvent) => {
      if (window.innerWidth >= 1024) return;
      const touch = e.touches[0];
      if (!touch) return;

      const x = touch.clientX;
      const y = touch.clientY;
      touchStartX.current = x;
      touchStartY.current = y;

      if (!sidebarOpen && x <= 44) {
        isEdgeSwipe.current = true;
        isCloseSwipe.current = false;
      } else if (sidebarOpen) {
        isEdgeSwipe.current = false;
        isCloseSwipe.current = true;
      } else {
        isEdgeSwipe.current = false;
        isCloseSwipe.current = false;
      }
    };

    const handleTouchMove = (e: TouchEvent) => {
      if (!isEdgeSwipe.current && !isCloseSwipe.current) return;
      const touch = e.touches[0];
      if (!touch || touchStartX.current === null || touchStartY.current === null) return;

      const deltaX = touch.clientX - touchStartX.current;
      const deltaY = touch.clientY - touchStartY.current;

      if (isEdgeSwipe.current && deltaX >= 65 && Math.abs(deltaX) > Math.abs(deltaY) * 1.5) {
        setSidebarOpen(true);
        isEdgeSwipe.current = false;
      }

      if (isCloseSwipe.current && deltaX <= -50 && Math.abs(deltaX) > Math.abs(deltaY) * 1.5) {
        setSidebarOpen(false);
        isCloseSwipe.current = false;
      }
    };

    const handleTouchEnd = (e: TouchEvent) => {
      if ((isEdgeSwipe.current || isCloseSwipe.current) && touchStartX.current !== null && touchStartY.current !== null) {
        const touch = e.changedTouches[0];
        if (touch) {
          const deltaX = touch.clientX - touchStartX.current;
          const deltaY = touch.clientY - touchStartY.current;

          if (isEdgeSwipe.current && deltaX >= 65 && Math.abs(deltaX) > Math.abs(deltaY) * 1.4) {
            setSidebarOpen(true);
          } else if (isCloseSwipe.current && deltaX <= -50 && Math.abs(deltaX) > Math.abs(deltaY) * 1.4) {
            setSidebarOpen(false);
          }
        }
      }
      touchStartX.current = null;
      touchStartY.current = null;
      isEdgeSwipe.current = false;
      isCloseSwipe.current = false;
    };

    window.addEventListener('touchstart', handleTouchStart, { passive: true });
    window.addEventListener('touchmove', handleTouchMove, { passive: true });
    window.addEventListener('touchend', handleTouchEnd, { passive: true });

    return () => {
      window.removeEventListener('touchstart', handleTouchStart);
      window.removeEventListener('touchmove', handleTouchMove);
      window.removeEventListener('touchend', handleTouchEnd);
    };
  }, [sidebarOpen, activeRole, offlineGateMode, pathname]);

  const handleRoleChange = (newRole: RoleName) => {
    // Only Admin is allowed to switch perspectives for testing
    if (actualRole !== 'Admin') return;
    setActiveRole(newRole);
    localStorage.setItem('ghoomar_active_role', newRole);
  };

  const checkPermission = useCallback(
    (code: string) => {
      return evaluatePermission(activeRole, permissions, code);
    },
    [activeRole, permissions]
  );

  // If on login route, render standalone clean layout without sidebar & header
  if (pathname === '/login') {
    return (
      <I18nProvider userId={user?.id} profileLocale={profile?.locale}>
        <RoleContext.Provider
          value={{
            role: activeRole,
            actualRole,
            user,
            profile,
            permissions,
            hasPermission: checkPermission,
            loading,
            setRole: handleRoleChange,
            signOut: handleSignOut,
          }}
        >
          <ServiceWorkerRegister />
          <main className="min-h-screen bg-[#FAF7F2] text-[#1C1917] flex flex-col justify-center">
            {children}
          </main>
        </RoleContext.Provider>
      </I18nProvider>
    );
  }

  // Loading state: strictly do NOT render AppShell or dashboard content
  if (loading) {
    return (
      <I18nProvider userId={user?.id} profileLocale={profile?.locale}>
        <AppShellLoading />
      </I18nProvider>
    );
  }

  // Direct URL route permission check
  const requiredPermission = getRequiredPermissionForPath(pathname);
  const isAuthorized =
    !requiredPermission ||
    (Array.isArray(requiredPermission)
      ? requiredPermission.some((p) => checkPermission(p))
      : checkPermission(requiredPermission));

  const isGateStaffOnGate = (activeRole === 'Gate Staff' || offlineGateMode) && pathname === '/operations/gate';

  return (
    <I18nProvider userId={user?.id} profileLocale={profile?.locale}>
      <RoleContext.Provider
        value={{
          role: activeRole,
          actualRole,
          user,
          profile,
          permissions,
          hasPermission: checkPermission,
          loading,
          setRole: handleRoleChange,
          signOut: handleSignOut,
        }}
      >
        <ServiceWorkerRegister />
        {!isGateStaffOnGate && <CommandPalette />}
        <div className="min-h-screen bg-[#FAF7F2] text-[#1C1917]">
          {!isGateStaffOnGate && (
            <Sidebar
              currentRole={activeRole}
              onRoleChange={handleRoleChange}
              isOpen={sidebarOpen}
              onClose={() => setSidebarOpen(false)}
            />
          )}
          <div className={`${isGateStaffOnGate ? '' : 'lg:pl-64'} flex flex-col min-h-screen`}>
            {!isGateStaffOnGate && (
              <MobileNavStrip onOpenSidebar={() => setSidebarOpen(true)} />
            )}
            <main className={`flex-1 p-3 sm:p-4 md:p-6 w-full mx-auto min-w-0 ${pathname.startsWith('/inventory') || pathname.startsWith('/finance/purchases') || pathname.startsWith('/people/attendance') || pathname.startsWith('/people/financials') || isGateStaffOnGate ? '' : 'max-w-7xl'}`}>
              {!isAuthorized ? (
                <AccessRestrictedNotice
                  activeRole={activeRole}
                  pathname={pathname}
                  requiredPermission={requiredPermission}
                />
              ) : (
                children
              )}
            </main>
          </div>
        </div>
      </RoleContext.Provider>
    </I18nProvider>
  );
}

function MobileNavStrip({ onOpenSidebar }: { onOpenSidebar: () => void }) {
  const { t } = useI18n();
  return (
    <header className="lg:hidden sticky top-0 z-30 flex h-12 w-full max-w-full items-center gap-2.5 border-b border-[#E7E2D8] bg-white/95 px-2.5 backdrop-blur-xs">
      <button
        type="button"
        onClick={onOpenSidebar}
        className="rounded-lg p-2 text-stone-600 hover:bg-stone-100 focus:outline-none min-h-[44px] min-w-[44px] flex items-center justify-center touch-manipulation active:bg-stone-200 shrink-0 cursor-pointer"
        aria-label={t('navigation.header.openSidebar')}
      >
        <Menu className="h-5 w-5" />
      </button>
      <div className="flex items-center gap-2 min-w-0">
        <div className="relative w-7 h-7 rounded-md overflow-hidden shrink-0 ring-1 ring-amber-400/35">
          <Image
            src="/images/yatra-logo-square.webp"
            alt={t('common.app.brandName')}
            width={56}
            height={56}
            sizes="28px"
            className="w-full h-full object-cover"
          />
        </div>
        <span className="font-bold text-stone-900 text-sm tracking-tight truncate">
          {t('common.app.brandName')}
        </span>
      </div>
    </header>
  );
}

function AppShellLoading() {
  const { t } = useI18n();
  return (
    <div className="min-h-screen bg-[#1E1B18] flex flex-col items-center justify-center p-4 text-center">
      <div className="p-5 bg-[#29231F] border border-[#D6AF61]/25 rounded-2xl shadow-2xl max-w-sm w-full flex flex-col items-center gap-3.5">
        <div className="relative w-12 h-12 rounded-xl overflow-hidden ring-1 ring-[#D6AF61]/45 shadow-md">
          <Image
            src="/images/yatra-logo-square.webp"
            alt={t('common.app.brandName')}
            width={96}
            height={96}
            sizes="48px"
            className="w-full h-full object-cover"
          />
        </div>
        <div>
          <div className="text-sm font-bold text-[#FFFCF6] tracking-wide">{t('common.app.security')}</div>
          <div className="text-xs text-[#C7BDB2] mt-0.5 flex items-center justify-center gap-1.5">
            <RefreshCw className="h-3 w-3 animate-spin text-[#E98200]" />
            <span>{t('common.app.verifyingSession')}</span>
          </div>
        </div>
      </div>
    </div>
  );
}

function AccessRestrictedNotice({
  activeRole,
  pathname,
  requiredPermission,
}: {
  activeRole: string;
  pathname: string;
  requiredPermission?: string | string[] | null;
}) {
  const { t } = useI18n();
  const router = useRouter();

  const formattedPerm = Array.isArray(requiredPermission)
    ? requiredPermission.join(' / ')
    : requiredPermission;

  return (
    <div className="min-h-[60vh] flex items-center justify-center">
      <div className="bg-white rounded-2xl border border-stone-200 shadow-xl p-8 max-w-md w-full text-center space-y-4">
        <div className="w-14 h-14 mx-auto rounded-2xl bg-rose-50 border border-rose-200 flex items-center justify-center text-rose-600">
          <ShieldAlert className="h-8 w-8" />
        </div>
        <div>
          <h2 className="text-lg font-bold text-stone-900">{t('common.app.accessRestricted')}</h2>
          <p className="text-xs text-stone-500 mt-1">
            {t('common.app.accessRestrictedDesc', { role: activeRole, path: pathname })}
          </p>
          {formattedPerm && (
            <p className="text-[11px] text-stone-400 mt-2">
              {t('common.app.requiredPermission', { permission: formattedPerm })}
            </p>
          )}
        </div>
        <div className="pt-2">
          <Button
            variant="amber"
            size="sm"
            onClick={() => router.push('/')}
            className="gap-2 mx-auto"
          >
            <ArrowLeft className="h-4 w-4" /> {t('common.app.returnToCommandCenter')}
          </Button>
        </div>
      </div>
    </div>
  );
}
