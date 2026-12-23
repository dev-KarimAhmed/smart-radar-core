'use client';

import { useEffect, useRef, type RefObject } from 'react';

/** Calls onSeen once, after half of the element has stayed on screen for a second. */
export function useSeenOnce(ref: RefObject<HTMLElement | null>, key: string, onSeen: () => void) {
  const callback = useRef(onSeen);
  callback.current = onSeen;

  useEffect(() => {
    const node = ref.current;
    if (!node || typeof IntersectionObserver === 'undefined') return;
    let timer: number | undefined;
    const observer = new IntersectionObserver(
      ([entry]) => {
        window.clearTimeout(timer);
        if (!entry.isIntersecting || document.visibilityState !== 'visible') return;
        timer = window.setTimeout(() => {
          callback.current();
          observer.disconnect();
        }, 1000);
      },
      { threshold: 0.5 },
    );
    observer.observe(node);
    return () => {
      window.clearTimeout(timer);
      observer.disconnect();
    };
  }, [ref, key]);
}
