/** Shared onboarding body for `/connect` and related auth entry flows. */
'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useSearchParams } from 'next/navigation';
import { loadGoogleIdentityServices } from '@/lib/googleIdentity';
import { readResponseJson } from '@/lib/safeResponseJson';
import { safeAuthRedirectPath } from '@/lib/auth/app-url';
import { RU_LEGAL_ONBOARDING_PATH } from '@/lib/rental-connect/model';
import {
  OnboardingNonRentalDemoPanel,
  OnboardingNonRentalGoogleFallback,
} from '@/components/onboarding/OnboardingNonRentalDemoPanel';
import { productSupportEmail } from '@/config/contact';

type PublicConfigResponse = {
  googleClientId?: string;
  googleOAuthConfigured?: boolean;
  googleOAuthEnv?: string;
  googleOAuthMode?: 'redirect' | 'gis' | 'disabled';
};

const emptyPublicConfig: PublicConfigResponse = {};

type PricingPlan = 'small' | 'growth' | 'enterprise';
const SELECTED_PLAN_STORAGE_KEY = 'asi.selectedPlan';

// The same runtime configuration, GIS button and redirect flow serve both entry points.
export function useGoogleSignIn({
  mode, afterAuthRedirect, setLoading, setError, rental = false, selectedPlanValue, debugGoogle = false,
}: {
  mode: 'signup' | 'login' | 'existing';
  afterAuthRedirect: string;
  setLoading: (active: boolean) => void;
  setError: (message: string) => void;
  rental?: boolean;
  selectedPlanValue?: PricingPlan;
  debugGoogle?: boolean;
}) {
  const router = useRouter();
  const [googleStatus, setGoogleStatus] = useState<string>('');
  const isMountedRef = useRef(true);

  // OAuth redirect flow depends on SERVER env (client id + secret), not on build-time NEXT_PUBLIC_*.
  // We must fetch runtime config to avoid client/server env mismatches and misleading enabled state.
  const [googleOAuthConfigured, setGoogleOAuthConfigured] = useState<boolean>(false);
  /** Server hint: ready | missing_client_id | missing_client_secret — for UI/debug only. */
  const [googleOAuthEnv, setGoogleOAuthEnv] = useState<string>('');
  const [googleOAuthMode, setGoogleOAuthMode] = useState<'redirect' | 'gis' | 'disabled'>('disabled');
  const [googleConfigLoading, setGoogleConfigLoading] = useState<boolean>(true);
  // Kept only for GIS fallback/debug; not used for enablement.
  const [googleClientId, setGoogleClientId] = useState<string>(() => (process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID || '').trim());
  const gsiButtonHostRef = useRef<HTMLDivElement | null>(null);
  const gisRequestPendingRef = useRef(false);
  const emailRequestPendingRef = useRef(false);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        setGoogleConfigLoading(true);
        const controller = new AbortController();
        const timeoutId = window.setTimeout(() => controller.abort(), 5000);
        let res: Response;
        try {
          res = await fetch('/api/public-config', { method: 'GET', signal: controller.signal });
        } finally {
          window.clearTimeout(timeoutId);
        }
        const data = await readResponseJson(res, emptyPublicConfig);
        const clientId = (data.googleClientId || '').trim();
        const configured = res.ok && data.googleOAuthConfigured === true;
        const envHint = typeof data.googleOAuthEnv === 'string' ? data.googleOAuthEnv : '';
        const mode = data.googleOAuthMode === 'redirect' || data.googleOAuthMode === 'gis' || data.googleOAuthMode === 'disabled'
          ? data.googleOAuthMode
          : (configured ? 'redirect' : 'disabled');
        if (!cancelled && isMountedRef.current) {
          setGoogleClientId(clientId);
          setGoogleOAuthConfigured(configured && (mode === 'redirect' || (mode === 'gis' && !!clientId)));
          setGoogleOAuthEnv(envHint);
          setGoogleOAuthMode(mode);
        }
        if (debugGoogle) {
          console.info('[GoogleOAuth][/connect] runtime config loaded', {
            ok: res.ok,
            clientIdPresent: Boolean(clientId),
            oauthConfigured: configured,
            googleOAuthEnv: envHint || undefined,
            mode,
          });
        }
      } catch (e) {
        if (debugGoogle) {
          console.info('[GoogleOAuth][/connect] runtime config fetch failed', e);
        }
        if (!cancelled && isMountedRef.current) {
          setGoogleClientId('');
          setGoogleOAuthConfigured(false);
          setGoogleOAuthEnv('');
          setGoogleOAuthMode('disabled');
        }
      } finally {
        if (!cancelled && isMountedRef.current) setGoogleConfigLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [debugGoogle]);

  const googleReady = googleOAuthConfigured && !googleConfigLoading;

  // GIS requires a visible Google-rendered button and a real user click.
  // Programmatically clicking a hidden iframe is unreliable and may be blocked.
  useEffect(() => {
    // A replaced GIS generation must not leave the new view in a loading state.
    if (gisRequestPendingRef.current) {
      gisRequestPendingRef.current = false;
      setLoading(false);
      setGoogleStatus('');
    }
    if (!googleReady || googleOAuthMode !== 'gis' || !googleClientId) return;
    const host = gsiButtonHostRef.current;
    if (!host) return;

    let cancelled = false;
    let requestPending = false;
    let controller: AbortController | undefined;
    let resizeObserver: ResizeObserver | undefined;
    const isCurrent = () => !cancelled && isMountedRef.current;
    setGoogleStatus('Загружаем кнопку Google…');
    (async () => {
      try {
        await loadGoogleIdentityServices();
        if (!isCurrent()) return;
        const googleId = window.google?.accounts?.id;
        if (!googleId) throw new Error('google_identity_unavailable');
        googleId.initialize({
          client_id: googleClientId,
          callback: async (resp) => {
            // Single flight: repeated GIS delivery must not create concurrent sessions.
            if (!isCurrent() || requestPending || emailRequestPendingRef.current) return;
            const idToken = resp?.credential;
            if (!idToken) {
              setError('Google не вернул данные для входа.');
              return;
            }
            requestPending = true;
            gisRequestPendingRef.current = true;
            controller = new AbortController();
            setLoading(true);
            setError('');
            setGoogleStatus('Проверяем вход Google…');
            try {
              const res = await fetch('/api/auth/google', {
                method: 'POST',
                signal: controller.signal,
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(mode === 'existing' ? { idToken, intent: 'login' } : {
                  idToken,
                  plan: rental ? undefined : selectedPlanValue,
                  debug: debugGoogle,
                }),
              });
              if (!isCurrent()) return;
              const data = await readResponseJson(res, {} as { ok?: boolean; error?: string });
              if (!isCurrent()) return;
              if (!res.ok || (mode === 'existing' && data?.ok !== true)) {
                setError(mode === 'existing' ? 'google_login_failed' : data.error || 'Ошибка входа через Google.');
                return;
              }
              router.push(afterAuthRedirect);
            } catch {
              if (isCurrent()) setError('Не удалось завершить вход через Google. Проверьте соединение.');
            } finally {
              requestPending = false;
              if (isCurrent()) {
                gisRequestPendingRef.current = false;
                setLoading(false);
                setGoogleStatus('');
              }
            }
          },
        });
        let renderedWidth = -1;
        const render = () => {
          if (!isCurrent()) return;
          const width = Math.min(400, Math.floor(host.getBoundingClientRect().width));
          if (width <= 0 || width === renderedWidth) return;
          renderedWidth = width;
          host.replaceChildren();
          // Use Google's compact genuine button when a labelled button cannot fit.
          googleId.renderButton(host, {
            type: width < 200 ? 'icon' : 'standard',
            theme: 'outline',
            size: 'large',
            text: mode === 'signup' ? 'signup_with' : 'signin_with',
            shape: 'pill',
            logo_alignment: 'left',
            ...(width >= 200 ? { width: String(width) } : {}),
          });
        };
        render();
        resizeObserver = new ResizeObserver(render);
        resizeObserver.observe(host);
        if (isCurrent()) setGoogleStatus('');
      } catch {
        if (!isCurrent()) return;
        setGoogleStatus('');
        setError('Не удалось загрузить Google. Проверьте блокировку Google в браузере.');
      }
    })();
    return () => {
      cancelled = true;
      controller?.abort();
      resizeObserver?.disconnect();
      host.replaceChildren();
    };
  }, [googleReady, googleOAuthMode, googleClientId, mode, rental, selectedPlanValue, afterAuthRedirect, debugGoogle, router, setError, setLoading]);

  const handleGoogle = () => {
    if (emailRequestPendingRef.current || gisRequestPendingRef.current) return;
    setError('');
    if (!googleOAuthConfigured || googleOAuthMode !== 'redirect') {
      setError('Вход через Google пока недоступен.');
      return;
    }
    setLoading(true);
    setGoogleStatus('Открываем Google…');
    const debug = debugGoogle ? '1' : '0';
    const url = mode === 'existing'
      ? `/api/auth/google/start?intent=login&redirect=${encodeURIComponent(afterAuthRedirect)}`
      : `/api/auth/google/start?${rental ? '' : `plan=${encodeURIComponent(String(selectedPlanValue))}&`}debug=${debug}&redirect=${encodeURIComponent(afterAuthRedirect)}`;
    window.location.assign(url);
  };

  return {
    googleReady, googleConfigLoading, googleOAuthMode, googleOAuthEnv, googleStatus,
    gsiButtonHostRef, emailRequestPendingRef, gisRequestPendingRef, handleGoogle,
  };
}

