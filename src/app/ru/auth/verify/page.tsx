'use client';

import { useEffect, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';

export default function VerifyEmailPage() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const [message, setMessage] = useState('Подтверждаем email…');

  useEffect(() => {
    const token = searchParams.get('token')?.trim();
    if (!token) {
      setMessage('Ссылка недействительна.');
      return;
    }
    (async () => {
      const res = await fetch('/api/auth/verify-email', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token }),
      });
      const data = await res.json();
      if (!res.ok) {
        setMessage(data.message || 'Не удалось подтвердить email.');
        return;
      }
      setMessage('Email подтверждён. Перенаправляем…');
      router.replace('/ru/legal-onboarding');
    })();
  }, [searchParams, router]);

  return (
    <div className="min-h-screen bg-slate-50 flex items-center justify-center px-4">
      <div className="max-w-md w-full bg-white border border-slate-200 rounded-2xl p-8">
        <p className="text-slate-800">{message}</p>
      </div>
    </div>
  );
}