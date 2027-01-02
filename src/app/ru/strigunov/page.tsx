import type { Metadata } from 'next';
import { MariaNineAudience } from '@/components/ru/MariaNinePages';
export const metadata: Metadata = { title: 'Участникам сообщества Ярослава Стригунова — ASI Global', alternates: { canonical: 'https://www.asi-global.ru/ru/strigunov' } };
export default function AudienceRu(){return <MariaNineAudience audience="strigunov"/>}
