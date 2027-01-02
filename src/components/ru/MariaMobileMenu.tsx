'use client';

import type { ReactNode } from 'react';

export default function MariaMobileMenu({ children }: { children: ReactNode }) {
  return <details className="menu" onClick={event => {
    if (event.target instanceof Element && event.target.closest('a[href]')) {
      event.currentTarget.open = false;
    }
  }}>{children}</details>;
}
