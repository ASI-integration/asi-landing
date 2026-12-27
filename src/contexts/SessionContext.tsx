'use client';

import { startEffectLoad } from '@/lib/client/effect-load';
import { createContext, useRef, useContext, useState, useCallback, useEffect } from 'react';
import { readResponseJson } from '@/lib/safeResponseJson';
import type { OwnerProperty } from '@/lib/cabinet/owner-scope';
import type { RuCommercialPilotReport } from '@/lib/ru-commercial-pilot/lifecycle';

type Session = {
  user: { id: string; email: string };
  subscription: { status: string } | null;
  account: {
    id: string;
    name: string;
    plan_code: string;
    subscription_status: string;
    trial_started_at: string | null;
    trial_ends_at: string | null;
    lifecycle_status?: string | null;
    card_verified_at?: string | null;
    integration_started_at?: string | null;
    integration_ready_at?: string | null;
    billing_started_at?: string | null;
  } | null;
  ownerProperties?: OwnerProperty[] | null;
  selectedPropertyId?: string | null;
  primaryOwnerAccountId?: string | null;
  ruCommercialPilot?: {
    propertyId: string;
    accountId: string;
    status: string;
    pilot_started_at: string | null;
    pilot_ends_at: string | null;
    report?: RuCommercialPilotReport | null;
  } | null;
  isCrmOperator?: boolean;
  isDevelopmentOwner?: boolean;
};

const SessionContext = createContext<{
  session: Session | null;
  loading: boolean;
  refresh: () => Promise<void>;
} | null>(null);

export function SessionProvider({ children, selection = '' }: { children: React.ReactNode; selection?: string }) {
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState(true);

  const generation = useRef(0);
  const refresh = useCallback(async (signal?: AbortSignal) => {
    const current = ++generation.current;
    try {
      const res = await fetch('/api/auth/session' + selection, { cache: 'no-store', signal });
      const data = await readResponseJson(res, {
        user: null as Session['user'] | null,
        subscription: null as Session['subscription'] | null,
        account: null as Session['account'] | null,
        ownerProperties: undefined as Session['ownerProperties'],
        selectedPropertyId: null as Session['selectedPropertyId'],
        primaryOwnerAccountId: null as Session['primaryOwnerAccountId'],
        ruCommercialPilot: null as Session['ruCommercialPilot'],
        isCrmOperator: false,
        isDevelopmentOwner: false,
      });
      if (signal?.aborted || current !== generation.current) return;
      if (res.ok && data.user) {
        setSession({
          user: data.user,
          subscription: data.subscription,
          account: data.account ?? null,
          ownerProperties: data.ownerProperties,
          selectedPropertyId: data.selectedPropertyId,
          primaryOwnerAccountId: data.primaryOwnerAccountId,
          ruCommercialPilot: data.ruCommercialPilot ?? null,
          isCrmOperator: data.isCrmOperator === true,
          isDevelopmentOwner: data.isDevelopmentOwner === true,
        });
      } else {
        setSession(null);
      }
    } catch {
      if (!signal?.aborted && current === generation.current) setSession(null);
    }
  }, [selection]);

  useEffect(() => startEffectLoad(async signal => {
    await refresh(signal);
    if (!signal.aborted) setLoading(false);
  }), [refresh]);

  return (
    <SessionContext.Provider value={{ session, loading, refresh }}>
      {children}
    </SessionContext.Provider>
  );
}

export function useSession() {
  const ctx = useContext(SessionContext);
  if (!ctx) throw new Error('useSession must be used within SessionProvider');
  return ctx;
}
