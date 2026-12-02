'use client';

import { useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';

export default function ResetPasswordPage() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const token = searchParams.get('token') || '';
  const [password, setPassword] = useState('');
  const [message, setMessage] = useState('');
  const [loading, setLoading] = useState(false);

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setMessage('');
    try {
      const res = await fetch('/api/auth/reset-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, password }),
      });
      const data = await res.json();
      if (!res.ok) {
        setMessage(data.message || 'Не удалось сменить пароль.');
        return;
      }
      setMessage('Пароль обновлён. Войдите с новым паролем.');
      router.replace('/ru/connect');
    } catch {
      setMessage('Ошибка сети.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 flex items-center justify-center px-4">
      <form onSubmit={onSubmit} className="max-w-md w-full bg-white border border-slate-200 rounded-2xl p-8 space-y-4">
        <h1 className="text-2xl font-bold text-slate-900">Новый пароль</h1>
        <input
          type="password"
          minLength={8}
          required
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          className="w-full rounded-lg border border-slate-300 px-3 py-2"
          placeholder="Минимум 8 символов"
        />
        <button
          type="submit"
          disabled={loading || !token}
          className="w-full py-2.5 rounded-lg bg-slate-900 text-white font-medium disabled:opacity-50"
        >
          {loading ? 'Сохраняем…' : 'Сохранить пароль'}
        </button>
        {!token ? <p className="text-sm text-red-700">Ссылка недействительна.</p> : null}
        {message ? <p className="text-sm text-slate-600">{message}</p> : null}
      </form>
    </div>
  );
}