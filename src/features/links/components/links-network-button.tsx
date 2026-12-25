'use client';

import { useState } from 'react';
import { Network } from 'lucide-react';
import { useLinksNetwork } from '../hooks/use-links-network';
import { LinksNetworkDialog } from './links-network-dialog';

const styles = {
  triggerBtn:
    'inline-flex items-center justify-center rounded-xl border border-[#14B8A6]/30 bg-[#14B8A6]/10 px-2.5 py-1.5 text-[#14F5D5] transition hover:bg-[#14B8A6]/20 cursor-pointer sm:rounded-2xl sm:px-3 sm:py-2',
  triggerIcon: 'h-4 w-4 shrink-0',
} as const;

interface LinksNetworkButtonProps {
  isArabic: boolean;
}

/** زر «شبكتي» في رأس الكابتن. Renders nothing while the links_sector_v1 flag is off. */
export function LinksNetworkButton({ isArabic }: LinksNetworkButtonProps) {
  const [open, setOpen] = useState(false);
  const state = useLinksNetwork(open);

  if (!state.enabled) return null;

  const label = isArabic ? 'شبكتي وروابط الدعوة' : 'My network and invite links';

  return (
    <>
      <button type="button" onClick={() => setOpen(true)} aria-label={label} title={label} className={styles.triggerBtn}>
        <Network className={styles.triggerIcon} />
      </button>
      <LinksNetworkDialog open={open} onOpenChange={setOpen} isArabic={isArabic} state={state} />
    </>
  );
}
