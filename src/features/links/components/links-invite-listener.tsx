'use client';

import { useLinksInviteListener } from '../hooks/use-links-invite-listener';

const styles = {} as const;

void styles;

/** Mounted once inside the app providers; renders nothing. */
export function LinksInviteListener() {
  useLinksInviteListener();
  return null;
}
