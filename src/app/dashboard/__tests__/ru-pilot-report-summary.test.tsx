import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { RuCommercialPilotReport } from '@/lib/ru-commercial-pilot/lifecycle';
import DashboardPage from '../page';
const fixture = vi.hoisted(() => ({ report: null as RuCommercialPilotReport | null }));
vi.mock('@/contexts/SessionContext', () => ({ useSession: () => ({ session: {
  user: { id: 'user-A' }, account: { name: 'Test A' }, ruCommercialPilot: { status: 'report_ready', report: fixture.report }
} }) }));
vi.mock('@/components/booking-ops/ExceptionOnlySummary', () => ({ ExceptionOnlySummary: () => null }));
vi.mock('next/link', () => ({ default: ({ children }: { children: React.ReactNode }) => <span>{children}</span> }));
describe('existing dashboard report rendering', () => {
  it('does not render a fabricated report if evidence is missing', () => {
    fixture.report = null;
    expect(renderToStaticMarkup(<DashboardPage />)).not.toContain('Итоговый отчёт 14-дневного пилота');
  });
  it('renders the actual saved report in the existing cabinet including zero values', () => {
    fixture.report = { version:1, accountId:'a',propertyId:'fixture-property',windowStart:'2026-03-01T00:00:00.000Z',windowEnd:'2026-03-15T00:00:00.000Z',generatedAt:'2026-03-16T00:00:00.000Z',coverage:'canonical_records_created_during_pilot',metrics:{ bookingRecordsCreated:7,guestConversationsCreated:3,guestUserTurns:12,guestAssistantTurns:9,guestOperatorTurns:0 } };
    const html = renderToStaticMarkup(<DashboardPage />);
    expect(html).toContain('Итоговый отчёт 14-дневного пилота');
    expect(html).toContain('fixture-property');
    expect(html).toContain('01.03.2026');
    expect(html).toContain('15.03.2026');
    expect(html).toContain('<dd>7</dd>');
    expect(html).toContain('<dd>0</dd>');
  });
});
