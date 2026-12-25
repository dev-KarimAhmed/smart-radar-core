'use client';

import React, { useEffect, useRef, useState } from 'react';
import { Play, Volume2, VolumeX } from 'lucide-react';

interface SectorVideoPlayerProps {
  videoUrl: string;
  isTakeoverOpen?: boolean;
  autoPlayOnView?: boolean;
  onEnded?: () => void;
  onAspectRatio?: (ratio: string) => void;
}

let currentlyPlayingVideo: HTMLVideoElement | null = null;

function claimSingleVideoPlayback(el: HTMLVideoElement) {
  if (currentlyPlayingVideo && currentlyPlayingVideo !== el) {
    try {
      currentlyPlayingVideo.pause();
      currentlyPlayingVideo.muted = true;
    } catch {}
  }
  currentlyPlayingVideo = el;
}

export function SectorVideoPlayer({ videoUrl, isTakeoverOpen = false, autoPlayOnView = true, onEnded, onAspectRatio }: SectorVideoPlayerProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const userPausedRef = useRef(false);
  const isInViewRef = useRef(false);
  const isTakeoverOpenRef = useRef(isTakeoverOpen);
  isTakeoverOpenRef.current = isTakeoverOpen;
  const autoPlayOnViewRef = useRef(autoPlayOnView);
  autoPlayOnViewRef.current = autoPlayOnView;
  const [isPlaying, setIsPlaying] = useState(false);
  const [isMuted, setIsMuted] = useState(true);

  const playVideoSafely = (el: HTMLVideoElement) => {
    claimSingleVideoPlayback(el);
    el.muted = false;
    void el.play().then(() => {
      setIsMuted(false);
      setIsPlaying(true);
    }).catch(() => {
      el.muted = true;
      setIsMuted(true);
      void el.play().then(() => setIsPlaying(true)).catch(() => undefined);
    });
  };

  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    if (isTakeoverOpen) {
      el.pause();
      el.muted = true;
      setIsMuted(true);
      setIsPlaying(false);
    } else if (autoPlayOnViewRef.current && isInViewRef.current && !userPausedRef.current) {
      playVideoSafely(el);
    }
  }, [isTakeoverOpen]);

  useEffect(() => {
    userPausedRef.current = false;
    const el = videoRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;

    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (!entry) return;

        if (!entry.isIntersecting || entry.intersectionRatio < 0.05) {
          isInViewRef.current = false;
          userPausedRef.current = false;
          el.pause();
          el.muted = true;
          setIsMuted(true);
          setIsPlaying(false);
          return;
        }

        if (entry.intersectionRatio >= 0.85) {
          isInViewRef.current = true;
          if (autoPlayOnViewRef.current && !userPausedRef.current && !isTakeoverOpenRef.current) {
            playVideoSafely(el);
          }
        }
      },
      { threshold: [0, 0.05, 0.85, 1] },
    );

    observer.observe(el);
    const settleTimer = window.setTimeout(() => {
      if (el.paused && autoPlayOnViewRef.current && !userPausedRef.current && !isTakeoverOpenRef.current) {
        const rect = el.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0 && rect.top < window.innerHeight && rect.bottom > 0) {
          isInViewRef.current = true;
          playVideoSafely(el);
        }
      }
    }, 480);

    return () => {
      window.clearTimeout(settleTimer);
      observer.disconnect();
      el.pause();
      el.muted = true;
      if (currentlyPlayingVideo === el) currentlyPlayingVideo = null;
    };
  }, [videoUrl]);

  const handleTogglePlay = (e: React.MouseEvent) => {
    e.stopPropagation();
    const el = videoRef.current;
    if (!el) return;

    if (el.paused) {
      userPausedRef.current = false;
      claimSingleVideoPlayback(el);
      el.muted = false;
      void el.play().then(() => {
        setIsMuted(false);
        setIsPlaying(true);
      }).catch(() => {
        el.muted = true;
        setIsMuted(true);
        void el.play().then(() => setIsPlaying(true)).catch(() => undefined);
      });
    } else {
      userPausedRef.current = true;
      el.pause();
      el.muted = true;
      setIsMuted(true);
      setIsPlaying(false);
    }
  };

  const handleToggleMute = (e: React.MouseEvent) => {
    e.stopPropagation();
    const el = videoRef.current;
    if (!el) return;
    el.muted = !el.muted;
    setIsMuted(el.muted);
  };

  return (
    <div
      onClick={handleTogglePlay}
      className="relative z-[1] h-full w-full max-h-full max-w-full rounded-[inherit] overflow-hidden cursor-pointer bg-[#0B0F19]"
    >
      <video
        ref={videoRef}
        src={`${videoUrl}#t=0.1`}
        playsInline
        loop={!onEnded}
        preload="auto"
        onEnded={onEnded}
        onLoadedMetadata={(e) => {
          const v = e.currentTarget;
          if (v.videoWidth > 0 && v.videoHeight > 0 && onAspectRatio) {
            onAspectRatio(`${v.videoWidth} / ${v.videoHeight}`);
          }
        }}
        onPlay={(e) => {
          claimSingleVideoPlayback(e.currentTarget);
          setIsPlaying(true);
        }}
        onPause={(e) => {
          if (currentlyPlayingVideo === e.currentTarget) currentlyPlayingVideo = null;
          setIsPlaying(false);
        }}
        className="h-full w-full bg-[#0B0F19] object-cover p-0"
      />

      {!isPlaying && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/25 transition-colors duration-300 group-hover:bg-black/15">
          <span className="flex h-12 w-12 items-center justify-center rounded-full border border-white/25 bg-[#0B0F19]/80 text-[#14F5D5] shadow-[0_8px_24px_rgba(0,0,0,0.5)] backdrop-blur-md transition-transform duration-300 group-hover:scale-110">
            <Play className="h-5 w-5 fill-[#14F5D5] translate-x-[1px]" />
          </span>
        </div>
      )}

      {isPlaying && (
        <button
          type="button"
          onClick={handleToggleMute}
          aria-label={isMuted ? 'Unmute' : 'Mute'}
          className="absolute top-3 end-3 z-10 flex h-8 w-8 items-center justify-center rounded-full border border-white/20 bg-black/60 text-white backdrop-blur-md hover:border-[#14F5D5]"
        >
          {isMuted ? <VolumeX className="h-3.5 w-3.5" /> : <Volume2 className="h-3.5 w-3.5 text-[#14F5D5]" />}
        </button>
      )}
    </div>
  );
}
