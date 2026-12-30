/**
 * Lightweight, reusable 3D perspective animated background engine for the
 * Glassmorphism theme. Uses Canvas 2D with z-sorted glass octahedra,
 * glowing volumetric orbs, tilted orbital rings with satellite nodes,
 * a subtly scrolling 3D perspective horizon grid, and smooth color lerp.
 *
 * Designed for 60fps performance:
 * - Zero heavy WebGL/Three.js dependency (no context-loss inside iframes).
 * - Compact mode for crisp miniature live previews inside Paramètres du site.
 * - Automatic DPR and element capping on mobile viewports.
 * - Automatic pause on stop() or inactive tab (document.hidden).
 * - Calm slow motion in 'reduced' mode; complete stop in 'off' mode.
 */

export type Glass3dMode = 'active' | 'reduced' | 'off';
export type Glass3dColorMode = 'theme' | 'custom';

export interface Rgb {
  r: number;
  g: number;
  b: number;
}

export interface Glass3dConfig {
  mode: Glass3dMode;
  colorMode: Glass3dColorMode;
  customColor: string;
  intensity: number; // 0..100
  speed: number; // 0..100
  density: number; // 0..100
  blur: number; // 0..50 px
  lightIntensity?: number; // 0..100
  transparentWash?: boolean;
  isDark: boolean;
  primaryHex: string;
  accentHex: string;
  bgHex: string;
}

export interface Glass3dEngineOptions {
  compact?: boolean;
  fullscreen?: boolean;
  transparentWash?: boolean;
  onStateChange?: (state: {paused: boolean; fallback: boolean}) => void;
}

export interface Glass3dEngine {
  start: () => void;
  stop: () => void;
  resize: () => void;
  renderOnce: () => void;
  syncConfig: () => void;
  setPointer: (normX: number, normY: number) => void;
  isFallback: () => boolean;
  isPaused: () => boolean;
  destroy: () => void;
}

interface Vec3 {
  x: number;
  y: number;
  z: number;
}

interface FacetBody {
  x: number;
  y: number;
  z: number;
  baseRadius: number;
  rotX: number;
  rotY: number;
  rotZ: number;
  velX: number;
  velY: number;
  velZ: number;
  driftPhase: number;
  driftAmp: number;
  driftSpeed: number;
  colorMix: number;
}

interface OrbBody {
  x: number;
  y: number;
  z: number;
  baseRadius: number;
  phase: number;
  ampX: number;
  ampY: number;
  speed: number;
  colorMix: number;
  alphaMul: number;
}

interface ParticleBody {
  x: number;
  y: number;
  z: number;
  size: number;
  phase: number;
  speed: number;
  colorMix: number;
}

interface RingBody {
  tiltX: number;
  tiltY: number;
  rotZ: number;
  radius: number;
  speed: number;
  colorMix: number;
  dashed: boolean;
  nodeAngle: number;
}

const OCTA_VERTS: readonly Vec3[] = [
  {x: 1, y: 0, z: 0},
  {x: -1, y: 0, z: 0},
  {x: 0, y: 1, z: 0},
  {x: 0, y: -1, z: 0},
  {x: 0, y: 0, z: 1},
  {x: 0, y: 0, z: -1},
];

const OCTA_FACES: readonly [number, number, number][] = [
  [0, 2, 4],
  [2, 1, 4],
  [1, 3, 4],
  [3, 0, 4],
  [2, 0, 5],
  [1, 2, 5],
  [3, 1, 5],
  [0, 3, 5],
];

const clamp = (v: number, min: number, max: number): number =>
  Math.max(min, Math.min(max, v));

const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

const lerpRgb = (a: Rgb, b: Rgb, t: number): Rgb => ({
  r: lerp(a.r, b.r, t),
  g: lerp(a.g, b.g, t),
  b: lerp(a.b, b.b, t),
});

const rgba = (c: Rgb, alpha: number): string =>
  `rgba(${Math.round(clamp(c.r, 0, 255))}, ${Math.round(clamp(c.g, 0, 255))}, ${Math.round(clamp(c.b, 0, 255))}, ${clamp(alpha, 0, 1).toFixed(3)})`;

export function normalizeHex(input: string): string {
  let s = String(input || '').trim();
  if (!s) return '';
  if (s[0] !== '#') s = '#' + s;
  if (/^#[0-9a-f]{3}$/i.test(s)) {
    s = '#' + s[1] + s[1] + s[2] + s[2] + s[3] + s[3];
  }
  return /^#[0-9a-f]{6}$/i.test(s) ? s.toUpperCase() : '';
}

