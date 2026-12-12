'use client';

import { useEffect, useState } from 'react';
import type { AdLayoutMode } from '../components/ad-stage-controls';

const STORAGE_KEY = 'radar_ads_layout_mode';

export function useAdStagePreferences() {
  const [layoutMode, setLayoutMode] = useState<AdLayoutMode>('river');
  const [isPaused, setIsPaused] = useState(false);

  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(STORAGE_KEY);
      if (saved === 'river' || saved === 'layers') setLayoutMode(saved);
    } catch {
      // ignore storage errors
    }
  }, []);

  const handleLayoutChange = (mode: AdLayoutMode) => {
    setLayoutMode(mode);
    try {
      window.localStorage.setItem(STORAGE_KEY, mode);
    } catch {
      // ignore storage errors
    }
  };

  const togglePause = () => setIsPaused((prev) => !prev);

  return { layoutMode, handleLayoutChange, isPaused, togglePause };
}
