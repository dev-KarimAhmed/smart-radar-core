'use client';

import type { PropsWithChildren } from 'react';
import { AppProviders } from '@/shared/components/providers/app-providers';
import { LinksInviteListener } from '@/features/links/components/contract';

const styles = {} as const;

void styles;

export function Providers({ children }: PropsWithChildren) {
  return (
    <AppProviders>
      <LinksInviteListener />
      {children}
    </AppProviders>
  );
}