export default function OnboardingPageContent({ rental = false }: { rental?: boolean }) {
  const router = useRouter();
  const [loading, setLoading] = useState(false);
  const [mode, setMode] = useState<'signup' | 'login'>('signup');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const searchParams = useSearchParams();
  const [error, setError] = useState(() => {
    const googleErrorParam = (searchParams.get('google_error') || '').trim();
    if (!googleErrorParam) return '';
    if (googleErrorParam === 'not_configured') {
      return 'Вход через Google сейчас недоступен (не настроено). Используйте email.';
    } else if (googleErrorParam === 'session_not_configured') {
      return 'Вход через Google временно недоступен (сессия на сервере не настроена). Используйте email.';
    } else if (googleErrorParam === 'bad_state') {
      return 'Не удалось подтвердить вход через Google. Попробуйте ещё раз.';
    } else if (googleErrorParam === 'missing_params') {
      return 'Не удалось начать вход через Google. Попробуйте ещё раз.';
    } else {
      return 'Вход через Google не удался. Используйте email.';
    }
  });
  const debugGoogle = useMemo(() => searchParams.get('debugGoogle') === '1', [searchParams]);
  const afterAuthRedirect = useMemo(
    () => safeAuthRedirectPath(searchParams.get('redirect') || (rental ? RU_LEGAL_ONBOARDING_PATH : null)),
    [searchParams, rental],
  );

  const selectedPlan = useMemo(() => {
    const plan = (searchParams.get('plan') || '').toLowerCase();
    if (plan === 'small' || plan === 'growth' || plan === 'enterprise') return plan;
    return null;
  }, [searchParams]);

  useEffect(() => {
    if (!selectedPlan) return;
    try {
      window.localStorage.setItem(SELECTED_PLAN_STORAGE_KEY, selectedPlan);
    } catch {
      // ignore
    }
  }, [selectedPlan]);

  const selectedPlanValue = useMemo((): PricingPlan => {
    if (selectedPlan) return selectedPlan;
    try {
      const stored = window.localStorage.getItem(SELECTED_PLAN_STORAGE_KEY);
      if (stored === 'small' || stored === 'growth' || stored === 'enterprise') return stored;
    } catch {
      // ignore
    }
    return 'small';
  }, [selectedPlan]);

  const selectedPlanLabel = useMemo(() => {
    const plan = selectedPlanValue;
    if (plan === 'small') return 'Базовый';
    if (plan === 'growth') return 'Масштабирование';
    return 'Крупный портфель';
  }, [selectedPlanValue]);

  const {
    googleReady, googleConfigLoading, googleOAuthMode, googleOAuthEnv, googleStatus,
    gsiButtonHostRef, emailRequestPendingRef, gisRequestPendingRef, handleGoogle,
  } = useGoogleSignIn({ mode, rental, selectedPlanValue, afterAuthRedirect, debugGoogle, setLoading, setError });

  const demoMailto = useMemo(
    () =>
      `mailto:${productSupportEmail}?subject=${encodeURIComponent(rental ? 'Подключение объекта к ASI' : 'Доступ к демо / тест (7 дней)')}&body=${encodeURIComponent('Здравствуйте! Хочу получить доступ к демо.\n\nКомпания / контакт:\n')}`,
    [rental],
  );

  const handleEmailAuth = async (e: React.FormEvent) => {
    e.preventDefault();
    if (emailRequestPendingRef.current || gisRequestPendingRef.current) return;
    setError('');
    if (!email.trim() || !password) {
      setError('Укажите email и пароль.');
      return;
    }

    emailRequestPendingRef.current = true;
    setLoading(true);
    try {
      const endpoint = mode === 'signup' ? '/api/auth/signup' : '/api/auth/login';
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: email.trim(), password, plan: rental ? undefined : selectedPlanValue, debug: debugGoogle }),
      });
      const data = await readResponseJson(res, {} as { error?: string; message?: string });
      if (!res.ok) {
        const msg =
          (data && typeof data.message === 'string' && data.message.trim()) ||
          (data && typeof data.error === 'string' && data.error.trim()) ||
          'Ошибка авторизации.';
        setError(rental && res.status === 401 ? 'Неверный email или пароль.' : rental && !data.message ? 'Не удалось войти. Проверьте данные и попробуйте ещё раз.' : msg);
        return;
      }
      router.push(afterAuthRedirect);
    } catch {
      setError('Ошибка сети. Попробуйте ещё раз.');
    } finally {
      emailRequestPendingRef.current = false;
      setLoading(false);
    }
  };

  return (
    <div className="w-full bg-transparent flex items-center justify-center px-4 py-10">
      <div className="w-full max-w-2xl">
        <div className={rental ? "bg-asi-paper border border-asi-border p-5 sm:p-8" : "bg-slate-50 border border-slate-200 rounded-2xl p-6 sm:p-8 shadow-sm"}>
          <h1 className="text-2xl sm:text-3xl font-bold text-slate-900 tracking-tight">
            {rental ? 'Подключение объекта к ASI' : 'Начать 7‑дневный тест'}
          </h1>
          {rental ? (
            <div className="mt-4 space-y-3 text-base text-slate-700">
              <p>Войдите или создайте кабинет. Следующий шаг — выбрать ваш менеджер каналов, затем площадки и данные объекта.</p>
              <p>Настройка — 0 ₽. 14 бесплатных дней начнутся после полной готовности объекта, а не после регистрации.</p>
            </div>
          ) : (
            <OnboardingNonRentalDemoPanel selectedPlanLabel={selectedPlanLabel} demoMailto={demoMailto} />
          )}

          <div className={`mt-8 grid gap-6 ${rental ? "" : "sm:grid-cols-2"}`}>
            <div
              className="min-w-0 bg-white rounded-2xl border border-slate-200 p-5"
              data-connect-google-status={googleReady ? 'ready' : googleConfigLoading ? 'checking' : 'unavailable'}
              data-google-oauth-env={googleOAuthEnv || undefined}
            >
              <p className="text-sm font-semibold text-slate-900">Быстрый вход</p>
              {!rental ? (
                <p
                  className={`mt-2 flex items-center gap-2 text-xs font-medium ${
                    googleConfigLoading ? 'text-slate-500' : googleReady ? 'text-emerald-800' : 'text-amber-900'
                  }`}
                  aria-live="polite"
                >
                  <span
                    className={`inline-block h-2 w-2 shrink-0 rounded-full ${
                      googleConfigLoading ? 'bg-slate-400' : googleReady ? 'bg-emerald-500' : 'bg-amber-500'
                    }`}
                    aria-hidden
                  />
                  {googleConfigLoading
                    ? 'Проверяем доступность Google…'
                    : googleReady
                      ? 'Google: доступен'
                      : 'Google: недоступен — выберите другой способ'}
                </p>
              ) : null}

              {googleConfigLoading ? (
                <button
                  type="button"
                  disabled
                  className="mt-3 w-full px-5 py-3 rounded-xl bg-slate-200 text-slate-600 font-semibold cursor-wait"
                >
                  Проверяем…
                </button>
              ) : googleReady && googleOAuthMode === 'gis' ? (
                <div className="mt-3 min-h-[44px]" data-testid="google-gis-visible-button">
                  <div ref={gsiButtonHostRef} className="w-full min-w-0 overflow-hidden" aria-label="Войти через Google" />
                  {loading ? <p className="mt-2 text-sm text-slate-600">Проверяем вход Google…</p> : null}
                </div>
              ) : googleReady ? (                <button
                  type="button"
                  onClick={handleGoogle}
                  disabled={loading}
                  className="mt-3 w-full px-5 py-3 rounded-xl bg-slate-900 text-white font-semibold hover:bg-slate-800 disabled:opacity-60 disabled:cursor-not-allowed"
                >
                  {loading ? 'Открываем Google…' : 'Войти через Google'}
                </button>
              ) : rental ? (
                <p className="mt-3 text-base text-slate-600">Вход через Google сейчас недоступен. Зарегистрируйтесь или войдите по почте ниже.</p>
              ) : (
                <OnboardingNonRentalGoogleFallback demoMailto={demoMailto} />
              )}
              {googleStatus ? <p className="mt-2 text-xs text-slate-600">{googleStatus}</p> : null}
              {error ? <p role="alert" className="mt-2 text-base text-red-700">{error}</p> : null}
              <p className="mt-3 text-xs text-slate-500">
                {rental ? 'Вы вернётесь к настройке после входа.' : 'Мы создадим рабочее пространство и запустим 7‑дневный тест.'}
              </p>
            </div>

            <div id="connect-email" className="bg-white rounded-2xl border border-slate-200 p-5 scroll-mt-8">
              <div className="flex items-center justify-between">
                <p className="text-sm font-semibold text-slate-900">Email</p>
                <div className="flex items-center gap-1 p-1 rounded-xl bg-slate-100 border border-slate-200">
                  <button
                    type="button"
                    className={`text-xs px-3 py-1.5 rounded-lg border transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 focus-visible:ring-offset-2 focus-visible:ring-offset-white ${
                      mode === 'signup'
                        ? 'bg-slate-900 text-white border-slate-900'
                        : 'bg-transparent text-slate-700 border-transparent hover:bg-white hover:border-slate-200'
                    }`}
                    onClick={() => setMode('signup')}
                    disabled={loading}
                  >
                    Регистрация
                  </button>
                  <button
                    type="button"
                    className={`text-xs px-3 py-1.5 rounded-lg border transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 focus-visible:ring-offset-2 focus-visible:ring-offset-white ${
                      mode === 'login'
                        ? 'bg-slate-900 text-white border-slate-900'
                        : 'bg-transparent text-slate-700 border-transparent hover:bg-white hover:border-slate-200'
                    }`}
                    onClick={() => setMode('login')}
                    disabled={loading}
                  >
                    Вход
                  </button>
                </div>
              </div>

              <form onSubmit={handleEmailAuth} className="mt-4 space-y-3">
                <div>
                  <label htmlFor="connect-email-input" className="block text-sm font-medium text-slate-600">Электронная почта</label>
                  <input
                    id="connect-email-input"
                    name="email"
                    autoComplete="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    type="email"
                    className="mt-1 w-full px-4 py-3 rounded-xl border border-slate-200 focus:outline-none focus:ring-2 focus:ring-slate-900"
                    placeholder="you@company.ru"
                    disabled={loading}
                  />
                </div>
                <div>
                  <label htmlFor="connect-password" className="block text-sm font-medium text-slate-600">Пароль</label>
                  <input
                    id="connect-password"
                    name="password"
                    autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
                    minLength={mode === 'signup' ? 6 : undefined}
                    required
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    type="password"
                    className="mt-1 w-full px-4 py-3 rounded-xl border border-slate-200 focus:outline-none focus:ring-2 focus:ring-slate-900"
                    placeholder="Минимум 6 символов"
                    disabled={loading}
                  />
                </div>
                <button
                  type="submit"
                  disabled={loading}
                  className="w-full px-5 py-3 rounded-xl bg-white border border-slate-900 text-slate-900 font-semibold hover:bg-slate-50 disabled:opacity-60"
                >
                  {loading ? 'Подождите…' : mode === 'signup' ? (rental ? 'Создать кабинет и продолжить →' : 'Создать аккаунт и начать тест') : 'Войти и продолжить →'}
                </button>
              </form>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
