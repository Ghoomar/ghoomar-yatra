'use client';

import React, { useEffect, useRef, useState } from 'react';
import { motion, useReducedMotion } from 'motion/react';

/**
 * Pure-vector geometry builder for the 12-petal interlocking circular rosette
 * modeled directly on Ghoomar Yatra's heritage jaali pattern.
 * Zero raster/Base64 assets, zero SVG filters.
 */
function buildRosetteStarPath(cx: number, cy: number, outerR: number, innerR: number, petals = 12): string {
  const step = (Math.PI * 2) / petals;
  const parts: string[] = [];
  for (let i = 0; i < petals; i++) {
    const a1 = i * step - Math.PI / 2;
    const am = a1 + step / 2;
    const x1 = (cx + outerR * Math.cos(a1)).toFixed(1);
    const y1 = (cy + outerR * Math.sin(a1)).toFixed(1);
    const xm = (cx + innerR * Math.cos(am)).toFixed(1);
    const ym = (cy + innerR * Math.sin(am)).toFixed(1);
    parts.push(`${i === 0 ? 'M' : 'L'}${x1} ${y1}L${xm} ${ym}`);
  }
  parts.push('Z');
  return parts.join('');
}

function buildRosetteSpokesPath(cx: number, cy: number, coreR: number, outerR: number, petals = 12): string {
  const step = (Math.PI * 2) / petals;
  const parts: string[] = [];
  for (let i = 0; i < petals; i++) {
    const a = i * step - Math.PI / 2;
    const x1 = (cx + coreR * Math.cos(a)).toFixed(1);
    const y1 = (cy + coreR * Math.sin(a)).toFixed(1);
    const x2 = (cx + outerR * Math.cos(a)).toFixed(1);
    const y2 = (cy + outerR * Math.sin(a)).toFixed(1);
    parts.push(`M${x1} ${y1}L${x2} ${y2}`);
  }
  return parts.join('');
}

const TILE_R = 54;
const TILE_W = 108;
const TILE_H = 187.1; // sqrt(3) * 108 = exact hexagonal close packing

const TILE_STAR_TOP = buildRosetteStarPath(54, 46.8, 50, 35.5, 12);
const TILE_SPOKES_TOP = buildRosetteSpokesPath(54, 46.8, 12.5, 50, 12);
const TILE_STAR_BL = buildRosetteStarPath(0, 140.3, 50, 35.5, 12);
const TILE_SPOKES_BL = buildRosetteSpokesPath(0, 140.3, 12.5, 50, 12);
const TILE_STAR_BR = buildRosetteStarPath(108, 140.3, 50, 35.5, 12);
const TILE_SPOKES_BR = buildRosetteSpokesPath(108, 140.3, 12.5, 50, 12);

const HERO_STAR_OUTER = buildRosetteStarPath(120, 120, 108, 76, 12);
const HERO_STAR_INNER = buildRosetteStarPath(120, 120, 76, 52, 12);
const HERO_SPOKES = buildRosetteSpokesPath(120, 120, 22, 108, 12);

/**
 * LAYER 1 — Permanent Base Lattice (0% ongoing CPU).
 * Repeating hexagonal 12-petal jaali rosette across the warm limestone canvas
 * in antique gold (#D6AF61) and muted crimson (#98252A) at 4-5% opacity,
 * softly masked so reading columns stay crisp and calm.
 */
export function LivingJaaliLattice({ className = '' }: { className?: string }) {
  return (
    <div
      aria-hidden="true"
      className={`pointer-events-none select-none absolute inset-0 overflow-hidden ${className}`}
      style={{
        maskImage:
          'radial-gradient(ellipse 92% 88% at 50% 35%, rgba(0,0,0,0.95) 0%, rgba(0,0,0,0.6) 62%, rgba(0,0,0,0.18) 100%)',
        WebkitMaskImage:
          'radial-gradient(ellipse 92% 88% at 50% 35%, rgba(0,0,0,0.95) 0%, rgba(0,0,0,0.6) 62%, rgba(0,0,0,0.18) 100%)',
      }}
    >
      <svg
        xmlns="http://www.w3.org/2000/svg"
        className="h-full w-full"
        width="100%"
        height="100%"
      >
        <defs>
          <pattern
            id="yatra-jaali-hex-lattice"
            width={TILE_W}
            height={TILE_H}
            patternUnits="userSpaceOnUse"
          >
            {/* Row 1 centered rosette */}
            <g fill="none" stroke="#D6AF61" strokeWidth="1" strokeOpacity="0.05">
              <circle cx="54" cy="46.8" r={TILE_R} />
              <path d={TILE_STAR_TOP} />
              <path d={TILE_SPOKES_TOP} />
              <circle cx="54" cy="46.8" r="12.5" stroke="#98252A" strokeOpacity="0.042" />
            </g>
            {/* Row 2 staggered left half-rosette */}
            <g fill="none" stroke="#D6AF61" strokeWidth="1" strokeOpacity="0.05">
              <circle cx="0" cy="140.3" r={TILE_R} />
              <path d={TILE_STAR_BL} />
              <path d={TILE_SPOKES_BL} />
              <circle cx="0" cy="140.3" r="12.5" stroke="#98252A" strokeOpacity="0.042" />
            </g>
            {/* Row 2 staggered right half-rosette */}
            <g fill="none" stroke="#D6AF61" strokeWidth="1" strokeOpacity="0.05">
              <circle cx="108" cy="140.3" r={TILE_R} />
              <path d={TILE_STAR_BR} />
              <path d={TILE_SPOKES_BR} />
              <circle cx="108" cy="140.3" r="12.5" stroke="#98252A" strokeOpacity="0.042" />
            </g>
          </pattern>
        </defs>
        <rect width="100%" height="100%" fill="url(#yatra-jaali-hex-lattice)" />
      </svg>
    </div>
  );
}

