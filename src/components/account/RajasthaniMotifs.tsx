'use client';

import React, { useEffect, useRef } from 'react';
import { motion, useReducedMotion } from 'motion/react';

// ============================================================================
// SINGLE SOURCE OF TRUTH — 12-PETAL HEXAGONAL ROSETTE LATTICE GEOMETRY
// Shared identically between static Layer 1 SVG and live Layer 2/3 Canvas.
// ============================================================================

export const JAALI_TILE_W = 108;
export const JAALI_OUTER_R = 54;
export const JAALI_ROW_H = Number(((Math.sqrt(3) / 2) * JAALI_TILE_W).toFixed(2)); // 93.53
export const JAALI_TILE_H = Number((JAALI_ROW_H * 2).toFixed(2)); // 187.06
export const JAALI_STAR_OUTER_R = 50;
export const JAALI_STAR_INNER_R = 35.5;
export const JAALI_CORE_R = 12.5;
export const JAALI_PETALS = 12;

export const JAALI_COLORS = {
  gold: '#C48826',
  bronze: '#9C6B2F',
  crimson: '#98252A',
  latticeBronze: '#9C7242',
  rosetteGold: '#B07D32',
} as const;

type Point = readonly [number, number];

export type JaaliSegmentKind = 'ring' | 'star' | 'spoke' | 'core' | 'bridge';

export interface JaaliLatticeSegment {
  points: Point[];
  kind: JaaliSegmentKind;
  cx: number;
  cy: number;
}

function buildCirclePoints(
  cx: number,
  cy: number,
  r: number,
  steps: number,
  startAngle = -Math.PI / 2,
  sweepAngle = Math.PI * 2
): Point[] {
  const pts: Point[] = [];
  for (let i = 0; i <= steps; i++) {
    const a = startAngle + (sweepAngle * i) / steps;
    pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
  }
  return pts;
}

function buildStarPoints(
  cx: number,
  cy: number,
  outerR: number,
  innerR: number,
  petals = JAALI_PETALS
): Point[] {
  const step = (Math.PI * 2) / petals;
  const pts: Point[] = [];
  for (let i = 0; i < petals; i++) {
    const a1 = i * step - Math.PI / 2;
    const am = a1 + step / 2;
    pts.push([cx + outerR * Math.cos(a1), cy + outerR * Math.sin(a1)]);
    pts.push([cx + innerR * Math.cos(am), cy + innerR * Math.sin(am)]);
  }
  pts.push(pts[0]);
  return pts;
}

function buildRosetteStarPath(
  cx: number,
  cy: number,
  outerR: number,
  innerR: number,
  petals = JAALI_PETALS
): string {
  const pts = buildStarPoints(cx, cy, outerR, innerR, petals);
  return pts
    .map(([x, y], idx) =>
      idx === pts.length - 1
        ? 'Z'
        : `${idx === 0 ? 'M' : 'L'}${x.toFixed(1)} ${y.toFixed(1)}`
    )
    .join('');
}

