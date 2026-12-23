'use client';

import React, { useState, useEffect, Suspense } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { createClient } from '@/lib/supabase/client';
import { useAppRole } from '@/components/layout/AppShell';
import { saveDeviceEnrollment, getDeviceEnrollment } from '@/lib/gate/offline-store';
import { Button } from '@/components/ui/Button';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/Card';
import { ShieldCheck, Lock, User, AlertCircle, RefreshCw, Car, KeyRound } from 'lucide-react';
import { RoleName } from '@/lib/types/database';
import { isValidIndianPhone, normalizeIndianPhone } from '@/lib/validation/phone';
import { classifyPasskeyError, isPasskeySupported } from '@/lib/auth/passkey-errors';
import { useI18n } from '@/lib/i18n/context';

function LoginForm() {
  const { locale } = useI18n();
  const isHi = locale === 'hi';
  const router = useRouter();
  const searchParams = useSearchParams();
  const supabase = createClient();
  const { setRole } = useAppRole();

  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [passkeyLoading, setPasskeyLoading] = useState(false);
  const [passkeySupported, setPasskeySupported] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setPasskeySupported(isPasskeySupported());
    if (searchParams.get('error') === 'deactivated') {
      setError(
        isHi
          ? 'यह अकाउंट बंद कर दिया गया है। एडमिन से बात करें।'
          : 'This account is turned off. Contact your admin.'
      );
    }
  }, [searchParams, isHi]);

  const completePostLogin = async (
    user: { id: string; email?: string | null },
    authMethod: 'email' | 'phone' | 'passkey',
    identifierHint: string,
    skipRecordEvent: boolean = false
  ) => {
    // 1. Fetch profile and role
    const { data: profile, error: profErr } = await supabase
      .from('profiles')
      .select('*, role:roles!profiles_role_id_fkey(name)')
      .eq('id', user.id)
      .maybeSingle();

    if (profErr || !profile) {
      await supabase.auth.signOut();
      throw new Error(
        isHi
          ? 'आपका अकाउंट नहीं मिला। एडमिन से बात करें।'
          : 'Account not found. Contact your admin.'
      );
    }

    // Enforce active account status
    if (profile.is_active === false) {
      await supabase.auth.signOut();
      throw new Error(
        isHi
          ? 'यह अकाउंट बंद कर दिया गया है। एडमिन से बात करें।'
          : 'This account is turned off. Contact your admin.'
      );
    }

    // Record login event for email/passkey (phone and pre-recorded email flows pass skipRecordEvent)
    if (!skipRecordEvent && authMethod !== 'phone') {
      fetch('/api/auth/record-event', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          user_id: user.id,
          identifier: user.email || identifierHint || 'unknown',
          event_type: 'login_success',
          status: 'success',
          metadata: { auth_method: authMethod },
        }),
      }).catch(() => {});
    }

    const userRole: RoleName = profile?.role?.name || 'Gate Staff';

    // 2. If Gate Staff, perform Device Enrollment for offline authorization
    if (userRole === 'Gate Staff') {
      let deviceId: string | null = null;
      try {
        const existingEnrollment = await getDeviceEnrollment();
        if (existingEnrollment?.deviceId) {
          deviceId = existingEnrollment.deviceId;
        }
      } catch {}

      if (!deviceId && typeof window !== 'undefined') {
        deviceId = localStorage.getItem('ghoomar_device_id');
      }

      if (!deviceId) {
        deviceId = crypto.randomUUID();
      }

      if (typeof window !== 'undefined') {
        localStorage.setItem('ghoomar_device_id', deviceId);
      }

      const userAgent = typeof navigator !== 'undefined' ? navigator.userAgent : 'Unknown';
      const deviceName = userAgent.includes('Android') ? 'Android Gate Device' : 'Gate Mobile Device';

      await supabase.from('gate_device_authorizations').upsert(
        {
          device_id: deviceId,
          device_name: deviceName,
          user_id: user.id,
          role: 'Gate Staff',
          is_active: true,
          enrolled_at: new Date().toISOString(),
        },
        { onConflict: 'device_id' }
      );

      await saveDeviceEnrollment({
        deviceId,
        role: 'Gate Staff',
        userEmail: user.email || identifierHint,
        userId: user.id,
        status: 'active',
        enrolledAt: new Date().toISOString(),
      });

      if (typeof window !== 'undefined' && 'caches' in window) {
        caches.open('ghoomar-gate-v2').then((cache) => {
          fetch('/operations/gate').then((res) => {
            if (res.status === 200) cache.put('/operations/gate', res);
          }).catch(() => {});
        });
      }

      setRole('Gate Staff');
      router.push('/operations/gate');
      return;
    }

    // 3. Set active role and route to root / to resolve authorized landing page
    setRole(userRole);
    router.push('/');
  };

  const handlePasskeySignIn = async () => {
      if (!passkeySupported) {
        setError(
          isHi
            ? 'इस फोन या ब्राउज़र में पासकी सपोर्ट नहीं है।'
            : 'Passkeys are not supported on this device or browser.'
        );
        return;
      }
    setPasskeyLoading(true);
    setError(null);
    try {
      const { data, error: pkErr } = await supabase.auth.signInWithPasskey();
      if (pkErr) {
        const code = classifyPasskeyError(pkErr);
        if (code !== 'cancelled') {
          console.warn(`[Passkey] signIn failed (${code})`, {
            code: (pkErr as { code?: unknown })?.code ?? null,
            name: pkErr.name ?? null,
            status: (pkErr as { status?: unknown })?.status ?? null,
            message: pkErr.message ?? null,
          });
        }
        if (code === 'cancelled') {
          setError(isHi ? 'पासकी लॉग-इन रद्द कर दिया गया।' : 'Passkey sign-in cancelled.');
        } else if (code === 'disabled') {
          setError(
            isHi
              ? 'Supabase Auth में पासकी अभी चालू नहीं है। कृपया पासवर्ड से लॉग-इन करें।'
              : 'Passkeys are not enabled yet in Supabase Auth. Please log in with your password.'
          );
        } else if (code === 'originMismatch') {
          setError(
            isHi
              ? 'पासकी सिर्फ ghoomaryatra.vercel.app पर काम करती है।'
              : 'Passkeys only work on ghoomaryatra.vercel.app.'
          );
        } else if (code === 'challengeExpired') {
          setError(
            isHi
              ? 'समय खत्म हो गया। दोबारा कोशिश करें।'
              : 'Request timed out. Try again.'
          );
        } else {
          setError(
            isHi
              ? 'पासकी से लॉग-इन नहीं हुआ। दोबारा कोशिश करें या पासवर्ड डालें।'
              : 'Passkey sign-in failed. Try again or use your password.'
          );
        }
        return;
      }
      if (!data?.user) {
        throw new Error(isHi ? 'लॉग-इन नहीं हुआ। दोबारा कोशिश करें।' : 'Sign-in failed. Try again.');
      }
      await completePostLogin(data.user, 'passkey', data.user.email || 'passkey');
    } catch (err: any) {
      const code = classifyPasskeyError(err);
      if (code !== 'cancelled') {
        console.warn(`[Passkey] signIn threw (${code})`, {
          code: err?.code ?? null,
          name: err?.name ?? null,
          status: err?.status ?? null,
          message: err?.message ?? String(err),
        });
      }
      if (code === 'cancelled') {
        setError(isHi ? 'पासकी लॉग-इन रद्द कर दिया गया।' : 'Passkey sign-in cancelled.');
      } else if (code === 'disabled') {
        setError(
          isHi
            ? 'Supabase Auth में पासकी अभी चालू नहीं है। कृपया पासवर्ड से लॉग-इन करें।'
            : 'Passkeys are not enabled yet in Supabase Auth. Please log in with your password.'
        );
      } else if (err?.message && (err.message.includes('deactivated') || err.message.includes('turned off') || err.message.includes('profile') || err.message.includes('Account not found') || err.message.includes('बंद कर') || err.message.includes('नहीं मिला'))) {
        setError(err.message);
      } else {
        setError(
          isHi
            ? 'पासकी से लॉग-इन नहीं हुआ। दोबारा कोशिश करें या पासवर्ड डालें।'
            : 'Passkey sign-in failed. Try again or use your password.'
        );
      }
    } finally {
      setPasskeyLoading(false);
    }
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!identifier.trim() || !password.trim()) {
      setError(
        isHi
          ? 'मोबाइल नंबर या ईमेल और पासवर्ड डालें।'
          : 'Enter your email or phone number and password.'
      );
      return;
    }

    setLoading(true);
    setError(null);

    try {
      let user = null;
      let emailToAuth = identifier.trim();

      // 1. Authenticate based on identifier type
      if (!emailToAuth.includes('@')) {
        if (!isValidIndianPhone(emailToAuth, { required: true })) {
          throw new Error(
            isHi
              ? '10 अंकों का सही मोबाइल नंबर या ईमेल डालें।'
              : 'Enter a valid 10-digit mobile number or email.'
          );
        }
        // Phone login flow: Authenticate via resolve-phone endpoint
        const resolveRes = await fetch('/api/auth/resolve-phone', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            phone: normalizeIndianPhone(emailToAuth),
            password: password.trim(),
          }),
        });

        const resolveData = await resolveRes.json().catch(() => null);
        if (!resolveRes.ok || !resolveData?.session) {
          throw new Error(
            resolveData?.error ||
              (isHi ? 'नंबर/ईमेल या पासवर्ड गलत है।' : 'Wrong phone, email, or password.')
          );
        }

        const { data: sessionData, error: sessionErr } = await supabase.auth.setSession(resolveData.session);
        if (sessionErr || !sessionData?.user) {
          throw new Error(isHi ? 'लॉग-इन नहीं हुआ। दोबारा कोशिश करें।' : 'Sign-in failed. Try again.');
        }
        user = sessionData.user;
      } else {
        // 2. Existing email login flow directly against Supabase Auth
        const { data: authData, error: authErr } = await supabase.auth.signInWithPassword({
          email: emailToAuth,
          password: password.trim(),
        });

        if (authErr) {
          // Asynchronously record email login failure (non-blocking)
          fetch('/api/auth/record-event', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              identifier: emailToAuth,
              event_type: 'login_failure',
              status: 'failure',
              failure_reason: authErr.message || 'invalid_password',
              metadata: { auth_method: 'email' },
            }),
          }).catch(() => {});

          if (authErr.message?.toLowerCase().includes('banned') || authErr.message?.toLowerCase().includes('disabled')) {
            throw new Error(
              isHi
                ? 'यह अकाउंट बंद कर दिया गया है। एडमिन से बात करें।'
                : 'This account is turned off. Contact your admin.'
            );
          }
          throw new Error(
            isHi ? 'ईमेल या पासवर्ड गलत है।' : 'Wrong email or password.'
          );
        }

        user = authData.user;

        // Asynchronously record email login success (non-blocking)
        if (user) {
          fetch('/api/auth/record-event', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              user_id: user.id,
              identifier: emailToAuth,
              event_type: 'login_success',
              status: 'success',
              metadata: { auth_method: 'email' },
            }),
          }).catch(() => {});
        }
      }

      if (!user) {
        throw new Error('Authentication failed.');
      }

      const authMethod: 'email' | 'phone' = emailToAuth.includes('@') ? 'email' : 'phone';
      // Event already recorded for email/phone flows during credential verification above
      await completePostLogin(user, authMethod, emailToAuth, true);
    } catch (err: any) {
      console.error('Login error:', err);
      setError(err.message || (isHi ? 'लॉग-इन नहीं हुआ। नंबर/ईमेल और पासवर्ड चेक करें।' : 'Login failed. Check your details and try again.'));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-[80vh] flex items-center justify-center p-4">
      <Card className="w-full max-w-md shadow-xl border-stone-200">
        <CardHeader className="text-center pb-4">
          <div className="mx-auto w-14 h-14 rounded-2xl bg-amber-500/10 border border-amber-500/20 flex items-center justify-center text-amber-600 mb-3 shadow-xs">
            <ShieldCheck className="h-7 w-7" />
          </div>
          <CardTitle className="text-2xl font-black text-stone-900 tracking-tight">
            {isHi ? 'घूमर यात्रा लॉग-इन' : 'Ghoomar Yatra Login'}
          </CardTitle>
          <CardDescription className="text-xs text-stone-500 mt-1">
            {isHi ? 'अपने मोबाइल नंबर या ईमेल से लॉग-इन करें।' : 'Sign in with your phone number or email.'}
          </CardDescription>
        </CardHeader>

        <CardContent className="space-y-4 pt-0">
          {error && (
            <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-rose-800 text-xs font-medium flex items-center gap-2">
              <AlertCircle className="h-4 w-4 shrink-0 text-rose-600" />
              <span className="leading-relaxed">{error}</span>
            </div>
          )}

          <form onSubmit={handleLogin} className="space-y-3.5">
            <div>
              <label className="block text-xs font-semibold text-stone-700 mb-1">
                {isHi ? 'मोबाइल नंबर या ईमेल' : 'Phone Number or Email'}
              </label>
              <div className="relative">
                <User className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-stone-400" />
                <input
                  type="text"
                  value={identifier}
                  onChange={(e) => setIdentifier(e.target.value)}
                  placeholder={isHi ? 'जैसे 9760372337 या ईमेल' : 'e.g. 9760372337 or name@ghoomarthali.in'}
                  className="w-full pl-9 pr-3 py-2 text-xs rounded-lg border border-stone-300 focus:outline-none focus:border-amber-500 bg-white"
                  required
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-stone-700 mb-1">
                {isHi ? 'पासवर्ड' : 'Password'}
              </label>
              <div className="relative">
                <Lock className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-stone-400" />
                <input
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••"
                  className="w-full pl-9 pr-3 py-2 text-xs rounded-lg border border-stone-300 focus:outline-none focus:border-amber-500 bg-white"
                  required
                />
              </div>
            </div>

            <Button
              type="submit"
              variant="amber"
              className="w-full justify-center py-2.5 text-xs font-bold gap-2 mt-2"
              disabled={loading || passkeyLoading}
            >
              {loading ? (
                <>
                  <RefreshCw className="h-4 w-4 animate-spin" /> {isHi ? 'लॉग-इन हो रहा है...' : 'Signing in...'}
                </>
              ) : (
                isHi ? 'लॉग-इन करें' : 'Log In'
              )}
            </Button>
          </form>

          <div className="pt-1 space-y-2">
            <div className="flex items-center gap-3 text-[10px] uppercase tracking-wider text-stone-400">
              <span className="h-px flex-1 bg-stone-200" />
              <span>{isHi ? 'या' : 'or'}</span>
              <span className="h-px flex-1 bg-stone-200" />
            </div>
            <Button
              type="button"
              variant="outline"
              onClick={handlePasskeySignIn}
              disabled={loading || passkeyLoading || !passkeySupported}
              className="w-full justify-center py-2.5 text-xs font-semibold gap-2 border-stone-300 text-stone-800 hover:bg-stone-50"
            >
              {passkeyLoading ? (
                <>
                  <RefreshCw className="h-4 w-4 animate-spin text-amber-600" /> {isHi ? 'फिंगरप्रिंट / पासकी का इंतज़ार...' : 'Waiting for passkey...'}
                </>
              ) : (
                <>
                  <KeyRound className="h-4 w-4 text-amber-600" /> {isHi ? 'फिंगरप्रिंट / पासकी से लॉग-इन' : 'Log in with Passkey'}
                </>
              )}
            </Button>
            <p className="text-center text-[11px] text-stone-500">
              {isHi ? 'फिंगरप्रिंट, Face ID या फोन लॉक से।' : 'Use fingerprint, Face ID, or device lock.'}
            </p>
          </div>

          <div className="pt-3 border-t border-stone-100 flex items-center justify-between text-[11px] text-stone-400">
            <span>{isHi ? 'घूमर यात्रा स्टाफ लॉग-इन' : 'Ghoomar Yatra Staff Login'}</span>
            <span className="flex items-center gap-1 text-emerald-600 font-medium">
              <Car className="h-3 w-3" /> {isHi ? 'ऑफलाइन काम करता है' : 'Works Offline'}
            </span>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

export default function LoginPage() {
  return (
    <Suspense fallback={
      <div className="min-h-[80vh] flex items-center justify-center p-4">
        <div className="p-4 bg-white border border-stone-200 rounded-2xl shadow-lg flex items-center gap-2 text-xs text-stone-600">
          <RefreshCw className="h-4 w-4 animate-spin text-amber-600" /> Loading...
        </div>
      </div>
    }>
      <LoginForm />
    </Suspense>
  );
}