/**
 * LAYER 2 — One-Time Artisan Entrance Draw-On (0% ongoing CPU after completion).
 * Crisp 12-petal architectural hero rosette that draws itself once on entry
 * via pure CSS stroke-dashoffset keyframes, then settles permanently still.
 */
export function ArchitecturalRosetteDraw({ className = '' }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 240 240"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
      className={`pointer-events-none select-none ${className}`}
    >
      <circle
        cx="120"
        cy="120"
        r="112"
        stroke="#D6AF61"
        strokeWidth="1"
        strokeOpacity="0.58"
        className="yatra-jaali-draw-ring"
      />
      <circle
        cx="120"
        cy="120"
        r="98"
        stroke="#D6AF61"
        strokeWidth="0.7"
        strokeOpacity="0.4"
        className="yatra-jaali-draw-ring"
      />
      <path
        d={HERO_STAR_OUTER}
        stroke="#D6AF61"
        strokeWidth="1"
        strokeOpacity="0.55"
        strokeLinejoin="round"
        className="yatra-jaali-draw-star"
      />
      <path
        d={HERO_STAR_INNER}
        stroke="#98252A"
        strokeWidth="0.7"
        strokeOpacity="0.32"
        strokeLinejoin="round"
        className="yatra-jaali-draw-star"
      />
      <path
        d={HERO_SPOKES}
        stroke="#D6AF61"
        strokeWidth="0.75"
        strokeOpacity="0.45"
        className="yatra-jaali-draw-spokes"
      />
      <circle
        cx="120"
        cy="120"
        r="22"
        stroke="#98252A"
        strokeWidth="0.9"
        strokeOpacity="0.45"
        className="yatra-jaali-draw-core"
      />
      <circle
        cx="120"
        cy="120"
        r="6"
        stroke="#D6AF61"
        strokeWidth="0.9"
        strokeOpacity="0.55"
        className="yatra-jaali-draw-core"
      />
    </svg>
  );
}

/**
 * LAYER 3 — Subtle Continuous Living Accents (Desktop-only, Isolated & Pause-Guarded).
 * Lives inside its own small clipped container (`contain: layout paint`), strictly
 * separated from the full-page Layer 1 lattice so repaints never touch the viewport.
 * Automatically pauses when scrolled off-screen (IntersectionObserver) or when the
 * browser tab is hidden (visibilitychange). Disabled on < 768px and reduced motion.
 */
export function LivingJaaliAccent({ className = '' }: { className?: string }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [inView, setInView] = useState(true);
  const [tabVisible, setTabVisible] = useState(true);

  useEffect(() => {
    if (typeof window === 'undefined') return;

    const handleVis = () => {
      setTabVisible(!document.hidden);
    };
    handleVis();
    document.addEventListener('visibilitychange', handleVis);

    const node = containerRef.current;
    let observer: IntersectionObserver | null = null;
    if (node && typeof IntersectionObserver !== 'undefined') {
      observer = new IntersectionObserver(
        (entries) => {
          const entry = entries[0];
          if (entry) setInView(entry.isIntersecting);
        },
        { threshold: 0.05 }
      );
      observer.observe(node);
    }

    return () => {
      document.removeEventListener('visibilitychange', handleVis);
      observer?.disconnect();
    };
  }, []);

  const pausedClass = inView && tabVisible ? '' : 'yatra-jaali-paused';

  return (
    <div
      ref={containerRef}
      aria-hidden="true"
      style={{ contain: 'layout paint' }}
      className={`hidden md:block pointer-events-none select-none overflow-hidden ${className}`}
    >
      <svg
        viewBox="0 0 240 240"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        className="h-full w-full"
      >
        <path
          d="M120 8 A112 112 0 0 1 232 120"
          stroke="#D6AF61"
          strokeWidth="1.25"
          strokeLinecap="round"
          strokeOpacity="0.6"
          className={`yatra-jaali-accent-flow ${pausedClass}`}
        />
        <path
          d="M120 232 A112 112 0 0 1 8 120"
          stroke="#98252A"
          strokeWidth="1"
          strokeLinecap="round"
          strokeOpacity="0.38"
          className={`yatra-jaali-accent-flow-slow ${pausedClass}`}
        />
        <path
          d="M120 44 A76 76 0 0 1 196 120"
          stroke="#D6AF61"
          strokeWidth="0.9"
          strokeLinecap="round"
          strokeOpacity="0.48"
          className={`yatra-jaali-accent-flow ${pausedClass}`}
        />
      </svg>
    </div>
  );
}

