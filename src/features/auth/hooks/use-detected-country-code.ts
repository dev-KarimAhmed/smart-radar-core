'use client';

import { useEffect, useState } from 'react';

const DETECTED_COUNTRY_STORAGE_KEY = 'radar_detected_country_code';

const TIMEZONE_TO_ISO: Record<string, string> = {
  'Africa/Cairo': 'EG',
  'Asia/Amman': 'JO',
  'Asia/Dubai': 'AE',
  'Asia/Kuwait': 'KW',
  'Asia/Qatar': 'QA',
  'Asia/Bahrain': 'BH',
  'Asia/Muscat': 'OM',
  'Asia/Baghdad': 'IQ',
  'Asia/Beirut': 'LB',
  'Asia/Damascus': 'SY',
  'Asia/Gaza': 'PS',
  'Asia/Hebron': 'PS',
  'Africa/Tunis': 'TN',
  'Africa/Casablanca': 'MA',
  'Africa/Algiers': 'DZ',
  'Africa/Tripoli': 'LY',
  'Africa/Khartoum': 'SD',
  'Asia/Aden': 'YE',
};

function normalizeSafeIso2(raw: unknown): string | null {
  const code = String(raw || '').trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(code) || code === 'SA') return null;
  return code;
}

export function detectCountryFromBrowserHints(): string | null {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (tz && TIMEZONE_TO_ISO[tz]) {
      return TIMEZONE_TO_ISO[tz];
    }
  } catch {}

  if (typeof navigator !== 'undefined' && navigator.language) {
    const parts = navigator.language.split(/[-_]/);
    if (parts.length >= 2) {
      return normalizeSafeIso2(parts[1]);
    }
  }

  return null;
}

/**
 * Best-effort country detection for defaulting the phone placeholder and signup
 * country selector: uses instant browser timezone/locale hints + cached session
 * value + resilient multi-provider GeoIP lookup.
 */
export function useDetectedCountryCode(): string | null {
  const [detectedCountryCode, setDetectedCountryCode] = useState<string | null>(null);

  useEffect(() => {
    let active = true;

    let cached: string | null = null;
    try {
      cached = normalizeSafeIso2(window.sessionStorage.getItem(DETECTED_COUNTRY_STORAGE_KEY));
    } catch {}

    const instantHint = cached || detectCountryFromBrowserHints();
    if (instantHint && active) {
      setDetectedCountryCode(instantHint);
    }
    if (cached) return () => { active = false; };

    async function fetchGeoIpCountry(): Promise<string | null> {
      const providers: Array<{ url: string; pick: (data: any) => unknown }> = [
        { url: 'https://api.country.is/', pick: (d) => d?.country },
        { url: 'https://ipwho.is/', pick: (d) => (d?.success !== false ? d?.country_code : null) },
        { url: 'https://ipapi.co/json/', pick: (d) => d?.country_code || d?.country },
      ];

      for (const provider of providers) {
        try {
          const response = await fetch(provider.url, { cache: 'no-store' });
          if (!response.ok) continue;
          const payload = await response.json();
          const code = normalizeSafeIso2(provider.pick(payload));
          if (code) return code;
        } catch {
          // Try next GeoIP provider cleanly
        }
      }
      return null;
    }

    void fetchGeoIpCountry().then((code) => {
      if (!active || !code) return;
      setDetectedCountryCode(code);
      try {
        window.sessionStorage.setItem(DETECTED_COUNTRY_STORAGE_KEY, code);
      } catch {}
    });

    return () => {
      active = false;
    };
  }, []);

  return detectedCountryCode;
}
