'use client';

import { useMemo, useState } from 'react';
import { useSession } from '@/contexts/SessionContext';

export function AccountSecuritySettings() {
  const { session, refresh } = useSession();
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [message, setMessage] = useState('');
  const [loading, setLoading] = useState(false);

  const googleLinked = useMemo(
    () => session?.auth?.identities?.some((row) => row.provider === 'google') ?? false,
    [session?.auth?.identities],
  );

  const changePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setMessage('');
    try {
      const res = await fetch('/api/auth/change-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ currentPassword, newPassword }),
      });
      const data = await res.json();
      if (!res.ok) {
        setMessage(data.message || 'Не удалось сменить пароль.');
        return;
      }
      setMessage('Пароль обновлён. Другие устройства будут разлогинены.');
      setCurrentPassword('');
      setNewPassword('');
      await refresh();
    } catch {
      setMessage('Ошибка сети.');
    } finally {
      setLoading(false);
    }
  };

  const linkGoogle = () => {
    window.location.assign('/api/auth/google/start?link=1&redirect=/dashboard/settings');
  };

  const providers = session?.auth?.loginProviders ?? [];

  return (
    <div className="space-y-8">
      <section className="bg-white rounded-xl border border-slate-200 p-7">
        <h2 className="text-xl font-bold text-slate-900">Безопасность</h2>
        <div className="mt-4 flex items-center justify-between py-3 border-b border-slate-100">
          <MotionlessEmailStatus verified={session?.auth?.emailVerified === true} email={session?.user?.email || '—'} />
        </div>
        <form className="mt-6 space-y-4" onSubmit={changePassword}>
          <h3 className="text-base font-semibold text-slate-900">Смена пароля</h3>
          <input
            type="password"
            autoComplete="current-password"
            placeholder="Текущий пароль"
            value={currentPassword}
            onChange={(e) => setCurrentPassword(e.target.value)}
            className="w-full rounded-lg border border-slate-300 px-3 py-2"
          />
          <input
            type="password"
            autoComplete="new-password"
            placeholder="Новый пароль"
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
            className="w-full rounded-lg border border-slate-300 px-3 py-2"
          />
          <button
            type="submit"
            disabled={loading}
            className="px-5 py-2.5 rounded-lg bg-slate-900 text-white font-medium disabled:opacity-50"
          >
            {loading ? 'Сохраняем…' : 'Сохранить пароль'}
          </button>
          {message ? <p className="text-sm text-slate-600">{message}</p> : null}
        </form>
      </section>

      <section className="bg-white rounded-xl border border-slate-200 p-7">
        <h2 className="text-xl font-bold text-slate-900">Способы входа</h2>
        <div className="mt-5 space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <p className="font-medium text-slate-900">Google</p>
              <p className="text-sm text-slate-500">{googleLinked ? 'Привязан' : 'Не привязан'}</p>
            </div>
            {!googleLinked ? (
              <button type="button" onClick={linkGoogle} className="text-sm font-medium text-slate-900 underline">
                Привязать
              </button>
            ) : null}
          </div>
          {providers
            .filter((p) => p.id === 'yandex' || p.id === 'vk')
            .map((p) => (
              <div key={p.id} className="flex items-center justify-between opacity-60">
                <div>
                  <p className="font-medium text-slate-900">{p.labelRu}</p>
                  <p className="text-sm text-slate-500">Скоро</p>
                </div>
                <span className="text-xs uppercase tracking-wide text-slate-400">disabled</span>
              </div>
            ))}
        </div>
      </section>
    </div>
  );
}

function MotionlessEmailStatus({ verified, email }: { verified: boolean; email: string }) {
  return (
    <div className="w-full flex items-start justify-between">
      <div>
        <p className="text-sm text-slate-500">Email</p>
        <p className="mt-1 text-base font-medium text-slate-900">{email}</p>
      </div>
      <span
        className={`text-xs font-semibold px-2 py-1 rounded-full ${
          verified ? 'bg-emerald-50 text-emerald-800' : 'bg-amber-50 text-amber-900'
        }`}
      >
        {verified ? 'Подтверждён' : 'Ожидает подтверждения'}
      </span>
    </div>
  );
}