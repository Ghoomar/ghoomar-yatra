'use client';

import React from 'react';
import { motion, useReducedMotion } from 'motion/react';

/**
 * Ultra-subtle architectural jaali / geometric floral rosette watermark
 * inspired by the repeating pattern in Yatra - Logo.png.
 * Positioned behind open negative space in the desktop ivory hero panel.
 */
export function JaaliWatermark({ className = '' }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 280 280"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
      className={`pointer-events-none select-none ${className}`}
    >
      <g stroke="#D6AF61" strokeWidth="1">
        <circle cx="140" cy="140" r="126" strokeOpacity="0.65" />
        <circle cx="140" cy="140" r="102" strokeOpacity="0.5" strokeDasharray="3 5" />
        <circle cx="140" cy="140" r="76" strokeOpacity="0.55" />
        <circle cx="140" cy="140" r="44" strokeOpacity="0.5" />
        <circle cx="140" cy="140" r="12" strokeOpacity="0.7" />
        {Array.from({ length: 12 }).map((_, i) => {
          const angle = i * 30;
          return (
            <g key={angle} transform={`rotate(${angle} 140 140)`}>
              <path
                d="M140 14 L154 58 L140 96 L126 58 Z"
                strokeOpacity="0.5"
              />
              <path
                d="M140 96 L149 116 L140 128 L131 116 Z"
                strokeOpacity="0.6"
              />
              <line x1="140" y1="14" x2="140" y2="38" strokeOpacity="0.4" />
            </g>
          );
        })}
      </g>
      <g stroke="#98252A" strokeWidth="0.75" strokeOpacity="0.32">
        <circle cx="140" cy="140" r="60" />
        <circle cx="140" cy="140" r="24" />
        {Array.from({ length: 6 }).map((_, i) => {
          const angle = i * 60 + 15;
          return (
            <g key={angle} transform={`rotate(${angle} 140 140)`}>
              <path d="M140 80 L146 92 L140 104 L134 92 Z" />
            </g>
          );
        })}
      </g>
    </svg>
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