/**
 * Backwards-compatible alias for desktop hero panel ornament (Layer 2 + Layer 3).
 */
export function JaaliWatermark({ className = '' }: { className?: string }) {
  return (
    <div className={`pointer-events-none select-none ${className}`} aria-hidden="true">
      <ArchitecturalRosetteDraw className="h-full w-full" />
      <LivingJaaliAccent className="absolute inset-0 h-full w-full" />
    </div>
  );
}

/**
 * Signature fine-line Rajasthani ornamental hairline divider with
 * one-shot stroke-draw entrance (respects prefers-reduced-motion).
 */
export function OrnamentalDivider({
  className = '',
  delay = 0.2,
}: {
  className?: string;
  delay?: number;
}) {
  const prefersReducedMotion = useReducedMotion();

  return (
    <div
      className={`flex items-center justify-center gap-3 w-full ${className}`}
      aria-hidden="true"
    >
      <motion.div
        className="h-px flex-1 origin-right bg-gradient-to-l from-[#D6AF61]/70 via-[#E8DED0] to-transparent"
        initial={prefersReducedMotion ? { scaleX: 1, opacity: 1 } : { scaleX: 0, opacity: 0 }}
        animate={{ scaleX: 1, opacity: 1 }}
        transition={{ duration: 0.72, delay, ease: [0.22, 1, 0.36, 1] }}
      />
      <svg
        viewBox="0 0 64 24"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        className="w-16 h-6 shrink-0"
      >
        <motion.path
          d="M4 12 H18 M46 12 H60"
          stroke="#D6AF61"
          strokeWidth="1"
          strokeLinecap="round"
          initial={prefersReducedMotion ? { pathLength: 1 } : { pathLength: 0 }}
          animate={{ pathLength: 1 }}
          transition={{ duration: 0.65, delay, ease: [0.22, 1, 0.36, 1] }}
        />
        <motion.path
          d="M32 3 L38 12 L32 21 L26 12 Z"
          stroke="#D6AF61"
          strokeWidth="1.1"
          strokeLinejoin="round"
          initial={prefersReducedMotion ? { pathLength: 1 } : { pathLength: 0 }}
          animate={{ pathLength: 1 }}
          transition={{ duration: 0.75, delay: delay + 0.08, ease: [0.22, 1, 0.36, 1] }}
        />
        <motion.path
          d="M22 12 C25 7, 29 7, 32 12 C29 17, 25 17, 22 12 Z M42 12 C39 7, 35 7, 32 12 C35 17, 39 17, 42 12 Z"
          stroke="#98252A"
          strokeWidth="0.9"
          strokeOpacity="0.65"
          initial={prefersReducedMotion ? { pathLength: 1, opacity: 1 } : { pathLength: 0, opacity: 0 }}
          animate={{ pathLength: 1, opacity: 1 }}
          transition={{ duration: 0.7, delay: delay + 0.16, ease: [0.22, 1, 0.36, 1] }}
        />
        <motion.circle
          cx="32"
          cy="12"
          r="2"
          fill="#98252A"
          fillOpacity="0.82"
          initial={prefersReducedMotion ? { scale: 1, opacity: 1 } : { scale: 0, opacity: 0 }}
          animate={{ scale: 1, opacity: 1 }}
          transition={{ duration: 0.35, delay: delay + 0.32 }}
        />
      </svg>
      <motion.div
        className="h-px flex-1 origin-left bg-gradient-to-r from-[#D6AF61]/70 via-[#E8DED0] to-transparent"
        initial={prefersReducedMotion ? { scaleX: 1, opacity: 1 } : { scaleX: 0, opacity: 0 }}
        animate={{ scaleX: 1, opacity: 1 }}
        transition={{ duration: 0.72, delay, ease: [0.22, 1, 0.36, 1] }}
      />
    </div>
  );
}

/**
 * Delicate closing floral diamond crest paired with the crimson wordmark.
 */
export function ClosingMotif({ className = '' }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 40 24"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
      className={`w-10 h-6 ${className}`}
    >
      <path
        d="M2 12 H11 M29 12 H38"
        stroke="#D6AF61"
        strokeWidth="0.9"
        strokeLinecap="round"
        strokeOpacity="0.8"
      />
      <path
        d="M20 4 L25 12 L20 20 L15 12 Z"
        stroke="#D6AF61"
        strokeWidth="1"
        strokeLinejoin="round"
      />
      <circle cx="20" cy="12" r="2.2" fill="#98252A" fillOpacity="0.8" />
    </svg>
  );
}
