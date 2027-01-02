import type { Metadata } from 'next';
import { MariaNineAbout } from '@/components/ru/MariaNinePages';
export const metadata: Metadata = { title: 'О нас — ASI Global', description: 'ASI Global — автоматизация управления недвижимостью. Мария помогает познакомиться с системой.', alternates: { canonical: 'https://www.asi-global.ru/ru/about' } };
export default function AboutRu(){return <MariaNineAbout/>}