function hslToRgb(hDeg: number, sPct: number, lPct: number): Rgb {
  const h = ((hDeg % 360) + 360) % 360;
  const s = clamp(sPct, 0, 100) / 100;
  const l = clamp(lPct, 0, 100) / 100;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  let r1 = 0;
  let g1 = 0;
  let b1 = 0;
  if (h < 60) [r1, g1, b1] = [c, x, 0];
  else if (h < 120) [r1, g1, b1] = [x, c, 0];
  else if (h < 180) [r1, g1, b1] = [0, c, x];
  else if (h < 240) [r1, g1, b1] = [0, x, c];
  else if (h < 300) [r1, g1, b1] = [x, 0, c];
  else [r1, g1, b1] = [c, 0, x];
  return {
    r: Math.round((r1 + m) * 255),
    g: Math.round((g1 + m) * 255),
    b: Math.round((b1 + m) * 255),
  };
}

function rgbToHsl(c: Rgb): {h: number; s: number; l: number} {
  const r = clamp(c.r, 0, 255) / 255;
  const g = clamp(c.g, 0, 255) / 255;
  const b = clamp(c.b, 0, 255) / 255;
  const mx = Math.max(r, g, b);
  const mn = Math.min(r, g, b);
  const d = mx - mn;
  let h = 0;
  let s = 0;
  const l = (mx + mn) / 2;
  if (d !== 0) {
    s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn);
    if (mx === r) h = (g - b) / d + (g < b ? 6 : 0);
    else if (mx === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
  }
  return {h, s: s * 100, l: l * 100};
}

export function rgbToHex(c: Rgb): string {
  const h = (n: number) => Math.round(clamp(n, 0, 255)).toString(16).padStart(2, '0');
  return `#${h(c.r)}${h(c.g)}${h(c.b)}`.toUpperCase();
}

export function shiftHueRgb(c: Rgb, deg: number, satDelta = 0, lightDelta = 0): Rgb {
  const hsl = rgbToHsl(c);
  return hslToRgb(
    hsl.h + deg,
    clamp(hsl.s + satDelta, 18, 96),
    clamp(hsl.l + lightDelta, 22, 78),
  );
}

/**
 * Parses #RGB, #RRGGBB, rgb(...), rgba(...), or modern/legacy hsl(...) into RGB.
 */
