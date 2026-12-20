'use client';

import React from 'react';
import { Mail, MessageCircle } from 'lucide-react';
import { BYNCOM_OFFICIAL_SOCIAL_LINKS } from '@/lib/constants';

interface AdSocialLinksRowProps {
  ad: any;
  whatsappMessage?: string;
}

export function AdSocialLinksRow({ ad, whatsappMessage }: AdSocialLinksRowProps) {
  const facebookUrl =
    String(ad?.facebookUrl || ad?.targeting?.facebookUrl || '').trim() ||
    BYNCOM_OFFICIAL_SOCIAL_LINKS.facebook;
  const instagramUrl =
    String(ad?.instagramUrl || ad?.targeting?.instagramUrl || '').trim() ||
    BYNCOM_OFFICIAL_SOCIAL_LINKS.instagram;
  const whatsappRaw = String(
    ad?.whatsapp || ad?.targeting?.whatsapp || ad?.advertiserData?.whatsapp || '',
  ).trim();
  const whatsappDigits = whatsappRaw.replace(/[^0-9]/g, '');
  const email =
    String(ad?.email || ad?.targeting?.email || '').trim() ||
    'Bynkcominfo@gmail.com';
  const msgQuery = whatsappMessage ? `?text=${encodeURIComponent(whatsappMessage)}` : '';

  return (
    <div className="flex items-center justify-center gap-3 pt-1">
      <a
        href={facebookUrl}
        target="_blank"
        rel="noopener noreferrer"
        aria-label="Facebook"
        onClick={(e) => e.stopPropagation()}
        className="flex h-10 w-10 items-center justify-center rounded-2xl border border-white/15 bg-[#111827] text-white transition hover:border-[#1877F2] hover:text-[#1877F2]"
      >
        <svg viewBox="0 0 24 24" className="h-4 w-4 fill-current">
          <path d="M13.5 22v-8h2.7l.4-3h-3.1V9.1c0-.9.3-1.5 1.6-1.5h1.6V5c-.3 0-1.3-.1-2.4-.1-2.4 0-4 1.4-4 4.1V11H8v3h2.3v8h3.2z" />
        </svg>
      </a>

      {whatsappDigits && (
        <a
          href={`https://wa.me/${whatsappDigits}${msgQuery}`}
          target="_blank"
          rel="noopener noreferrer"
          aria-label="WhatsApp"
          onClick={(e) => e.stopPropagation()}
          className="flex h-10 w-10 items-center justify-center rounded-2xl border border-white/15 bg-[#111827] text-white transition hover:border-[#25D366] hover:text-[#25D366]"
        >
          <MessageCircle className="h-4 w-4" />
        </a>
      )}

      <a
        href={instagramUrl}
        target="_blank"
        rel="noopener noreferrer"
        aria-label="Instagram"
        onClick={(e) => e.stopPropagation()}
        className="flex h-10 w-10 items-center justify-center rounded-2xl border border-white/15 bg-[#111827] text-white transition hover:border-[#E4405F] hover:text-[#E4405F]"
      >
        <svg viewBox="0 0 24 24" className="h-4 w-4 fill-none stroke-current" strokeWidth="2">
          <rect x="3" y="3" width="18" height="18" rx="5" />
          <circle cx="12" cy="12" r="4" />
          <circle cx="17.5" cy="6.5" r="1" fill="currentColor" />
        </svg>
      </a>

      <a
        href={`mailto:${email}`}
        aria-label="Email"
        onClick={(e) => e.stopPropagation()}
        className="flex h-10 w-10 items-center justify-center rounded-2xl border border-white/15 bg-[#111827] text-white transition hover:border-[#14F5D5] hover:text-[#14F5D5]"
      >
        <Mail className="h-4 w-4" />
      </a>
    </div>
  );
}