function buildRosetteSpokesPath(
  cx: number,
  cy: number,
  coreR: number,
  outerR: number,
  petals = JAALI_PETALS
): string {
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

// Precompute static SVG pattern paths from the exact shared constants
const PATTERN_CX_TOP = JAALI_TILE_W / 2; // 54
const PATTERN_CY_TOP = JAALI_ROW_H / 2; // 46.77
const PATTERN_CY_BOT = PATTERN_CY_TOP + JAALI_ROW_H; // 140.3

const TILE_STAR_TOP = buildRosetteStarPath(
  PATTERN_CX_TOP,
  PATTERN_CY_TOP,
  JAALI_STAR_OUTER_R,
  JAALI_STAR_INNER_R
);
const TILE_SPOKES_TOP = buildRosetteSpokesPath(
  PATTERN_CX_TOP,
  PATTERN_CY_TOP,
  JAALI_CORE_R,
  JAALI_STAR_OUTER_R
);
const TILE_STAR_BL = buildRosetteStarPath(
  0,
  PATTERN_CY_BOT,
  JAALI_STAR_OUTER_R,
  JAALI_STAR_INNER_R
);
const TILE_SPOKES_BL = buildRosetteSpokesPath(
  0,
  PATTERN_CY_BOT,
  JAALI_CORE_R,
  JAALI_STAR_OUTER_R
);
const TILE_STAR_BR = buildRosetteStarPath(
  JAALI_TILE_W,
  PATTERN_CY_BOT,
  JAALI_STAR_OUTER_R,
  JAALI_STAR_INNER_R
);
const TILE_SPOKES_BR = buildRosetteSpokesPath(
  JAALI_TILE_W,
  PATTERN_CY_BOT,
  JAALI_CORE_R,
  JAALI_STAR_OUTER_R
);

// Desktop ivory hero rosette geometry (240x240 viewBox)
const HERO_STAR_OUTER = buildRosetteStarPath(120, 120, 108, 76, JAALI_PETALS);
const HERO_STAR_INNER = buildRosetteStarPath(120, 120, 76, 52, JAALI_PETALS);
const HERO_SPOKES = buildRosetteSpokesPath(120, 120, 22, 108, JAALI_PETALS);

/**
 * Generates exact hexagonal lattice polyline segments aligned pixel-for-pixel
 * with the SVG `<pattern id="yatra-jaali-hex-lattice">` background.
 * Includes rings, 12-point stars, radial spoke sweeps, inner medallions, and
 * tangent cross-rosette bridge arcs connecting adjacent circles.
 */
export function buildJaaliLatticeSegments(
  width: number,
  height: number
): JaaliLatticeSegment[] {
  const segments: JaaliLatticeSegment[] = [];
  if (width <= 0 || height <= 0) return segments;

  const maxRow = Math.ceil((height + JAALI_OUTER_R) / JAALI_ROW_H);
  const maxCol = Math.ceil((width + JAALI_TILE_W) / JAALI_TILE_W);

  for (let row = 0; row <= maxRow; row++) {
    const isOdd = row % 2 === 1;
    const cy = PATTERN_CY_TOP + row * JAALI_ROW_H;
    const colOffset = isOdd ? 0 : JAALI_TILE_W / 2;

    for (let col = -1; col <= maxCol; col++) {
      const cx = colOffset + col * JAALI_TILE_W;
      if (
        cx + JAALI_OUTER_R < -12 ||
        cx - JAALI_OUTER_R > width + 12 ||
        cy + JAALI_OUTER_R < -12 ||
        cy - JAALI_OUTER_R > height + 12
      ) {
        continue;
      }

      // 1. Outer circular ring (traces exact lattice circumference)
      segments.push({
        points: buildCirclePoints(cx, cy, JAALI_OUTER_R, 48),
        kind: 'ring',
        cx,
        cy,
      });

      // 2. 12-point inner star zigzag
      segments.push({
        points: buildStarPoints(cx, cy, JAALI_STAR_OUTER_R, JAALI_STAR_INNER_R),
        kind: 'star',
        cx,
        cy,
      });

      // 3. Inner core medallion ring
      segments.push({
        points: buildCirclePoints(cx, cy, JAALI_CORE_R, 24),
        kind: 'core',
        cx,
        cy,
      });

      // 4. Three sweeping diametric spoke pairs (core -> outer -> opposite)
      for (let s = 0; s < 3; s++) {
        const a = (s * Math.PI) / 3 - Math.PI / 2;
        const dx = Math.cos(a);
        const dy = Math.sin(a);
        segments.push({
          points: [
            [cx + dx * JAALI_CORE_R, cy + dy * JAALI_CORE_R],
            [cx + dx * JAALI_STAR_OUTER_R, cy + dy * JAALI_STAR_OUTER_R],
          ],
          kind: 'spoke',
          cx,
          cy,
        });
        segments.push({
          points: [
            [cx - dx * JAALI_CORE_R, cy - dy * JAALI_CORE_R],
            [cx - dx * JAALI_STAR_OUTER_R, cy - dy * JAALI_STAR_OUTER_R],
          ],
          kind: 'spoke',
          cx,
          cy,
        });
      }

      // 5. Tangent bridge arc connecting this rosette to its right neighbor
      const rightCx = cx + JAALI_TILE_W;
      if (rightCx - JAALI_OUTER_R <= width + 12) {
        const arcA = buildCirclePoints(cx, cy, JAALI_OUTER_R, 18, -Math.PI / 3, (Math.PI * 2) / 3);
        const arcB = buildCirclePoints(
          rightCx,
          cy,
          JAALI_OUTER_R,
          18,
          Math.PI,
          -Math.PI / 3
        );
        segments.push({
          points: [...arcA.slice(0, 10), ...arcB],
          kind: 'bridge',
          cx: (cx + rightCx) / 2,
          cy,
        });
      }

      // 6. Diagonal bridge arc connecting to lower-right neighbor
      const diagCx = cx + JAALI_TILE_W / 2;
      const diagCy = cy + JAALI_ROW_H;
      if (diagCy - JAALI_OUTER_R <= height + 12) {
        const arcFrom = buildCirclePoints(cx, cy, JAALI_OUTER_R, 16, 0, Math.PI / 3);
        const arcTo = buildCirclePoints(
          diagCx,
          diagCy,
          JAALI_OUTER_R,
          16,
          (-Math.PI * 2) / 3,
          Math.PI / 3
        );
        segments.push({
          points: [...arcFrom, ...arcTo],
          kind: 'bridge',
          cx: (cx + diagCx) / 2,
          cy: (cy + diagCy) / 2,
        });
      }
    }
  }

  return segments;
}

/**
 * LAYER 1 — Permanent Base Lattice (0% ongoing CPU).
 * Exact hexagonal close-packed 12-petal jaali rosette across `#F8F4EC`
 * in warm bronze (#9C7242) and muted crimson (#98252A) at 14-16% opacity.
 */
export function LivingJaaliLattice({ className = '' }: { className?: string }) {
  return (
    <div
      aria-hidden="true"
      className={`pointer-events-none select-none absolute inset-0 overflow-hidden ${className}`}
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
            width={JAALI_TILE_W}
            height={JAALI_TILE_H}
            patternUnits="userSpaceOnUse"
          >
            {/* Row 1 centered rosette */}
            <g fill="none" stroke={JAALI_COLORS.latticeBronze} strokeWidth="1.2" strokeOpacity="0.15">
              <circle cx={PATTERN_CX_TOP} cy={PATTERN_CY_TOP} r={JAALI_OUTER_R} />
              <path d={TILE_STAR_TOP} />
              <path d={TILE_SPOKES_TOP} />
              <circle
                cx={PATTERN_CX_TOP}
                cy={PATTERN_CY_TOP}
                r={JAALI_CORE_R}
                stroke={JAALI_COLORS.crimson}
                strokeOpacity="0.14"
              />
            </g>
            {/* Row 2 staggered left half-rosette */}
            <g fill="none" stroke={JAALI_COLORS.latticeBronze} strokeWidth="1.2" strokeOpacity="0.15">
              <circle cx={0} cy={PATTERN_CY_BOT} r={JAALI_OUTER_R} />
              <path d={TILE_STAR_BL} />
              <path d={TILE_SPOKES_BL} />
              <circle
                cx={0}
                cy={PATTERN_CY_BOT}
                r={JAALI_CORE_R}
                stroke={JAALI_COLORS.crimson}
                strokeOpacity="0.14"
              />
            </g>
            {/* Row 2 staggered right half-rosette */}
            <g fill="none" stroke={JAALI_COLORS.latticeBronze} strokeWidth="1.2" strokeOpacity="0.15">
              <circle cx={JAALI_TILE_W} cy={PATTERN_CY_BOT} r={JAALI_OUTER_R} />
              <path d={TILE_STAR_BR} />
              <path d={TILE_SPOKES_BR} />
              <circle
                cx={JAALI_TILE_W}
                cy={PATTERN_CY_BOT}
                r={JAALI_CORE_R}
                stroke={JAALI_COLORS.crimson}
                strokeOpacity="0.14"
              />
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
 * Clean architectural 12-petal rosette for the desktop ivory hero panel corner
 * (and closing signature anchor when reduced motion is enabled).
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
        stroke={JAALI_COLORS.rosetteGold}
        strokeWidth="1.4"
        strokeOpacity="0.34"
        className="yatra-jaali-draw-ring"
      />
      <circle
        cx="120"
        cy="120"
        r="98"
        stroke={JAALI_COLORS.rosetteGold}
        strokeWidth="1.2"
        strokeOpacity="0.28"
        className="yatra-jaali-draw-ring"
      />
      <path
        d={HERO_SPOKES}
        stroke={JAALI_COLORS.rosetteGold}
        strokeWidth="1.2"
        strokeOpacity="0.30"
        className="yatra-jaali-draw-spokes"
      />
      <path
        d={HERO_STAR_OUTER}
        stroke={JAALI_COLORS.rosetteGold}
        strokeWidth="1.4"
        strokeOpacity="0.35"
        strokeLinejoin="round"
        className="yatra-jaali-draw-star"
      />
      <path
        d={HERO_STAR_INNER}
        stroke={JAALI_COLORS.crimson}
        strokeWidth="1.3"
        strokeOpacity="0.30"
        strokeLinejoin="round"
        className="yatra-jaali-draw-star"
      />
      <circle
        cx="120"
        cy="120"
        r="22"
        stroke={JAALI_COLORS.crimson}
        strokeWidth="1.4"
        strokeOpacity="0.34"
        className="yatra-jaali-draw-core"
      />
      <circle
        cx="120"
        cy="120"
        r="7"
        stroke={JAALI_COLORS.rosetteGold}
        strokeWidth="1.3"
        strokeOpacity="0.35"
        className="yatra-jaali-draw-core"
      />
    </svg>
  );
}

// Backwards-compatible alias keeping desktop hero ivory panel's crisp one-shot rosette
export function JaaliWatermark({ className = '' }: { className?: string }) {
  return <ArchitecturalRosetteDraw className={className} />;
}

// ============================================================================
// FULL-PAGE LIVING TRAIL ENGINE — SINGLE 2D <canvas>
// Progressive draw-ahead / fade-behind trails tracing exact shared lattice paths
// with feathered `destination-out` quiet zones around `[data-jaali-quiet-zone]`.
// ============================================================================

interface Runner {
  segmentIndex: number;
  direction: 1 | -1;
  progress: number; // 0 -> 1 + trailLength
  trailLength: number; // 0.22 -> 0.55
  speedPerMs: number; // 1 / (5500..16000)
  rgb: string;
  peakAlpha: number; // 0.72 -> 0.85
  lineWidth: number; // 1.1 -> 2.1
  nibRadius: number; // 1.8 -> 2.4
}

interface QuietZoneRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

const RUNNER_PALETTE_RGB = [
  '196, 136, 38', // #C48826 burnished gold
  '196, 136, 38', // bias slightly toward luminous gold
  '156, 107, 47', // #9C6B2F antique bronze
  '152, 37, 42',  // #98252A Ghoomar crimson
] as const;

const TRAIL_MICRO_SEGMENTS = 14; // Smooth taper (12-16 micro-segments)
const TARGET_FRAME_INTERVAL_MS = 32; // ~30 fps throttle
const MAX_DPR = 1.5;

function samplePolylinePoint(points: Point[], tRaw: number): Point {
  const n = points.length - 1;
  if (n <= 0) return points[0] ?? [0, 0];
  const t = Math.max(0, Math.min(1, tRaw));
  const scaled = t * n;
  const idx = Math.min(n - 1, Math.floor(scaled));
  const frac = scaled - idx;
  const [x1, y1] = points[idx];
  const [x2, y2] = points[idx + 1];
  return [x1 + (x2 - x1) * frac, y1 + (y2 - y1) * frac];
}

function createRunner(
  segments: JaaliLatticeSegment[],
  usedIndices: Set<number>,
  preferredZoneIndex?: number,
  totalZones?: number,
  containerHeight?: number,
  initialScatter = false
): Runner {
  let chosen = -1;

  if (
    preferredZoneIndex !== undefined &&
    totalZones &&
    containerHeight &&
    segments.length > 0
  ) {
    const bandStart = (preferredZoneIndex / totalZones) * containerHeight;
    const bandEnd = ((preferredZoneIndex + 1) / totalZones) * containerHeight;
    const candidates: number[] = [];
    for (let i = 0; i < segments.length; i++) {
      if (!usedIndices.has(i) && segments[i].cy >= bandStart && segments[i].cy <= bandEnd) {
        candidates.push(i);
      }
    }
    if (candidates.length > 0) {
      chosen = candidates[Math.floor(Math.random() * candidates.length)];
    }
  }

  if (chosen === -1) {
    for (let attempt = 0; attempt < 24; attempt++) {
      const idx = Math.floor(Math.random() * segments.length);
      if (!usedIndices.has(idx)) {
        chosen = idx;
        break;
      }
    }
  }

  if (chosen === -1) {
    chosen = Math.floor(Math.random() * Math.max(1, segments.length));
  }

  usedIndices.add(chosen);

  const seg = segments[chosen];
  const direction: 1 | -1 = Math.random() < 0.5 ? 1 : -1;
  const trailLength = 0.22 + Math.random() * 0.33; // 22% - 55% of path
  const durationMs =
    seg && seg.kind === 'spoke'
      ? 5500 + Math.random() * 3500
      : seg && seg.kind === 'core'
      ? 6000 + Math.random() * 4000
      : 7500 + Math.random() * 8500; // 5.5s - 16s full cycle range

  const rgb = RUNNER_PALETTE_RGB[Math.floor(Math.random() * RUNNER_PALETTE_RGB.length)];
  const peakAlpha = 0.72 + Math.random() * 0.13; // 0.72 - 0.85
  const lineWidth = 1.1 + Math.random() * 1.0; // 1.1px - 2.1px
  const nibRadius = 1.8 + Math.random() * 0.6; // 1.8px - 2.4px

  return {
    segmentIndex: chosen,
    direction,
    progress: initialScatter ? Math.random() * (1 + trailLength) : 0,
    trailLength,
    speedPerMs: (1 + trailLength) / durationMs,
    rgb,
    peakAlpha,
    lineWidth,
    nibRadius,
  };
}

export function LivingJaaliCanvas({
  containerRef,
}: {
  containerRef: React.RefObject<HTMLDivElement | null>;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const prefersReducedMotion = useReducedMotion();

  useEffect(() => {
    if (prefersReducedMotion) return;
    if (typeof window === 'undefined') return;

    const container = containerRef.current;
    const canvas = canvasRef.current;
    if (!container || !canvas) return;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let rafId: number | null = null;
    let lastDrawTime = 0;
    let isInView = true;
    let isTabVisible = !document.hidden;
    let width = 0;
    let height = 0;
    let segments: JaaliLatticeSegment[] = [];
    let runners: Runner[] = [];
    let quietZones: QuietZoneRect[] = [];
    const usedIndices = new Set<number>();

    const measureQuietZones = () => {
      const containerRect = container.getBoundingClientRect();
      const nodes = container.querySelectorAll<HTMLElement>('[data-jaali-quiet-zone]');
      const rects: QuietZoneRect[] = [];
      nodes.forEach((el) => {
        const r = el.getBoundingClientRect();
        if (r.width > 0 && r.height > 0) {
          rects.push({
            x: r.left - containerRect.left,
            y: r.top - containerRect.top,
            w: r.width,
            h: r.height,
          });
        }
      });
      quietZones = rects;
    };

    const syncDimensions = () => {
      const nextW = Math.round(container.clientWidth);
      const nextH = Math.round(container.clientHeight);
      if (nextW <= 0 || nextH <= 0) return;

      const dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);
      const sizeChanged = nextW !== width || nextH !== height;

      if (sizeChanged) {
        width = nextW;
        height = nextH;
        canvas.width = Math.round(width * dpr);
        canvas.height = Math.round(height * dpr);
        canvas.style.width = `${width}px`;
        canvas.style.height = `${height}px`;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

        segments = buildJaaliLatticeSegments(width, height);
        usedIndices.clear();
        const isDesktop = window.innerWidth >= 768;
        const targetCount = isDesktop ? 30 : 14; // Desktop 24-34, Mobile 12-16
        const zones = Math.min(targetCount, 6);
        runners = [];
        for (let i = 0; i < targetCount; i++) {
          runners.push(
            createRunner(segments, usedIndices, i % zones, zones, height, true)
          );
        }
      }

      measureQuietZones();
    };

    const drawFrame = (now: number) => {
      if (!isInView || !isTabVisible) {
        rafId = null;
        return;
      }

      rafId = window.requestAnimationFrame(drawFrame);

      if (now - lastDrawTime < TARGET_FRAME_INTERVAL_MS) return;
      const dt = lastDrawTime === 0 ? TARGET_FRAME_INTERVAL_MS : Math.min(100, now - lastDrawTime);
      lastDrawTime = now;

      if (width <= 0 || height <= 0 || segments.length === 0) return;

      ctx.clearRect(0, 0, width, height);
      ctx.globalCompositeOperation = 'source-over';
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';

      for (let r = 0; r < runners.length; r++) {
        const runner = runners[r];
        runner.progress += runner.speedPerMs * dt;

        if (runner.progress >= 1 + runner.trailLength) {
          usedIndices.delete(runner.segmentIndex);
          runners[r] = createRunner(segments, usedIndices);
          continue;
        }

        const seg = segments[runner.segmentIndex];
        if (!seg || seg.points.length < 2) continue;

        const headRaw = Math.min(1, runner.progress);
        const tailRaw = Math.max(0, runner.progress - runner.trailLength);
        const span = headRaw - tailRaw;
        if (span <= 0.002) continue;

        // Tapered micro-segments: alpha 0.0 at tail -> peakAlpha right behind nib
        let prevT = tailRaw;
        let prevPt = samplePolylinePoint(
          seg.points,
          runner.direction === 1 ? prevT : 1 - prevT
        );

        for (let s = 1; s <= TRAIL_MICRO_SEGMENTS; s++) {
          const frac = s / TRAIL_MICRO_SEGMENTS;
          const nextT = tailRaw + span * frac;
          const nextPt = samplePolylinePoint(
            seg.points,
            runner.direction === 1 ? nextT : 1 - nextT
          );

          const alpha = runner.peakAlpha * Math.pow(frac, 1.45);
          ctx.strokeStyle = `rgba(${runner.rgb}, ${alpha.toFixed(3)})`;
          ctx.lineWidth = runner.lineWidth * (0.55 + 0.45 * frac);
          ctx.beginPath();
          ctx.moveTo(prevPt[0], prevPt[1]);
          ctx.lineTo(nextPt[0], nextPt[1]);
          ctx.stroke();

          prevT = nextT;
          prevPt = nextPt;
        }

        // Crisp leading nib dot (zero ctx.shadowBlur)
        if (runner.progress <= 1.02) {
          ctx.fillStyle = `rgba(${runner.rgb}, ${Math.min(0.95, runner.peakAlpha + 0.1).toFixed(3)})`;
          ctx.beginPath();
          ctx.arc(prevPt[0], prevPt[1], runner.nibRadius, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      // Feathered elliptical quiet-zone erasure (`destination-out`) around text blocks
      if (quietZones.length > 0) {
        ctx.globalCompositeOperation = 'destination-out';
        for (let i = 0; i < quietZones.length; i++) {
          const qz = quietZones[i];
          const cx = qz.x + qz.w / 2;
          const cy = qz.y + qz.h / 2;
          const feather = 52; // 40-64px generous feathering
          const rx = qz.w / 2 + feather;
          const ry = qz.h / 2 + feather;

          ctx.save();
          ctx.translate(cx, cy);
          ctx.scale(rx, ry);
          const grad = ctx.createRadialGradient(0, 0, 0.25, 0, 0, 1);
          grad.addColorStop(0, 'rgba(0,0,0,0.88)'); // trails soften to ~12% behind text
          grad.addColorStop(0.58, 'rgba(0,0,0,0.78)');
          grad.addColorStop(1, 'rgba(0,0,0,0)');
          ctx.fillStyle = grad;
          ctx.beginPath();
          ctx.arc(0, 0, 1, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        }
        ctx.globalCompositeOperation = 'source-over';
      }
    };

    const startLoop = () => {
      if (rafId === null && isInView && isTabVisible) {
        lastDrawTime = 0;
        rafId = window.requestAnimationFrame(drawFrame);
      }
    };

    const stopLoop = () => {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
    };

    syncDimensions();
    startLoop();

    // Observe container and all quiet-zone blocks (zero per-frame layout reads)
    const resizeObserver =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => {
            syncDimensions();
          })
        : null;

    if (resizeObserver) {
      resizeObserver.observe(container);
      container.querySelectorAll('[data-jaali-quiet-zone]').forEach((el) => {
        resizeObserver.observe(el);
      });
    }

    // Re-register dynamically appearing quiet zones (e.g., after data load / accordion open)
    const mutationObserver =
      typeof MutationObserver !== 'undefined'
        ? new MutationObserver(() => {
            if (resizeObserver) {
              container.querySelectorAll('[data-jaali-quiet-zone]').forEach((el) => {
                resizeObserver.observe(el);
              });
            }
            measureQuietZones();
          })
        : null;

    mutationObserver?.observe(container, { childList: true, subtree: true });

    const intersectionObserver =
      typeof IntersectionObserver !== 'undefined'
        ? new IntersectionObserver(
            (entries) => {
              const entry = entries[0];
              if (!entry) return;
              isInView = entry.isIntersecting;
              if (isInView && isTabVisible) startLoop();
              else stopLoop();
            },
            { threshold: 0.01 }
          )
        : null;

    intersectionObserver?.observe(container);

    const handleVisibilityChange = () => {
      isTabVisible = !document.hidden;
      if (isInView && isTabVisible) startLoop();
      else stopLoop();
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      stopLoop();
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      resizeObserver?.disconnect();
      mutationObserver?.disconnect();
      intersectionObserver?.disconnect();
      ctx.clearRect(0, 0, width, height);
    };
  }, [containerRef, prefersReducedMotion]);

  if (prefersReducedMotion) return null;

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className="pointer-events-none select-none absolute inset-0 z-[1]"
    />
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
