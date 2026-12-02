'use client';

export default function CheckEmailPage() {
  return (
    <div className="min-h-screen bg-slate-50 flex items-center justify-center px-4">
      <div className="max-w-lg w-full bg-white border border-slate-200 rounded-2xl p-8 space-y-4">
        <h1 className="text-2xl font-bold text-slate-900">Проверьте почту</h1>
        <p className="text-slate-600 leading-relaxed">
          Мы отправили ссылку для подтверждения. После перехода по ней откроется полный доступ к кабинету.
        </p>
        <a href="/dashboard/pending-verification" className="inline-block text-slate-900 font-medium underline">
          Перейти в кабинет
        </a>
      </div>
    </div>
  );
}