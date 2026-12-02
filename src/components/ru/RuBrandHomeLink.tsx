import Link from 'next/link';
import { BrandLogoMark } from '@/components/brand';

/** Logo + wordmark linking to the RU marketing homepage. */
export function RuBrandHomeLink({
  size = 28,
  label = 'ASI Global',
  className = '',
}: {
  size?: number;
  label?: string;
  className?: string;
}) {
  return (
    <Link
      href="/ru"
      className={`inline-flex items-center gap-3 text-asi-navy transition-colors hover:text-asi-navy/85 ${className}`}
    >
      <BrandLogoMark size={size} />
      <span className="font-serif text-lg sm:text-xl tracking-tight">{label}</span>
    </Link>
  );
}