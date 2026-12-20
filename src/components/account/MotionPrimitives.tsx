'use client';

import React, { useEffect, useRef, useState } from 'react';
import Image from 'next/image';
import { motion, useReducedMotion, useScroll, useTransform } from 'motion/react';

/**
 * Word-level animated text reveal.
 * STRICTLY splits by words (never characters) so Devanagari / Hindi ligatures
 * and matras shape cleanly without broken conjuncts.
 */
export function SplitText({
  text,
  className = '',
  delay = 0.28,
  stagger = 0.065,
  as = 'span',
}: {
  text: string;
  className?: string;
  delay?: number;
  stagger?: number;
  as?: 'span' | 'h1' | 'h2' | 'p';
}) {
  const prefersReducedMotion = useReducedMotion();
  const words = React.useMemo(
    () => text.trim().split(/\s+/).filter(Boolean),
    [text]
  );

  const Tag = as;

  if (prefersReducedMotion) {
    return <Tag className={className}>{text}</Tag>;
  }

  return (
    <Tag className={className}>
      {words.map((word, index) => (
        <React.Fragment key={`${word}-${index}`}>
        <span
          className="inline-block overflow-x-visible overflow-y-hidden align-bottom"
          style={{ paddingBottom: '0.08em', marginBottom: '-0.08em' }}
        >
          <motion.span
            className="inline-block"
            initial={{ opacity: 0, y: '0.55em' }}
            animate={{ opacity: 1, y: 0 }}
            transition={{
              duration: 0.58,
              delay: delay + index * stagger,
              ease: [0.22, 1, 0.36, 1],
            }}
          >
            {word}
          </motion.span>
        </span>
        {index < words.length - 1 ? ' ' : null}
      </React.Fragment>
      ))}
    </Tag>
  );
}

/**
 * Smooth eased CountUp for loaded numeric figures.
 * Renders the exact final formatted value immediately when prefers-reduced-motion is active.
 */
export function CountUp({
  value,
  formatter,
  durationMs = 700,
  className = '',
}: {
  value: number;
  formatter?: (n: number) => string;
  durationMs?: number;
  className?: string;
}) {
  const prefersReducedMotion = useReducedMotion();
  const [displayValue, setDisplayValue] = useState<number>(prefersReducedMotion ? value : 0);

  useEffect(() => {
    if (prefersReducedMotion || durationMs <= 0) {
      setDisplayValue(value);
      return;
    }

    let rafId = 0;
    const startTime = performance.now();
    const startVal = 0;

    const tick = (now: number) => {
      const elapsed = now - startTime;
      const progress = Math.min(1, elapsed / durationMs);
      // Ease-out cubic
      const eased = 1 - Math.pow(1 - progress, 3);
      setDisplayValue(startVal + (value - startVal) * eased);
      if (progress < 1) {
        rafId = requestAnimationFrame(tick);
      } else {
        setDisplayValue(value);
      }
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [value, durationMs, prefersReducedMotion]);

  const rendered = formatter ? formatter(displayValue) : String(Math.round(displayValue));
  return <span className={className}>{rendered}</span>;
}

/**
 * Courtyard hero photograph with soft reveal mask, gentle initial scale settle
 * (1.04 -> 1.0), and subtle desktop-only scroll-linked depth.
 * Uses Next.js 16 `preload` prop (never deprecated `priority`).
 */
export function CourtyardParallaxImage({
  src,
  alt,
  className = '',
  imageClassName = '',
}: {
  src: string;
  alt: string;
  className?: string;
  imageClassName?: string;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const prefersReducedMotion = useReducedMotion();
  const [isDesktop, setIsDesktop] = useState(false);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const mq = window.matchMedia('(min-width: 1180px)');
    const sync = () => setIsDesktop(mq.matches);
    sync();
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, []);

  const { scrollYProgress } = useScroll({
    target: containerRef,
    offset: ['start start', 'end start'],
  });

  const parallaxY = useTransform(scrollYProgress, [0, 1], ['0%', '6%']);
  const enableParallax = isDesktop && !prefersReducedMotion;

  return (
    <div ref={containerRef} className={`relative overflow-hidden bg-[#EAE2D3] ${className}`}>
      <motion.div
        className={`absolute inset-x-0 ${enableParallax ? '-inset-y-[6%]' : 'inset-y-0'}`}
        style={enableParallax ? { y: parallaxY } : undefined}
      >
        <motion.div
          className="relative h-full w-full"
          initial={
            prefersReducedMotion
              ? { opacity: 1, scale: 1 }
              : { opacity: 0.72, scale: 1.04 }
          }
          animate={{ opacity: 1, scale: 1 }}
          transition={{ duration: 0.95, ease: [0.22, 1, 0.36, 1] }}
        >
          <Image
            src={src}
            alt={alt}
            fill
            preload
            decoding="sync"
            sizes="(max-width: 639px) 560px, (max-width: 1023px) 768px, 820px"
            className={`object-cover ${imageClassName}`}
          />
        </motion.div>
      </motion.div>

      {/* Barely perceptible warm film grain texture */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 opacity-[0.03] mix-blend-soft-light"
        style={{
          backgroundImage:
            'radial-gradient(rgba(41,35,31,0.75) 0.55px, transparent 0.55px)',
          backgroundSize: '3px 3px',
        }}
      />
    </div>
  );
}
