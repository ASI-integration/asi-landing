'use client';

import { Suspense, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useGoogleSignIn } from '@/components/OnboardingPageContent';
import Link from 'next/link';
import { useTranslation } from '@/i18n/useTranslation';
import { safeLoginRedirect } from '@/lib/auth-redirect';

export default function LoginPage() {
  return <Suspense><LoginForm /></Suspense>;
}

function LoginForm() {
  const router = useRouter();
  const { t, locale } = useTranslation();
  const params = useSearchParams();
  const destination = safeLoginRedirect(params.get('redirect'));
  const ru = locale === 'ru';
  const fallback = ru
    ? 'Не удалось войти через Google. Войдите по почте и паролю.'
    : 'Google sign-in failed. Sign in with your email and password.';
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [googleError, setGoogleError] = useState(params.has('google_error') ? 'google_login_failed' : '');
  const {
    googleReady, googleConfigLoading, googleOAuthMode, gsiButtonHostRef,
    emailRequestPendingRef, gisRequestPendingRef, handleGoogle,
  } = useGoogleSignIn({ mode: 'existing', afterAuthRedirect: destination, setLoading, setError: setGoogleError });

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (loading || emailRequestPendingRef.current || gisRequestPendingRef.current) return;
    setGoogleError('');
    setError('');

    if (!email.trim() || !password) {
      setError(t('signup.errorEmailRequired'));
      return;
    }

    emailRequestPendingRef.current = true;
    setLoading(true);
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: email.trim(), password }),
      });
      const data = await res.json();
      if (!res.ok || data?.ok !== true) {
        setError(data?.error || t('signup.errorGeneric'));
        return;
      }
      router.push(destination);
    } catch {
      setError(t('signup.errorGeneric'));
    } finally {
      emailRequestPendingRef.current = false;
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-white flex flex-col items-center justify-center px-4 sm:px-6">
      <Link href="/" className="absolute top-6 left-6 text-xl font-bold text-slate-900 tracking-tight">
        ASI
      </Link>

      <div className="w-full max-w-md">
        <h1 className="text-2xl font-bold text-slate-900 tracking-tight text-center">
          {t('login.title')}
        </h1>
        <p className="mt-2 text-center text-sm text-slate-500">
          {t('login.subtitle')}
        </p>

        {googleReady && (
          <div className="mt-7">
            {googleOAuthMode === 'gis' ? (
              <div className="flex min-h-11 justify-center" inert={loading}>
                <div ref={gsiButtonHostRef} className="w-full max-w-[400px] min-w-0" />
              </div>
            ) : (
              <button type="button" disabled={loading} onClick={() => { setError(''); handleGoogle(); }}
                className="w-full rounded-lg border border-slate-300 bg-white px-4 py-3 font-medium text-slate-900 hover:bg-slate-50 disabled:opacity-60">
                {ru ? 'Войти через Google' : 'Sign in with Google'}
              </button>
            )}
            <div className="mt-5 flex items-center gap-3 text-sm text-slate-500">
              <span className="h-px flex-1 bg-slate-200" />
              {ru ? 'или по почте' : 'or use email'}
              <span className="h-px flex-1 bg-slate-200" />
            </div>
          </div>
        )}
        {googleError ? <p role="alert" className="mt-3 text-sm text-red-700">{fallback}</p> :
          !googleConfigLoading && !googleReady && (
            <p className="mt-4 text-center text-sm text-slate-600" role="status">
              {ru ? 'Google сейчас недоступен. Войдите по почте.' : 'Google is unavailable. Use email to sign in.'}
            </p>
          )}

        <form onSubmit={handleSubmit} className="mt-5 space-y-4">
          <div>
            <label htmlFor="email" className="block text-sm font-medium text-slate-700 mb-1">
              {t('signup.emailLabel')}
            </label>
            <input
              id="email"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder={t('signup.emailPlaceholder')}
              className="w-full px-4 py-3 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-slate-900 focus:border-transparent"
              disabled={loading}
            />
          </div>

          <div>
            <label htmlFor="password" className="block text-sm font-medium text-slate-700 mb-1">
              {t('signup.passwordLabel')}
            </label>
            <input
              id="password"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder={t('signup.passwordPlaceholder')}
              className="w-full px-4 py-3 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-slate-900 focus:border-transparent"
              disabled={loading}
            />
          </div>

          {error && <p className="text-sm text-red-600">{error}</p>}

          <button
            type="submit"
            disabled={loading}
            className="w-full flex items-center justify-center px-6 py-4 bg-slate-900 text-white font-medium rounded-lg hover:bg-slate-800 transition-colors disabled:opacity-70 disabled:cursor-not-allowed"
          >
            {loading ? (
              <span className="flex items-center gap-2">
                <svg className="animate-spin h-5 w-5" viewBox="0 0 24 24">
                  <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" fill="none" />
                  <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
                </svg>
                {t('login.submit')}
              </span>
            ) : (
              t('login.submit')
            )}
          </button>

          <p className="text-center text-sm text-slate-500">
            {t('login.signUpPrompt')}{' '}
            <Link
              href={`/connect${params.size ? `?${params}` : ''}`}
              className="text-slate-900 font-medium hover:underline"
            >
              {t('cta.startTrial')}
            </Link>
          </p>
        </form>
      </div>
    </div>
  );
}
