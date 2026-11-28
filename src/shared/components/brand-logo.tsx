'use client';

import React from 'react';
import Image from 'next/image';
import { useTheme } from '@/shared/components/providers/theme-provider';

interface BrandLogoProps {
  width?: number;
  height?: number;
  className?: string;
  priority?: boolean;
  alt?: string;
}

export function BrandLogo({
  width = 585,
  height = 152,
  className,
  priority = false,
  alt = 'Radar',
}: BrandLogoProps) {
  const { isLight } = useTheme();
  const src = isLight ? '/icons/logo-header-light.png' : '/icons/logo-header.png';

  return (
    <Image
      src={src}
      alt={alt}
      width={width}
      height={height}
      priority={priority}
      className={className}
    />
  );
}
