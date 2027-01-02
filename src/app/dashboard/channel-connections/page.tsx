import { redirect } from 'next/navigation';
import { ChannelConnectionsPanel } from '@/components/dashboard/ChannelConnectionsPanel';
import { ChannelManagerConnectionFlow } from '@/components/dashboard/ChannelManagerConnectionFlow';
import RentalTopic from '@/components/ru/RentalTopic';
import { RentalConnectionFlow } from '@/components/dashboard/RentalConnectionFlow';
import { getSession, isSessionSecretConfigured } from '@/lib/auth';
import { getRuLegalOnboardingStateForUser } from '@/lib/ru-legal';

type PageProps = {
  searchParams?: Promise<{
    contactId?: string;
    objectId?: string;
    source?: string;
    setup?: string;
    slot?: string;
  }>;
};

export default async function ChannelConnectionsPage({ searchParams: pendingQuery }: PageProps) {
  const searchParams = await pendingQuery;
  if (searchParams?.setup === '1') {
    if (!isSessionSecretConfigured()) redirect('/ru/legal-onboarding');
    const session = await getSession();
    if (!session.userId) redirect('/ru/legal-onboarding');
    const legal = await getRuLegalOnboardingStateForUser(session.userId);
    if (!legal?.complete) redirect('/ru/legal-onboarding');
    return <><RentalTopic /><RentalConnectionFlow key={searchParams.slot??"first"} slot={searchParams.slot} /></>;
  }
  const contactId = searchParams?.contactId?.trim() ?? '';
  const objectId = searchParams?.objectId?.trim() ?? '';
  const source = searchParams?.source?.trim() || 'dashboard';

  if (contactId && objectId) {
    return (
      <div className="space-y-10">
        <ChannelManagerConnectionFlow contactId={contactId} objectId={objectId} source={source} />
        <details className="rounded-xl border border-slate-200 bg-slate-50 p-4">
          <summary className="cursor-pointer text-sm font-medium text-slate-600">
            Справка по подключениям каналов
          </summary>
          <div className="mt-4">
            <ChannelConnectionsPanel compact />
          </div>
        </details>
      </div>
    );
  }

  return <ChannelConnectionsPanel />;
}
