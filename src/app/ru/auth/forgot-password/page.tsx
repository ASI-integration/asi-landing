'use client';

import { useState } from 'react';

export default function ForgotPasswordPage() {
  const [email, setEmail] = useState('');
  const [message, setMessage] = useState('');
  const [loading, setLoading] = useState(false);

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setMessage('');
    try {
      const res = await fetch('/api/auth/forgot-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email }),
      });
      const data = await res.json();
      setMessage(data.message || 'Готово.');
    } catch {
      setMessage('Ошибка сети.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 flex items-center justify-center px-4">
      <form onSubmit={onSubmit} className="max-w-md w-full bg-white border border-slate-200 rounded-2xl p-8 space-y-4">
        <h1 className="text-2xl font-bold text-slate-900">Восстановление пароля</h1>
        <p className="text-slate-600">Укажите email. Если аккаунт есть, мы отправим ссылку.</p>
        <input
          type="email"
          required
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          className="w-full rounded-lg border border-slate-300 px-3 py-2"
          placeholder="you@company.ru"
        />
        <button
          type="submit"
          disabled={loading}
          className="w-full py-2.5 rounded-lg bg-slate-900 text-white font-medium disabled:opacity-50"
        >
          {loading ? 'Отправляем…' : 'Отправить ссылку'}
        </button>
        {message ? <p className="text-sm text-slate-600">{message}</p> : null}
        <a href="/ru/connect" className="block text-center text-sm text-slate-600 underline">
          Вернуться ко входу
        </a>
      </form>
    </div>
  );
}