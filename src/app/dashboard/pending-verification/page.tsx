'use client';

import { useState } from 'react';
import { useSession } from '@/contexts/SessionContext';

export default function PendingVerificationPage() {
  const { session, refresh } = useSession();
  const [status, setStatus] = useState('');
  const [loading, setLoading] = useState(false);

  const resend = async () => {
    setLoading(true);
    setStatus('');
    try {
      const res = await fetch('/api/auth/resend-verification', { method: 'POST' });
      const data = await res.json();
      if (!res.ok) {
        setStatus(data.message || 'Не удалось отправить письмо.');
        return;
      }
      if (data.syntheticVerifyPath) {
        setStatus(`Письмо не отправляется в тестовом режиме. Ссылка для проверки: ${data.syntheticVerifyPath}`);
      } else {
        setStatus('Если письмо не пришло, проверьте папку «Спам».');
      }
      await refresh();
    } catch {
      setStatus('Ошибка сети.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="max-w-xl space-y-6">
      <header>
        <h1 className="text-3xl font-bold text-slate-900">Подтвердите email</h1>
        <p className="mt-2 text-lg text-slate-600 leading-relaxed">
          Мы отправили письмо на <span className="font-medium text-slate-900">{session?.user?.email}</span>.
          Полный доступ к кабинету откроется после подтверждения.
        </p>
      </header>
      <div className="bg-white rounded-xl border border-slate-200 p-6 space-y-4">
        <p className="text-slate-700">Не нашли письмо?</p>
        <button
          type="button"
          onClick={resend}
          disabled={loading}
          className="px-5 py-2.5 rounded-lg bg-slate-900 text-white font-medium disabled:opacity-50"
        >
          {loading ? 'Отправляем…' : 'Отправить ещё раз'}
        </button>
        {status ? <p className="text-sm text-slate-600">{status}</p> : null}
      </div>
    </div>
  );
}