'use client';

import { useEffect, useState } from 'react';
import { isLinksSectorEnabled } from '@/features/links/contract';
import { QueryProvider } from '@/shared/components/providers/query-provider';
import { AdvertiserPortal } from './advertiser-portal';
import { AdvertiserRealPortal } from './advertiser-real-portal';

const styles = { content: 'mx-auto w-full max-w-4xl' } as const;

export function AdvertiserWorkspace() {
  // Flag off (the default) keeps the portal exactly as it was.
  const [real, setReal] = useState<boolean | null>(null);
  useEffect(() => {
    void isLinksSectorEnabled().then(setReal, () => setReal(false));
  }, []);

  if (real === null) return null;
  return (
    <QueryProvider>
      <div className={styles.content}>{real ? <AdvertiserRealPortal /> : <AdvertiserPortal />}</div>
    </QueryProvider>
  );
}