export function parseColorToRgb(input: string): Rgb | null {
  const raw = String(input || '').trim();
  if (!raw) return null;

  const hex = normalizeHex(raw);
  if (hex) {
    const n = parseInt(hex.slice(1), 16);
    return {
      r: (n >> 16) & 255,
      g: (n >> 8) & 255,
      b: n & 255,
    };
  }

  const rgbMatch = raw.match(/^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/i);
  if (rgbMatch) {
    return {
      r: clamp(parseFloat(rgbMatch[1]), 0, 255),
      g: clamp(parseFloat(rgbMatch[2]), 0, 255),
      b: clamp(parseFloat(rgbMatch[3]), 0, 255),
    };
  }

  const hslMatch = raw.match(/^hsla?\(\s*(-?[\d.]+)(?:deg)?[,\s]+([\d.]+)%[,\s]+([\d.]+)%/i);
  if (hslMatch) {
    return hslToRgb(parseFloat(hslMatch[1]), parseFloat(hslMatch[2]), parseFloat(hslMatch[3]));
  }

  return null;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function rotatePoint(p: Vec3, rx: number, ry: number, rz: number): Vec3 {
  const cx = Math.cos(rx);
  const sx = Math.sin(rx);
  const y1 = p.y * cx - p.z * sx;
  const z1 = p.y * sx + p.z * cx;

  const cy = Math.cos(ry);
  const sy = Math.sin(ry);
  const x2 = p.x * cy + z1 * sy;
  const z2 = -p.x * sy + z1 * cy;

  const cz = Math.cos(rz);
  const sz = Math.sin(rz);
  return {
    x: x2 * cz - y1 * sz,
    y: x2 * sz + y1 * cz,
    z: z2,
  };
}

function resolveTargetPalette(cfg: Glass3dConfig): {
  primary: Rgb;
  secondary: Rgb;
  bg: Rgb;
} {
  const defaultPrimary: Rgb = {r: 59, g: 130, b: 246};
  const defaultBg: Rgb = cfg.isDark ? {r: 10, g: 15, b: 28} : {r: 234, g: 241, b: 252};

  const bg = parseColorToRgb(cfg.bgHex) || defaultBg;
  if (cfg.colorMode === 'custom') {
    const custom =
      parseColorToRgb(cfg.customColor) || parseColorToRgb(cfg.primaryHex) || defaultPrimary;
    return {
      primary: custom,
      secondary: shiftHueRgb(custom, 42, 6, cfg.isDark ? 10 : -4),
      bg,
    };
  }

  const primary = parseColorToRgb(cfg.primaryHex) || defaultPrimary;
  const accent = parseColorToRgb(cfg.accentHex);
  const secondary = accent || shiftHueRgb(primary, -38, 6, cfg.isDark ? 8 : -2);
  return {primary, secondary, bg};
}

export function createGlass3dEngine(
  canvas: HTMLCanvasElement,
  getConfig: () => Glass3dConfig,
  onStateChangeOrOpts?:
    | ((state: {paused: boolean; fallback: boolean}) => void)
    | Glass3dEngineOptions,
): Glass3dEngine {
  const opts: Glass3dEngineOptions =
    typeof onStateChangeOrOpts === 'function'
      ? {onStateChange: onStateChangeOrOpts}
      : onStateChangeOrOpts || {};
  const compact = !!opts.compact;
  const fullscreen = !!opts.fullscreen;
  const defaultTransparentWash = !!opts.transparentWash;
  const onStateChange = opts.onStateChange;

  let ctx: CanvasRenderingContext2D | null = null;
  try {
    ctx = canvas.getContext('2d', {alpha: true});
  } catch {
    ctx = null;
  }

  const fallback = !ctx;
  let running = false;
  let destroyed = false;
  let rafId = 0;
  let lastTs = 0;
  let elapsed = 1.25; // Start mid-motion so the very first frame is rich and dynamic
  let width = compact ? 320 : 640;
  let height = compact ? 120 : 420;
  let dpr = 1;
  let isMobile = false;

  let ptrTargetX = 0;
  let ptrTargetY = 0;
  let ptrX = 0;
  let ptrY = 0;

  const initialPalette = resolveTargetPalette(getConfig());
  let curPrimary: Rgb = {...initialPalette.primary};
  let curSecondary: Rgb = {...initialPalette.secondary};
  let curBg: Rgb = {...initialPalette.bg};
  let curIntensity = clamp(getConfig().intensity, 0, 100) / 100;
  let curDensity = clamp(getConfig().density, 0, 100) / 100;

  const rng = mulberry32(20261229);
  const orbs: OrbBody[] = [];
  for (let i = 0; i < 10; i++) {
    orbs.push({
      x: (rng() - 0.5) * (compact ? 1.5 : 1.75),
      y: (rng() - 0.5) * (compact ? 0.95 : 1.25),
      z: 0.42 + rng() * 1.45,
      baseRadius: (compact ? 0.24 : 0.21) + rng() * (compact ? 0.26 : 0.26),
      phase: rng() * Math.PI * 2,
      ampX: 0.11 + rng() * 0.15,
      ampY: 0.08 + rng() * 0.13,
      speed: 0.42 + rng() * 0.46,
      colorMix: i % 3 === 0 ? 0.88 : i % 2 === 0 ? 0.08 : 0.46,
      alphaMul: 0.55 + rng() * 0.35,
    });
  }

  // Hero centerpiece crystal + surrounding orbiting crystals
  const facets: FacetBody[] = [
    {
      x: 0,
      y: compact ? 0 : -0.14,
      z: 0.42,
      baseRadius: compact ? 0.28 : 0.22,
      rotX: 0.4,
      rotY: 0.6,
      rotZ: 0.2,
      velX: 0.36,
      velY: 0.68,
      velZ: 0.24,
      driftPhase: 0.4,
      driftAmp: compact ? 0.06 : 0.08,
      driftSpeed: 0.72,
      colorMix: 0.18,
    },
  ];
  for (let i = 0; i < 13; i++) {
    const angle = (i / 13) * Math.PI * 2;
    const dist = 0.46 + (i % 3) * 0.22;
    facets.push({
      x: Math.cos(angle) * dist * 1.2,
      y: Math.sin(angle) * dist * (compact ? 0.5 : 0.65) - (compact ? 0 : 0.08),
      z: 0.48 + rng() * 1.45,
      baseRadius: (compact ? 0.11 : 0.085) + rng() * (compact ? 0.09 : 0.1),
      rotX: rng() * Math.PI * 2,
      rotY: rng() * Math.PI * 2,
      rotZ: rng() * Math.PI * 2,
      velX: (rng() > 0.5 ? 1 : -1) * (0.28 + rng() * 0.44),
      velY: (rng() > 0.5 ? 1 : -1) * (0.38 + rng() * 0.52),
      velZ: (rng() - 0.5) * 0.36,
      driftPhase: rng() * Math.PI * 2,
      driftAmp: 0.08 + rng() * 0.12,
      driftSpeed: 0.48 + rng() * 0.48,
      colorMix: rng(),
    });
  }

  const particles: ParticleBody[] = [];
  for (let i = 0; i < 52; i++) {
    particles.push({
      x: (rng() - 0.5) * 2.0,
      y: (rng() - 0.5) * 1.5,
      z: 0.22 + rng() * 1.9,
      size: 1.5 + rng() * 2.8,
      phase: rng() * Math.PI * 2,
      speed: 0.55 + rng() * 0.72,
      colorMix: rng(),
    });
  }

  const rings: RingBody[] = [
    {
      tiltX: 1.12,
      tiltY: 0.26,
      rotZ: 0.15,
      radius: compact ? 0.78 : 0.74,
      speed: 0.36,
      colorMix: 0.08,
      dashed: false,
      nodeAngle: 0.4,
    },
    {
      tiltX: 1.28,
      tiltY: -0.34,
      rotZ: 1.2,
      radius: compact ? 0.58 : 0.56,
      speed: -0.46,
      colorMix: 0.85,
      dashed: true,
      nodeAngle: 2.5,
    },
    {
      tiltX: 0.88,
      tiltY: 0.48,
      rotZ: 2.4,
      radius: compact ? 0.96 : 0.94,
      speed: 0.24,
      colorMix: 0.45,
      dashed: true,
      nodeAngle: 4.1,
    },
  ];

  const light = {x: 0.45, y: -0.62, z: 0.64};

  const notify = () => {
    if (onStateChange) {
      const cfg = getConfig();
      const effectivelyPaused = !running || document.hidden || cfg.mode === 'off' || fallback;
      onStateChange({paused: effectivelyPaused, fallback});
    }
  };

  const resize = () => {
    const rect = canvas.getBoundingClientRect();
    const vw = window.innerWidth || 1280;
    const vh = window.innerHeight || 720;
    const fallbackW = compact ? 320 : fullscreen ? vw : 640;
    const fallbackH = compact ? 120 : fullscreen ? vh : 420;
    const w = Math.max(
      48,
      Math.round(
        fullscreen
          ? Math.max(rect.width || 0, vw)
          : rect.width || canvas.parentElement?.clientWidth || fallbackW,
      ),
    );
    const h = Math.max(
      40,
      Math.round(
        fullscreen
          ? Math.max(rect.height || 0, vh)
          : rect.height || canvas.parentElement?.clientHeight || fallbackH,
      ),
    );
    isMobile = compact || vw <= 640 || w <= 520;
    const rawDpr = window.devicePixelRatio || 1;
    dpr = Math.min(rawDpr, compact ? 1.5 : isMobile ? 1.25 : 1.75);
    width = w;
    height = h;
    const targetW = Math.round(w * dpr);
    const targetH = Math.round(h * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }
  };

  const drawBackgroundWash = (
    c: CanvasRenderingContext2D,
    cfg: Glass3dConfig,
    intensity: number,
    t: number,
  ) => {
    const dark = cfg.isDark;
    c.clearRect(0, 0, width, height);

    const transparentWash =
      cfg.transparentWash !== undefined ? cfg.transparentWash : defaultTransparentWash || fullscreen;

    const base = c.createLinearGradient(0, 0, width, height);
    const topTint = lerpRgb(curBg, curPrimary, dark ? 0.34 * intensity : 0.22 * intensity);
    const midTint = lerpRgb(curBg, curPrimary, dark ? 0.14 * intensity : 0.08 * intensity);
    const botTint = lerpRgb(curBg, curSecondary, dark ? 0.28 * intensity : 0.18 * intensity);
    if (transparentWash) {
      // Keep canvas translucent so Halo 1 and Halo 2 shine vibrantly behind the 3D objects
      base.addColorStop(0, rgba(topTint, dark ? 0.16 : 0.12));
      base.addColorStop(0.5, rgba(midTint, dark ? 0.06 : 0.04));
      base.addColorStop(1, rgba(botTint, dark ? 0.16 : 0.12));
    } else {
      base.addColorStop(0, rgba(topTint, 0.96));
      base.addColorStop(0.5, rgba(midTint, 0.95));
      base.addColorStop(1, rgba(botTint, 0.96));
    }
    c.fillStyle = base;
    c.fillRect(0, 0, width, height);

    // Moving 3D perspective horizon grid for unmistakable forward depth motion
    const horizonY = height * (compact ? 0.66 : 0.62) + ptrY * 14;
    const vanishX = width * 0.5 + ptrX * 28;
    const gridAlpha = (dark ? 0.26 : 0.18) * intensity;
    if (gridAlpha > 0.015) {
      c.save();
      c.lineWidth = fullscreen ? 1.15 : 1;
      const cols = compact ? 7 : isMobile ? 9 : 14;
      for (let i = -cols; i <= cols; i++) {
        const bottomX = vanishX + i * (width / (cols * 0.85));
        const g = c.createLinearGradient(vanishX, horizonY, bottomX, height);
        g.addColorStop(0, rgba(curPrimary, 0));
        g.addColorStop(1, rgba(curPrimary, gridAlpha));
        c.strokeStyle = g;
        c.beginPath();
        c.moveTo(vanishX, horizonY);
        c.lineTo(bottomX, height + 6);
        c.stroke();
      }
      const rows = compact ? 4 : isMobile ? 5 : 7;
      const scrollOffset = (t * 0.35) % 1;
      for (let r = 0; r < rows; r++) {
        const prog = ((r + scrollOffset) / rows);
        const depthT = prog ** 1.9;
        const y = horizonY + (height - horizonY) * depthT;
        c.strokeStyle = rgba(curSecondary, gridAlpha * (0.24 + depthT * 0.88));
        c.beginPath();
        c.moveTo(0, y);
        c.lineTo(width, y);
        c.stroke();
      }
      c.restore();
    }
  };

  const drawOrb = (
    c: CanvasRenderingContext2D,
    orb: OrbBody,
    t: number,
    minDim: number,
    dark: boolean,
    intensity: number,
    lightMul: number,
  ) => {
    const focal = 1.55;
    const ox = orb.x + Math.sin(t * orb.speed + orb.phase) * orb.ampX + ptrX * (0.14 / orb.z);
    const oy = orb.y + Math.cos(t * orb.speed * 0.82 + orb.phase) * orb.ampY + ptrY * (0.11 / orb.z);
    const oz = orb.z + Math.sin(t * orb.speed * 0.45 + orb.phase * 1.3) * 0.18;
    const scale = focal / (focal + Math.max(0.15, oz));
    const sx = width * 0.5 + ox * (compact ? width * 0.55 : minDim * 0.88) * scale;
    const sy = height * 0.5 + oy * (compact ? height * 0.65 : minDim * 0.72) * scale;
    const rad = orb.baseRadius * minDim * (compact ? 1.08 : 0.94) * scale;
    if (rad < 4) return;

    const col = lerpRgb(curPrimary, curSecondary, orb.colorMix);
    const core = lerpRgb(col, {r: 255, g: 255, b: 255}, clamp(0.28 + lightMul * 0.34, 0.25, 0.76));
    const alpha = orb.alphaMul * intensity * (dark ? 0.66 : 0.52) * (0.65 + lightMul * 0.5);

    const grad = c.createRadialGradient(
      sx - rad * 0.25,
      sy - rad * 0.3,
      rad * 0.05,
      sx,
      sy,
      rad,
    );
    grad.addColorStop(0, rgba(core, alpha));
    grad.addColorStop(0.45, rgba(col, alpha * 0.68));
    grad.addColorStop(1, rgba(col, 0));

    c.fillStyle = grad;
    c.beginPath();
    c.arc(sx, sy, rad, 0, Math.PI * 2);
    c.fill();
  };

  const drawRing = (
    c: CanvasRenderingContext2D,
    ring: RingBody,
    t: number,
    minDim: number,
    dark: boolean,
    intensity: number,
  ) => {
    const focal = 1.95;
    const segs = compact ? 36 : isMobile ? 46 : 72;
    const rotZ = ring.rotZ + t * ring.speed;
    const col = lerpRgb(curPrimary, curSecondary, ring.colorMix);
    const bright = lerpRgb(col, {r: 255, g: 255, b: 255}, 0.55);
    const r = ring.radius * minDim * (compact ? 0.82 : 0.64);
    const centerY = height * (compact ? 0.5 : 0.4);

    c.save();
    c.beginPath();
    for (let i = 0; i <= segs; i++) {
      const a = (i / segs) * Math.PI * 2;
      const p0: Vec3 = {x: Math.cos(a) * r, y: Math.sin(a) * r, z: 0};
      const pr = rotatePoint(p0, ring.tiltX + ptrY * 0.2, ring.tiltY + ptrX * 0.24, rotZ);
      const depth = 1.25 + pr.z / Math.max(80, minDim);
      const scale = focal / (focal + Math.max(0.25, depth));
      const px = width * 0.5 + pr.x * scale;
      const py = centerY + pr.y * scale;
      if (i === 0) c.moveTo(px, py);
      else c.lineTo(px, py);
    }
    if (ring.dashed) c.setLineDash([5, 8]);
    c.lineWidth = compact ? 1 : 1.35;
    c.strokeStyle = rgba(col, (dark ? 0.5 : 0.36) * intensity);
    c.stroke();

    // Glowing orbiting satellite dot on each ring
    const na = ring.nodeAngle + t * ring.speed * 1.45;
    const np0: Vec3 = {x: Math.cos(na) * r, y: Math.sin(na) * r, z: 0};
    const npr = rotatePoint(np0, ring.tiltX + ptrY * 0.2, ring.tiltY + ptrX * 0.24, rotZ);
    const ndepth = 1.25 + npr.z / Math.max(80, minDim);
    const nscale = focal / (focal + Math.max(0.25, ndepth));
    const nx = width * 0.5 + npr.x * nscale;
    const ny = centerY + npr.y * nscale;
    const nrad = (compact ? 2.6 : 4.2) * nscale;
    c.setLineDash([]);
    const ng = c.createRadialGradient(nx, ny, 0.5, nx, ny, nrad * 3);
    ng.addColorStop(0, rgba(bright, 0.95 * intensity));
    ng.addColorStop(0.45, rgba(col, 0.55 * intensity));
    ng.addColorStop(1, rgba(col, 0));
    c.fillStyle = ng;
    c.beginPath();
    c.arc(nx, ny, nrad * 3, 0, Math.PI * 2);
    c.fill();
    c.fillStyle = rgba({r: 255, g: 255, b: 255}, 0.92 * intensity);
    c.beginPath();
    c.arc(nx, ny, nrad * 0.72, 0, Math.PI * 2);
    c.fill();
    c.restore();
  };

  const drawFacet = (
    c: CanvasRenderingContext2D,
    body: FacetBody,
    t: number,
    minDim: number,
    dark: boolean,
    intensity: number,
  ) => {
    const focal = 1.65;
    const bx = body.x + Math.sin(t * body.driftSpeed + body.driftPhase) * body.driftAmp + ptrX * (0.2 / body.z);
    const by = body.y + Math.cos(t * body.driftSpeed * 0.85 + body.driftPhase) * body.driftAmp + ptrY * (0.14 / body.z);
    const bz = body.z + Math.sin(t * body.driftSpeed * 0.5 + body.driftPhase) * 0.14;
    const scale = focal / (focal + Math.max(0.2, bz));
    const cx = width * 0.5 + bx * (compact ? width * 0.45 : minDim * 0.8) * scale;
    const cy = height * (compact ? 0.5 : 0.45) + by * (compact ? height * 0.52 : minDim * 0.65) * scale;
    const rad = body.baseRadius * minDim * (compact ? 0.95 : 0.85) * scale;
    if (rad < 4) return;

    const rx = body.rotX + t * body.velX;
    const ry = body.rotY + t * body.velY;
    const rz = body.rotZ + t * body.velZ;

    const transformed = OCTA_VERTS.map((v) => rotatePoint(v, rx, ry, rz));
    const projected = transformed.map((v) => {
      const s = focal / (focal + v.z * 0.32);
      return {x: cx + v.x * rad * s, y: cy + v.y * rad * s, z: v.z};
    });

    const baseCol = lerpRgb(curPrimary, curSecondary, body.colorMix);
    const highlightCol = lerpRgb(baseCol, {r: 255, g: 255, b: 255}, dark ? 0.72 : 0.82);
    const depthFade = clamp(1.22 - bz * 0.32, 0.32, 1);

    const faces = OCTA_FACES.map(([i0, i1, i2]) => {
      const v0 = transformed[i0];
      const v1 = transformed[i1];
      const v2 = transformed[i2];
      const ux = v1.x - v0.x;
      const uy = v1.y - v0.y;
      const uz = v1.z - v0.z;
      const vx = v2.x - v0.x;
      const vy = v2.y - v0.y;
      const vz = v2.z - v0.z;
      let nx = uy * vz - uz * vy;
      let ny = uz * vx - ux * vz;
      let nz = ux * vy - uy * vx;
      const len = Math.hypot(nx, ny, nz) || 1;
      nx /= len;
      ny /= len;
      nz /= len;
      const avgZ = (v0.z + v1.z + v2.z) / 3;
      const dot = clamp(nx * light.x + ny * light.y + nz * light.z, -1, 1);
      return {i0, i1, i2, avgZ, nz, dot};
    }).sort((a, b) => a.avgZ - b.avgZ);

    c.save();
    for (const f of faces) {
      const p0 = projected[f.i0];
      const p1 = projected[f.i1];
      const p2 = projected[f.i2];
      const front = f.nz >= -0.06;
      const spec = Math.max(0, f.dot);
      const faceCol = lerpRgb(baseCol, highlightCol, spec * 0.62);
      const fillAlpha = (front ? (dark ? 0.38 : 0.28) : (dark ? 0.14 : 0.09)) * intensity * depthFade;
      const edgeAlpha = (front ? (dark ? 0.68 : 0.52) : (dark ? 0.2 : 0.14)) * intensity * depthFade;

      c.beginPath();
      c.moveTo(p0.x, p0.y);
      c.lineTo(p1.x, p1.y);
      c.lineTo(p2.x, p2.y);
      c.closePath();

      c.fillStyle = rgba(faceCol, fillAlpha + spec * 0.18 * intensity * depthFade);
      c.fill();
      c.lineWidth = front ? (compact ? 0.9 : 1.25) : 0.65;
      c.strokeStyle = rgba(highlightCol, edgeAlpha);
      c.stroke();
    }
    c.restore();
  };

  const drawFrame = (dt: number, advanceTime: boolean) => {
    if (!ctx || destroyed) return;
    const cfg = getConfig();
    if (cfg.mode === 'off') {
      const palette = resolveTargetPalette(cfg);
      curBg = palette.bg;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);
      return;
    }

    const palette = resolveTargetPalette(cfg);
    const lerpColorRate = advanceTime ? 1 - Math.exp(-dt * 5.0) : 1;
    curPrimary = lerpRgb(curPrimary, palette.primary, lerpColorRate);
    curSecondary = lerpRgb(curSecondary, palette.secondary, lerpColorRate);
    curBg = lerpRgb(curBg, palette.bg, lerpColorRate);

    const targetIntensity = clamp(cfg.intensity, 0, 100) / 100;
    const targetDensity = clamp(cfg.density, 0, 100) / 100;
    const lerpScalar = advanceTime ? 1 - Math.exp(-dt * 7.0) : 1;
    curIntensity = lerp(curIntensity, targetIntensity, lerpScalar);
    curDensity = lerp(curDensity, targetDensity, lerpScalar);

    const ptrRate = advanceTime ? 1 - Math.exp(-dt * 5.2) : 1;
    ptrX = lerp(ptrX, ptrTargetX, ptrRate);
    ptrY = lerp(ptrY, ptrTargetY, ptrRate);

    const baseSpeed = clamp(cfg.speed, 0, 100) / 50; // 0..2
    const modeMul = cfg.mode === 'reduced' ? 0.25 : 1;
    if (advanceTime) {
      elapsed += dt * baseSpeed * modeMul;
    }

    const c = ctx;
    c.setTransform(dpr, 0, 0, dpr, 0, 0);

    const minDim = Math.min(width, height);
    drawBackgroundWash(c, cfg, curIntensity, elapsed);

    const densityRatio = clamp(curDensity, 0.1, 1);
    const orbLimit = Math.max(2, Math.round((compact ? 4 : isMobile ? 5 : orbs.length) * densityRatio));
    const facetLimit = Math.max(
      2,
      Math.round((compact ? 5 : isMobile ? 7 : facets.length) * densityRatio),
    );
    const particleLimit = Math.max(
      6,
      Math.round((compact ? 14 : isMobile ? 20 : particles.length) * densityRatio),
    );

    // Back atmospheric glow orbs
    const lightMul = clamp((cfg.lightIntensity ?? 70) / 100, 0, 1);
    const sortedOrbs = orbs.slice(0, orbLimit).sort((a, b) => b.z - a.z);
    for (const orb of sortedOrbs) {
      drawOrb(c, orb, elapsed, minDim, cfg.isDark, curIntensity, lightMul);
    }

    // 3D tilted orbital rings with luminous satellite nodes
    if (curIntensity > 0.04) {
      const ringCount = compact ? 2 : rings.length;
      for (let i = 0; i < ringCount; i++) {
        drawRing(c, rings[i], elapsed, minDim, cfg.isDark, curIntensity * (0.72 + lightMul * 0.42));
      }
    }

    // Floating crystalline 3D octahedra (depth sorted far -> near)
    const sortedFacets = facets.slice(0, facetLimit).sort((a, b) => b.z - a.z);
    for (const f of sortedFacets) {
      drawFacet(c, f, elapsed, minDim, cfg.isDark, curIntensity * (0.75 + lightMul * 0.45));
    }

    // Depth-layered twinkling particles
    const focal = 1.65;
    for (let i = 0; i < particleLimit; i++) {
      const p = particles[i];
      const py = p.y + Math.sin(elapsed * p.speed + p.phase) * 0.1 + ptrY * (0.16 / p.z);
      const px = p.x + Math.cos(elapsed * p.speed * 0.72 + p.phase) * 0.08 + ptrX * (0.16 / p.z);
      const scale = focal / (focal + p.z);
      const sx = width * 0.5 + px * (compact ? width * 0.5 : minDim * 0.8) * scale;
      const sy = height * 0.5 + py * (compact ? height * 0.55 : minDim * 0.65) * scale;
      const rad = Math.max(0.9, p.size * (compact ? 0.75 : 1) * scale);
      const col = lerpRgb(curPrimary, curSecondary, p.colorMix);
      const twinkle = 0.5 + 0.5 * Math.sin(elapsed * 1.8 + p.phase);
      c.fillStyle = rgba(col, (cfg.isDark ? 0.74 : 0.52) * curIntensity * twinkle * scale);
      c.beginPath();
      c.arc(sx, sy, rad, 0, Math.PI * 2);
      c.fill();
    }
  };

  const loop = (ts: number) => {
    rafId = 0;
    if (!running || destroyed || document.hidden) {
      notify();
      return;
    }
    const cfg = getConfig();
    if (cfg.mode === 'off') {
      drawFrame(0, false);
      running = false;
      notify();
      return;
    }
    const dt = lastTs ? clamp((ts - lastTs) / 1000, 0.001, 0.05) : 0.016;
    lastTs = ts;
    drawFrame(dt, true);
    rafId = requestAnimationFrame(loop);
  };

  const onVisibilityChange = () => {
    if (document.hidden) {
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      lastTs = 0;
      notify();
    } else if (running && !destroyed) {
      const cfg = getConfig();
      if (cfg.mode !== 'off') {
        lastTs = 0;
        if (!rafId) rafId = requestAnimationFrame(loop);
      } else {
        drawFrame(0, false);
      }
      notify();
    }
  };

  document.addEventListener('visibilitychange', onVisibilityChange);

  const start = () => {
    if (destroyed || fallback) {
      notify();
      return;
    }
    resize();
    const cfg = getConfig();
    if (cfg.mode === 'off') {
      running = false;
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      drawFrame(0, false);
      notify();
      return;
    }
    running = true;
    lastTs = 0;
    drawFrame(0, false);
    if (!document.hidden && !rafId) {
      rafId = requestAnimationFrame(loop);
    }
    notify();
  };

  const stop = () => {
    running = false;
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
    lastTs = 0;
    notify();
  };

  const renderOnce = () => {
    if (destroyed || fallback) return;
    resize();
    drawFrame(0, false);
  };

  const syncConfig = () => {
    if (destroyed || fallback) return;
    const cfg = getConfig();
    if (cfg.mode !== 'off') {
      if (!running && !document.hidden) {
        start();
      } else {
        drawFrame(0, false);
      }
    } else {
      stop();
      drawFrame(0, false);
    }
  };

  const setPointer = (normX: number, normY: number) => {
    ptrTargetX = clamp(normX, -1, 1);
    ptrTargetY = clamp(normY, -1, 1);
  };

  const destroy = () => {
    destroyed = true;
    stop();
    document.removeEventListener('visibilitychange', onVisibilityChange);
  };

  return {
    start,
    stop,
    resize,
    renderOnce,
    syncConfig,
    setPointer,
    isFallback: () => fallback,
    isPaused: () => {
      const cfg = getConfig();
      return !running || document.hidden || cfg.mode === 'off' || fallback;
    },
    destroy,
  };
}
