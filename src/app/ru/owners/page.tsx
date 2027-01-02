import type { Metadata } from 'next';
import { MariaNineAudience } from '@/components/ru/MariaNinePages';
export const metadata: Metadata = { title: 'Собственникам и управляющим — ASI Global', alternates: { canonical: 'https://www.asi-global.ru/ru/owners' } };
export default function AudienceRu(){return <MariaNineAudience audience="owners"/>}
