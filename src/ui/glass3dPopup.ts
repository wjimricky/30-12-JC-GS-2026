/**
 * Global Glassmorphism 3D Animated Background Mount + Dedicated Customizer Pop-up
 * + Live Inline Previews inside Paramètres du site › Apparence.
 *
 * - Automatically mounts a persistent fixed full-viewport 3D stage
 *   (#gl3d-global-stage > fallback + canvas#gl3d-global-canvas + vignette)
 *   behind the entire site whenever `data-ui-style="glass"` is active.
 * - Uses pointer-events: none and z-index: 0 so UI interactions are never blocked.
 * - Pauses the global 3D loop automatically when the tab is hidden, when the
 *   dedicated #gl3d-dlg pop-up is open (avoiding two concurrent loops), when
 *   animations are turned off, or when Glassmorphism is disabled.
 * - Exposes full real-time Glassmorphism customization:
 *     blur (0–50 px), surface opacity, border transparency, light & reflections,
 *     accent color (theme sync or custom hex), shadow depth, component radius,
 *     3D speed, 3D intensity, 3D density, and animations toggle.
 * - Persists under localStorage `jcgs.glass3d.v1` and syncs bidirectionally with
 *   `siteSettings` (falling back to `jcgs.siteSettings.v1`).
 */

import {
  createGlass3dEngine,
  normalizeHex,
  parseColorToRgb,
  rgbToHex,
  shiftHueRgb,
  type Glass3dColorMode,
  type Glass3dConfig,
  type Glass3dEngine,
  type Glass3dMode,
} from './glass3dBackground.ts';
import {
  buildEditableRangeMarkup,
  syncEditableRangeForInput,
} from './editableRangeControl.ts';

export interface Glass3dPrefs {
  mode: Glass3dMode;
  modePicked: boolean;
  colorMode: Glass3dColorMode;
  customColor: string;
  intensity: number; // 0..100 (3D background intensity)
  speed: number; // 0..100 (3D background speed)
  density: number; // 10..100 (3D element density)
  blur: number; // 0..50 px
  surfaceOpacity: number; // 15..95 %
  borderOpacity: number; // 0..100 %
  lightIntensity: number; // 0..100 %
  shadowDepth: number; // 0..100 %
  radius: number; // 0..32 px
  animationsEnabled: boolean;
  haloAnim: boolean;
}

interface HaloSettings {
  on: boolean;
  fixed: boolean;
  anim: boolean;
  h1Color: string;
  h1Alpha: number;
  h1X: number;
  h1Y: number;
  h1W: number;
  h1H: number;
  h1Spread: number;
  h2Color: string;
  h2Alpha: number;
  h2X: number;
  h2Y: number;
  h2W: number;
  h2H: number;
  h2Spread: number;
}

const STORAGE_KEY = 'jcgs.glass3d.v1';
const SITE_SETTINGS_KEY = 'siteSettings';
const SITE_SETTINGS_LEGACY_KEY = 'jcgs.siteSettings.v1';
const GLOBAL_STAGE_ID = 'gl3d-global-stage';
const GLOBAL_CANVAS_ID = 'gl3d-global-canvas';

const DEFAULTS: Glass3dPrefs = {
  mode: 'active',
  modePicked: false,
  colorMode: 'theme',
  customColor: '#5B5CE6',
  intensity: 88,
  speed: 58,
  density: 82,
  blur: 15,
  surfaceOpacity: 56,
  borderOpacity: 55,
  lightIntensity: 70,
  shadowDepth: 62,
  radius: 16,
  animationsEnabled: true,
  haloAnim: true,
};

declare global {
  interface Window {
    __openGlass3dPopup?: () => void;
    __closeGlass3dPopup?: () => void;
    __getGlass3dPrefs?: () => Glass3dPrefs;
    __syncGlass3dPreviews?: () => void;
    __setGlass3dPrefs?: (patch: Partial<Glass3dPrefs>) => void;
    __resetGlass3dPrefs?: () => void;
    __glass3dReady?: boolean;
  }
}

const clampNum = (val: unknown, min: number, max: number, fallback: number): number => {
  if (val === null || val === undefined || val === '') return fallback;
  const n = typeof val === 'number' ? val : Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
};

function prefersReducedMotion(): boolean {
  try {
    return (
      document.documentElement.dataset.stRa === '1' ||
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    );
  } catch {
    return false;
  }
}

function readSiteSettings(): Record<string, unknown> {
  try {
    const raw =
      localStorage.getItem(SITE_SETTINGS_KEY) ||
      localStorage.getItem(SITE_SETTINGS_LEGACY_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function writeSiteSettingsPatch(patch: Record<string, unknown>): void {
  try {
    const cur = readSiteSettings();
    const next = {...cur, ...patch};
    localStorage.setItem(SITE_SETTINGS_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage errors in private browsing mode
  }
}

function sanitizePrefs(raw: unknown): Glass3dPrefs {
  const src = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const modePicked = src.modePicked === true;
  const modeRaw = src.mode;
  const mode: Glass3dMode =
    modeRaw === 'active' || modeRaw === 'reduced' || modeRaw === 'off'
      ? modeRaw
      : prefersReducedMotion()
        ? 'reduced'
        : DEFAULTS.mode;
  const colorMode: Glass3dColorMode = src.colorMode === 'custom' ? 'custom' : 'theme';
  const customColor = normalizeHex(String(src.customColor || '')) || DEFAULTS.customColor;
  const animationsEnabled =
    typeof src.animationsEnabled === 'boolean'
      ? src.animationsEnabled
      : mode !== 'off';
  const haloAnim = typeof src.haloAnim === 'boolean' ? src.haloAnim : DEFAULTS.haloAnim;

  return {
    mode: animationsEnabled ? mode : 'off',
    modePicked,
    colorMode,
    customColor,
    intensity: clampNum(src.intensity, 0, 100, DEFAULTS.intensity),
    speed: clampNum(src.speed, 0, 100, DEFAULTS.speed),
    density: clampNum(src.density, 10, 100, DEFAULTS.density),
    blur: clampNum(src.blur, 0, 50, DEFAULTS.blur),
    surfaceOpacity: clampNum(src.surfaceOpacity, 15, 95, DEFAULTS.surfaceOpacity),
    borderOpacity: clampNum(src.borderOpacity, 0, 100, DEFAULTS.borderOpacity),
    lightIntensity: clampNum(src.lightIntensity, 0, 100, DEFAULTS.lightIntensity),
    shadowDepth: clampNum(src.shadowDepth, 0, 100, DEFAULTS.shadowDepth),
    radius: clampNum(src.radius, 0, 32, DEFAULTS.radius),
    animationsEnabled,
    haloAnim,
  };
}

function loadPrefs(): Glass3dPrefs {
  const ss = readSiteSettings();
  const baseFromSite: Partial<Glass3dPrefs> = {};
  if (ss.gl_blur !== undefined) baseFromSite.blur = clampNum(ss.gl_blur, 0, 50, DEFAULTS.blur);
  if (ss.gl_op !== undefined) {
    baseFromSite.surfaceOpacity = clampNum(ss.gl_op, 15, 95, DEFAULTS.surfaceOpacity);
  }
  if (ss.gl_border_op !== undefined) {
    baseFromSite.borderOpacity = clampNum(ss.gl_border_op, 0, 100, DEFAULTS.borderOpacity);
  }
  if (ss.gl_light !== undefined) {
    baseFromSite.lightIntensity = clampNum(ss.gl_light, 0, 100, DEFAULTS.lightIntensity);
  }
  if (ss.gl_shadow_depth !== undefined) {
    baseFromSite.shadowDepth = clampNum(ss.gl_shadow_depth, 0, 100, DEFAULTS.shadowDepth);
  }
  if (ss.gl_radius !== undefined) {
    baseFromSite.radius = clampNum(ss.gl_radius, 0, 32, DEFAULTS.radius);
  }
  if (typeof ss.bk_anim === 'boolean') {
    baseFromSite.haloAnim = ss.bk_anim;
  }

  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return sanitizePrefs({
        ...DEFAULTS,
        ...baseFromSite,
        mode: prefersReducedMotion() ? 'reduced' : 'active',
        modePicked: false,
      });
    }
    const parsed = JSON.parse(raw);
    const merged: Record<string, unknown> = {
      ...DEFAULTS,
      ...baseFromSite,
      ...(parsed && typeof parsed === 'object' ? parsed : {}),
    };
    if (typeof ss.bk_anim === 'boolean') merged.haloAnim = ss.bk_anim;
    return sanitizePrefs(merged);
  } catch {
    return sanitizePrefs({
      ...DEFAULTS,
      ...baseFromSite,
      mode: prefersReducedMotion() ? 'reduced' : 'active',
      modePicked: false,
    });
  }
}

function savePrefs(prefs: Glass3dPrefs): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore storage errors in private mode
  }
  const isGlass = document.documentElement.dataset.uiStyle === 'glass';
  writeSiteSettingsPatch({
    gl_blur: prefs.blur,
    gl_op: prefs.surfaceOpacity,
    gl_border_op: prefs.borderOpacity,
    gl_light: prefs.lightIntensity,
    gl_shadow_depth: prefs.shadowDepth,
    gl_radius: prefs.radius,
    bk_anim: isGlass ? prefs.haloAnim : false,
  });
}

type BackgroundMode = 'halos' | 'glass3d';

function readBkMode(
  isGlass: boolean,
  liveOverrides?: Partial<Record<string, unknown>>,
): BackgroundMode {
  if (!isGlass) return 'halos';
  const ss = {...readSiteSettings(), ...(liveOverrides || {})};
  return ss.bk_mode === 'glass3d' ? 'glass3d' : 'halos';
}

function dispatchBkSync(detail: {bk_mode?: BackgroundMode; bk_anim?: boolean}): void {
  try {
    window.dispatchEvent(new CustomEvent('jcgs:bk-sync', {detail}));
  } catch {
    // Ignore if CustomEvent unavailable
  }
}

function readThemePalette(): {
  isDark: boolean;
  isGlass: boolean;
  primaryHex: string;
  accentHex: string;
  bgHex: string;
} {
  const root = document.documentElement;
  const cs = getComputedStyle(root);
  const t = root.dataset.t;
  const isDark =
    t === 'd' ||
    (t !== 'l' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-color-scheme: dark)').matches);
  const isGlass = root.dataset.uiStyle === 'glass';

  const pRaw = cs.getPropertyValue('--p').trim() || '#3B82F6';
  const acRaw = cs.getPropertyValue('--p2').trim() || cs.getPropertyValue('--ac').trim();
  const bgRaw = cs.getPropertyValue('--bg').trim() || (isDark ? '#0A0F1C' : '#EAF1FC');

  const pRgb = parseColorToRgb(pRaw) || {r: 59, g: 130, b: 246};
  const acRgb = parseColorToRgb(acRaw) || shiftHueRgb(pRgb, -38, 6, isDark ? 8 : -2);
  const bgRgb = parseColorToRgb(bgRaw) || (isDark ? {r: 10, g: 15, b: 28} : {r: 234, g: 241, b: 252});

  return {
    isDark,
    isGlass,
    primaryHex: rgbToHex(pRgb),
    accentHex: rgbToHex(acRgb),
    bgHex: rgbToHex(bgRgb),
  };
}

function readHaloSettings(
  prefs: Glass3dPrefs,
  theme: {isDark: boolean; isGlass: boolean; primaryHex: string; accentHex: string},
  liveOverrides?: Partial<Record<string, unknown>>,
): HaloSettings {
  const ss = {...readSiteSettings(), ...(liveOverrides || {})};
  const bkMode = readBkMode(theme.isGlass, liveOverrides);
  const on = bkMode === 'halos' && ss.bk_on !== false;
  const fixed = ss.bk_fx !== false;
  const anim =
    theme.isGlass &&
    bkMode === 'halos' &&
    (typeof ss.bk_anim === 'boolean' ? ss.bk_anim : prefs.haloAnim);

  const h1Raw = normalizeHex(String(ss.bk1c || ''));
  const h2Raw = normalizeHex(String(ss.bk2c || ''));

  const h1Color = h1Raw || theme.primaryHex;
  const h2Color = h2Raw || theme.accentHex;

  return {
    on,
    fixed,
    anim,
    h1Color,
    h1Alpha: clampNum(ss.bk1a, 0, 100, 20),
    h1X: clampNum(ss.bk1x, -50, 150, 88),
    h1Y: clampNum(ss.bk1y, -50, 150, -10),
    h1W: clampNum(ss.bk1w, 10, 150, 60),
    h1H: clampNum(ss.bk1h, 10, 150, 50),
    h1Spread: clampNum(ss.bk1s, 10, 100, 70),
    h2Color,
    h2Alpha: clampNum(ss.bk2a, 0, 100, 16),
    h2X: clampNum(ss.bk2x, -50, 150, -8),
    h2Y: clampNum(ss.bk2y, -50, 150, 105),
    h2W: clampNum(ss.bk2w, 10, 150, 55),
    h2H: clampNum(ss.bk2h, 10, 150, 45),
    h2Spread: clampNum(ss.bk2s, 10, 100, 70),
  };
}

function resolveEffectiveMode(prefs: Glass3dPrefs): Glass3dMode {
  if (!prefs.animationsEnabled || prefs.mode === 'off') return 'off';
  if (prefs.mode === 'reduced') return 'reduced';
  if (!prefs.modePicked && prefersReducedMotion()) return 'reduced';
  return 'active';
}

function syncCssVariables(
  prefs: Glass3dPrefs,
  liveHaloOverrides?: Partial<Record<string, unknown>>,
): {
  primary: string;
  secondary: string;
  isDark: boolean;
  isGlass: boolean;
  bkMode: BackgroundMode;
  halo: HaloSettings;
  effHaloAnim: boolean;
} {
  const root = document.documentElement;
  const theme = readThemePalette();
  const bkMode = readBkMode(theme.isGlass, liveHaloOverrides);
  const halo = readHaloSettings(prefs, theme, liveHaloOverrides);
  const effColor =
    prefs.colorMode === 'custom'
      ? normalizeHex(prefs.customColor) || halo.h1Color
      : halo.h1Color;
  const effRgb = parseColorToRgb(effColor) || {r: 59, g: 130, b: 246};
  const secHex =
    prefs.colorMode === 'custom'
      ? rgbToHex(shiftHueRgb(effRgb, 42, 6, theme.isDark ? 10 : -4))
      : halo.h2Color;
  const effMode = resolveEffectiveMode(prefs);
  const reduced = prefersReducedMotion();
  const effHaloAnim = theme.isGlass && bkMode === 'halos' && halo.on && halo.anim && !reduced;

  const setVar = (k: string, v: string) => {
    if (root.style.getPropertyValue(k) !== v) {
      root.style.setProperty(k, v);
    }
  };

  setVar('--gl3d-color', effColor);
  setVar('--gl3d-color-2', secHex);
  setVar('--gl3d-blur', `${prefs.blur}px`);
  setVar('--gl3d-intensity', (prefs.intensity / 100).toFixed(2));
  setVar('--gl3d-speed', (prefs.speed / 100).toFixed(2));
  setVar('--gl3d-density', (prefs.density / 100).toFixed(2));

  // Core global Glassmorphism theme variables (live-synced across entire site)
  setVar('--gl-blur', `${prefs.blur}px`);
  setVar('--gl-op', (prefs.surfaceOpacity / 100).toFixed(2));
  setVar('--gl-border-op', (prefs.borderOpacity / 100).toFixed(2));
  setVar('--gl-light', (prefs.lightIntensity / 100).toFixed(2));
  setVar('--gl-shadow-depth', (prefs.shadowDepth / 100).toFixed(2));
  setVar('--gl-radius', `${prefs.radius}px`);
  setVar('--gl-accent', effColor);
  setVar('--gl-accent-2', secHex);
  setVar('--gl-anim-on', effMode === 'off' ? '0' : '1');

  // Halo 1 & Halo 2 reusable CSS variables (amplified visibly in Glassmorphism)
  setVar('--gl-halo-on', halo.on ? '1' : '0');
  setVar('--gl-halo-anim', effHaloAnim ? '1' : '0');
  setVar('--gl-halo-play-state', effHaloAnim ? 'running' : 'paused');
  setVar('--gl-h1-color', halo.h1Color);
  setVar('--gl-h1-alpha', `${halo.h1Alpha}%`);
  setVar('--gl-h1-x', `${halo.h1X}%`);
  setVar('--gl-h1-y', `${halo.h1Y}%`);
  setVar('--gl-h1-w', `${halo.h1W}vmax`);
  setVar('--gl-h1-h', `${halo.h1H}vmax`);
  setVar('--gl-h1-spread', `${halo.h1Spread}%`);
  setVar('--gl-h2-color', halo.h2Color);
  setVar('--gl-h2-alpha', `${halo.h2Alpha}%`);
  setVar('--gl-h2-x', `${halo.h2X}%`);
  setVar('--gl-h2-y', `${halo.h2Y}%`);
  setVar('--gl-h2-w', `${halo.h2W}vmax`);
  setVar('--gl-h2-h', `${halo.h2H}vmax`);
  setVar('--gl-h2-spread', `${halo.h2Spread}%`);

  const animAttr = effMode === 'off' ? '0' : effMode === 'reduced' ? 'reduced' : '1';
  if (root.dataset.glAnim !== animAttr) {
    root.dataset.glAnim = animAttr;
  }
  if (root.dataset.bkMode !== bkMode) {
    root.dataset.bkMode = bkMode;
  }
  const haloOnAttr = halo.on ? '1' : '0';
  if (root.dataset.glHaloOn !== haloOnAttr) {
    root.dataset.glHaloOn = haloOnAttr;
  }
  const haloAnimAttr = effHaloAnim ? '1' : '0';
  if (root.dataset.glHaloAnim !== haloAnimAttr) {
    root.dataset.glHaloAnim = haloAnimAttr;
  }

  return {
    primary: effColor,
    secondary: secHex,
    isDark: theme.isDark,
    isGlass: theme.isGlass,
    bkMode,
    halo,
    effHaloAnim,
  };
}

function modeSummaryLabel(prefs: Glass3dPrefs): string {
  const eff = resolveEffectiveMode(prefs);
  const modeTxt = eff === 'off' ? 'Statique' : eff === 'reduced' ? 'Réduit' : 'Actif';
  const clrTxt = prefs.colorMode === 'custom' ? prefs.customColor : 'Thème actif';
  return `${modeTxt} · ${clrTxt} · Flou ${prefs.blur} px`;
}

function buildRangeRow(
  id: string,
  label: string,
  min: number,
  max: number,
  val: number,
  unit: string,
): string {
  return buildEditableRangeMarkup({
    id: `gl3d-${id}`,
    label,
    min,
    max,
    step: 1,
    value: val,
    unit,
    dataAttr: 'data-gl3d-range',
    dataValue: id,
    trackAttr: 'data-trk',
    trackValue: id,
  });
}

function buildDialogMarkup(): string {
  return `
    <div class="gl3d-shell" role="document">
      <div class="gl3d-stage" aria-hidden="true">
        <div class="gl3d-fallback"></div>
        <div class="gl3d-halo-layer" aria-hidden="true">
          <span class="gl3d-halo gl3d-halo-1"></span>
          <span class="gl3d-halo gl3d-halo-2"></span>
        </div>
        <canvas class="gl3d-canvas" id="gl3d-canvas"></canvas>
        <div class="gl3d-vignette"></div>
      </div>

      <div class="gl3d-ui" data-scroll-top="1" data-scroll-bottom="0">
        <header class="gl3d-hd">
          <div class="gl3d-sheet-handle" aria-hidden="true"></div>
          <div class="gl3d-hd-inner">
            <div class="gl3d-title-grp">
              <div class="gl3d-icon-badge" aria-hidden="true">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M12 2 3 7v10l9 5 9-5V7l-9-5Z"/>
                  <path d="m3 7 9 5 9-5"/>
                  <path d="M12 22V12"/>
                </svg>
              </div>
              <div class="gl3d-title-txt">
                <h2 id="gl3d-title">Studio Glassmorphism &amp; Fond 3D</h2>
                <p class="gl3d-sub" id="gl3d-subtitle">Aperçu en direct et réglages complets (flou jusqu’à 50 px)</p>
              </div>
            </div>
            <div class="gl3d-hd-acts">
              <span class="gl3d-status" id="gl3d-status" aria-live="polite">Actif</span>
              <button type="button" class="gl3d-close" id="gl3d-close" aria-label="Fermer la fenêtre du studio Glassmorphism" title="Fermer">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M18 6 6 18M6 6l12 12"/>
                </svg>
              </button>
            </div>
          </div>
        </header>

        <div class="gl3d-body" id="gl3d-body" tabindex="0" role="region" aria-label="Paramètres défilables du studio Glassmorphism">
          <div class="gl3d-showcase-bar">
            <div class="gl3d-hero-note" id="gl3d-theme-hint">
              <span class="gl3d-dot" id="gl3d-live-dot" aria-hidden="true"></span>
              <span id="gl3d-theme-hint-txt">Synchronisé avec le thème actif</span>
              <button type="button" class="gl3d-glass-cta" id="gl3d-enable-glass" hidden>Activer Glassmorphism</button>
            </div>
            <div class="gl3d-sample-cards" aria-hidden="true">
              <div class="gl3d-sample-card">
                <small>Surface vitrée</small>
                <strong id="gl3d-sample-blur">Flou 15 px</strong>
              </div>
              <div class="gl3d-sample-card">
                <small>Bordures &amp; lumière</small>
                <strong id="gl3d-sample-light">70 % · 55 %</strong>
              </div>
            </div>
          </div>

          <section class="gl3d-panel" aria-label="Personnalisation complète Glassmorphism et fond 3D">
            <div class="gl3d-row">
              <span class="gl3d-lbl" id="gl3d-mode-lbl">Animations du fond 3D</span>
              <div class="gl3d-seg-wrap">
                <div class="gl3d-seg" role="radiogroup" aria-labelledby="gl3d-mode-lbl">
                  <button type="button" role="radio" data-gl3d-mode="active" aria-checked="true">Actif</button>
                  <button type="button" role="radio" data-gl3d-mode="reduced" aria-checked="false">Réduit</button>
                  <button type="button" role="radio" data-gl3d-mode="off" aria-checked="false">Désactivé</button>
                </div>
                <label class="gl3d-switch">
                  <input type="checkbox" id="gl3d-anim-toggle" checked aria-label="Activer ou désactiver les animations">
                  <span>Animations 3D</span>
                </label>
              </div>
            </div>

            <div class="gl3d-row gl3d-halo-row">
              <div class="gl3d-halo-meta">
                <span class="gl3d-lbl" id="gl3d-halo-lbl">Halos d’arrière-plan (Halo 1 &amp; Halo 2)</span>
                <div class="gl3d-halo-swatches" aria-live="polite">
                  <span class="gl3d-halo-chip"><i id="gl3d-h1-dot"></i><span id="gl3d-h1-lbl">Halo 1</span></span>
                  <span class="gl3d-halo-chip"><i id="gl3d-h2-dot"></i><span id="gl3d-h2-lbl">Halo 2</span></span>
                </div>
              </div>
              <div class="gl3d-seg-wrap">
                <button type="button" class="gl3d-halo-toggle-btn is-on" id="gl3d-halo-anim-btn" aria-pressed="true">
                  <span class="gl3d-halo-toggle-dot" aria-hidden="true"></span>
                  <span id="gl3d-halo-anim-txt">Halos animés</span>
                </button>
              </div>
            </div>

            <div class="gl3d-row">
              <span class="gl3d-lbl" id="gl3d-cmode-lbl">Couleur d’accentuation</span>
              <div class="gl3d-seg" role="radiogroup" aria-labelledby="gl3d-cmode-lbl">
                <button type="button" role="radio" data-gl3d-cmode="theme" aria-checked="true">Suivre le thème</button>
                <button type="button" role="radio" data-gl3d-cmode="custom" aria-checked="false">Personnalisée</button>
              </div>
            </div>

            <div class="gl3d-color-row" id="gl3d-color-row">
              <div class="gl3d-color-meta">
                <span class="gl3d-swatch-preview" id="gl3d-sw-preview" aria-hidden="true"></span>
                <div>
                  <strong id="gl3d-color-name">Couleur active</strong>
                  <small id="gl3d-color-hex">#5B5CE6</small>
                </div>
              </div>
              <div class="gl3d-color-ctrl" id="gl3d-custom-ctrls">
                <label class="gl3d-picker-wrap" title="Choisir une couleur d’accentuation">
                  <span class="sr-only">Choisir une couleur d’accentuation</span>
                  <input type="color" id="gl3d-color-pick" value="#5B5CE6" aria-label="Sélecteur de couleur d’accentuation">
                </label>
                <input type="text" id="gl3d-color-hex-in" class="gl3d-hex-in" value="#5B5CE6" maxlength="7" spellcheck="false" autocomplete="off" inputmode="text" aria-label="Code hexadécimal de la couleur d’accentuation">
              </div>
            </div>

            <div class="gl3d-group-ttl">Matière vitrée &amp; surfaces</div>
            <div class="gl3d-sliders">
              ${buildRangeRow('blur', 'Intensité du flou', 0, 50, DEFAULTS.blur, ' px')}
              ${buildRangeRow('surfaceOpacity', 'Opacité des surfaces', 15, 95, DEFAULTS.surfaceOpacity, ' %')}
              ${buildRangeRow('borderOpacity', 'Transparence des bordures', 0, 100, DEFAULTS.borderOpacity, ' %')}
              ${buildRangeRow('lightIntensity', 'Lumière &amp; reflets', 0, 100, DEFAULTS.lightIntensity, ' %')}
              ${buildRangeRow('shadowDepth', 'Profondeur des ombres', 0, 100, DEFAULTS.shadowDepth, ' %')}
              ${buildRangeRow('radius', 'Arrondi des composants', 0, 32, DEFAULTS.radius, ' px')}
            </div>

            <div class="gl3d-group-ttl">Scène animée 3D</div>
            <div class="gl3d-sliders is-3col">
              ${buildRangeRow('intensity', 'Intensité 3D', 0, 100, DEFAULTS.intensity, ' %')}
              ${buildRangeRow('speed', 'Vitesse 3D', 0, 100, DEFAULTS.speed, ' %')}
              ${buildRangeRow('density', 'Densité 3D', 10, 100, DEFAULTS.density, ' %')}
            </div>
          </section>
        </div>

        <footer class="gl3d-ft">
          <p class="gl3d-ft-note" id="gl3d-ft-note">Enregistrement automatique dans le navigateur · Pause si onglet inactif ou mouvement réduit.</p>
          <div class="gl3d-ft-acts">
            <button type="button" class="gl3d-btn is-ghost" id="gl3d-reset">Réinitialiser</button>
            <button type="button" class="gl3d-btn is-primary" id="gl3d-done">Terminer</button>
          </div>
        </footer>
      </div>
    </div>
  `;
}

export function initGlass3dPopup(): void {
  if (window.__glass3dReady) return;
  window.__glass3dReady = true;

  let prefs = loadPrefs();
  let dlgEl: HTMLDialogElement | null = null;
  let popupEngine: Glass3dEngine | null = null;
  let globalStageEl: HTMLElement | null = null;
  let globalCanvasEl: HTMLCanvasElement | null = null;
  let globalEngine: Glass3dEngine | null = null;
  let openerEl: HTMLElement | null = null;
  let resizeObs: ResizeObserver | null = null;
  let sysMotionMq: MediaQueryList | null = null;
  let scanRaf = 0;
  let savedScrollY = 0;
  let scrollLocked = false;

  const setBackgroundScrollLock = (lock: boolean) => {
    const html = document.documentElement;
    const body = document.body;
    if (lock && !scrollLocked) {
      savedScrollY = window.scrollY || window.pageYOffset || 0;
      scrollLocked = true;
      html.classList.add('gl3d-modal-open');
      body.classList.add('gl3d-modal-open');
    } else if (!lock && scrollLocked) {
      scrollLocked = false;
      html.classList.remove('gl3d-modal-open');
      body.classList.remove('gl3d-modal-open');
      if (Math.abs((window.scrollY || 0) - savedScrollY) > 1) {
        window.scrollTo({top: savedScrollY, behavior: 'auto'});
      }
    }
  };

  const syncScrollIndicators = () => {
    if (!dlgEl) return;
    const uiEl = dlgEl.querySelector<HTMLElement>('.gl3d-ui');
    const bodyEl = dlgEl.querySelector<HTMLElement>('#gl3d-body');
    if (!uiEl || !bodyEl) return;
    const atTop = bodyEl.scrollTop <= 2;
    const atBottom = bodyEl.scrollTop + bodyEl.clientHeight >= bodyEl.scrollHeight - 2;
    const canScroll = bodyEl.scrollHeight > bodyEl.clientHeight + 4;
    uiEl.dataset.scrollTop = atTop ? '1' : '0';
    uiEl.dataset.scrollBottom = atBottom || !canScroll ? '1' : '0';
    uiEl.dataset.canScroll = canScroll ? '1' : '0';
  };

  // Live miniature preview engines mounted inside Paramètres du site › Apparence
  const miniEngines = new Map<HTMLCanvasElement, Glass3dEngine>();

  const liveHaloOverrides: Record<string, unknown> = {};

  const getEngineConfig = (): Glass3dConfig => {
    const theme = readThemePalette();
    const halo = readHaloSettings(prefs, theme, liveHaloOverrides);
    return {
      mode: resolveEffectiveMode(prefs),
      colorMode: prefs.colorMode,
      customColor: prefs.customColor,
      intensity: prefs.intensity,
      speed: prefs.speed,
      density: prefs.density,
      blur: prefs.blur,
      lightIntensity: prefs.lightIntensity,
      transparentWash: halo.on,
      isDark: theme.isDark,
      primaryHex: halo.on ? halo.h1Color : theme.primaryHex,
      accentHex: halo.on ? halo.h2Color : theme.accentHex,
      bgHex: theme.bgHex,
    };
  };

  const applyCanvasBlur = (canvasEl: HTMLCanvasElement | null, mode: 'global' | 'popup' | 'mini') => {
    if (!canvasEl) return;
    if (mode === 'global') {
      // Keep the global 3D scene crisp behind the frosted glass UI panels so backdrop-filter does the optical frosting!
      if (canvasEl.style.filter !== 'none') canvasEl.style.filter = 'none';
      return;
    }
    const maxBlur = mode === 'mini' ? 6 : window.innerWidth <= 640 ? 10 : 14;
    const eff = Math.min(maxBlur, prefs.blur * (mode === 'mini' ? 0.14 : 0.12));
    const val = eff > 0.4 ? `blur(${eff.toFixed(1)}px)` : 'none';
    if (canvasEl.style.filter !== val) canvasEl.style.filter = val;
  };

  // PARTIE 1 — Global persistent fixed 3D background mounted directly inside document.body
  const ensureGlobalStage = (): void => {
    if (globalStageEl && globalStageEl.isConnected) return;
    let stage = document.getElementById(GLOBAL_STAGE_ID);
    if (!stage) {
      stage = document.createElement('div');
      stage.id = GLOBAL_STAGE_ID;
      stage.className = 'gl3d-global-stage';
      stage.setAttribute('aria-hidden', 'true');
      stage.setAttribute('role', 'presentation');
      stage.innerHTML = `
        <div class="gl3d-global-fallback" aria-hidden="true"></div>
        <div class="gl3d-halo-layer" aria-hidden="true">
          <span class="gl3d-halo gl3d-halo-1"></span>
          <span class="gl3d-halo gl3d-halo-2"></span>
        </div>
        <canvas id="${GLOBAL_CANVAS_ID}" class="gl3d-global-canvas" aria-hidden="true"></canvas>
        <div class="gl3d-global-vignette" aria-hidden="true"></div>
      `;
      document.body.prepend(stage);
    }
    globalStageEl = stage;
    globalCanvasEl = stage.querySelector<HTMLCanvasElement>(`#${GLOBAL_CANVAS_ID}`);
    if (globalCanvasEl && !globalEngine) {
      globalEngine = createGlass3dEngine(globalCanvasEl, getEngineConfig, {
        fullscreen: true,
        onStateChange: (st) => {
          if (globalStageEl) {
            globalStageEl.classList.toggle('is-fallback', st.fallback);
          }
        },
      });
      if (globalEngine.isFallback()) {
        stage.classList.add('is-fallback');
      }
    }
  };

  const syncGlobalBackground = () => {
    ensureGlobalStage();
    const theme = readThemePalette();
    const bkMode = readBkMode(theme.isGlass, liveHaloOverrides);
    const effMode = resolveEffectiveMode(prefs);
    const popupOpen = Boolean(dlgEl && dlgEl.open);
    const shouldShow = theme.isGlass;
    const show3d = theme.isGlass && bkMode === 'glass3d';
    const shouldAnimate = show3d && effMode !== 'off' && !popupOpen && !document.hidden;

    if (globalStageEl) {
      globalStageEl.dataset.active = shouldShow ? '1' : '0';
      globalStageEl.dataset.bkMode = bkMode;
      globalStageEl.dataset.mode = effMode;
      globalStageEl.hidden = !shouldShow;
    }

    if (!globalEngine || !globalCanvasEl) return;
    applyCanvasBlur(globalCanvasEl, 'global');

    if (!show3d) {
      globalEngine.stop();
      return;
    }

    if (effMode === 'off') {
      globalEngine.stop();
      globalEngine.renderOnce();
      return;
    }

    if (shouldAnimate) {
      globalEngine.resize();
      globalEngine.syncConfig();
      globalEngine.start();
    } else {
      // Pause while pop-up is open or tab is hidden to conserve GPU/battery
      globalEngine.stop();
    }
  };

  const updateToggleButtons = () => {
    const theme = readThemePalette();
    const bkMode = readBkMode(theme.isGlass, liveHaloOverrides);
    const eff = resolveEffectiveMode(prefs);
    const isOn = theme.isGlass && bkMode === 'glass3d' && eff !== 'off';
    const isReduced = eff === 'reduced';
    document.querySelectorAll<HTMLButtonElement>('[data-toggle-gl3d]').forEach((btn) => {
      const compact = btn.dataset.compact === '1';
      btn.classList.toggle('is-on', isOn);
      btn.setAttribute('aria-pressed', String(isOn));
      btn.setAttribute(
        'aria-label',
        !theme.isGlass
          ? 'Activer le thème Glassmorphism pour utiliser le fond animé 3D'
          : isOn
            ? 'Désactiver le fond animé 3D Glassmorphism'
            : 'Activer le fond animé 3D Glassmorphism',
      );
      btn.title = !theme.isGlass
        ? 'Sélectionnez le thème Glassmorphism dans Apparence'
        : isOn
          ? 'Cliquez pour désactiver le fond animé 3D'
          : 'Cliquez pour activer le fond animé 3D';
      const txtEl = btn.querySelector<HTMLElement>('[data-gl3d-toggle-txt]');
      const label = compact
        ? isOn
          ? isReduced
            ? '3D réduit'
            : '3D actif'
          : '3D inactif'
        : isOn
          ? isReduced
            ? 'Fond 3D réduit'
            : 'Fond 3D actif'
          : 'Fond 3D désactivé';
      if (txtEl && txtEl.textContent !== label) {
        txtEl.textContent = label;
      }
    });
  };

  const updateInlineMeta = () => {
    const label = modeSummaryLabel(prefs);
    document.querySelectorAll<HTMLElement>('[data-gl3d-meta]').forEach((el) => {
      if (el.textContent !== label) el.textContent = label;
    });
    const eff = resolveEffectiveMode(prefs);
    document.querySelectorAll<HTMLElement>('[data-gl3d-stage-pv]').forEach((stage) => {
      stage.dataset.mode = eff;
    });
    updateToggleButtons();
  };

  const scanInlinePreviews = () => {
    const canvases = Array.from(document.querySelectorAll<HTMLCanvasElement>('canvas[data-gl3d-preview]'));
    const liveSet = new Set(canvases);

    for (const [cv, eng] of miniEngines.entries()) {
      if (!liveSet.has(cv) || !cv.isConnected) {
        eng.destroy();
        miniEngines.delete(cv);
      }
    }

    for (const cv of canvases) {
      let eng = miniEngines.get(cv);
      const rect = cv.getBoundingClientRect();
      const hidden = !cv.offsetParent && rect.width === 0;
      if (!eng) {
        eng = createGlass3dEngine(cv, getEngineConfig, {compact: true});
        miniEngines.set(cv, eng);
        applyCanvasBlur(cv, 'mini');
        if (!hidden) eng.start();
      } else {
        applyCanvasBlur(cv, 'mini');
        if (hidden) {
          eng.stop();
        } else {
          eng.resize();
          eng.syncConfig();
        }
      }
    }

    updateInlineMeta();
  };

  const schedulePreviewScan = () => {
    if (scanRaf) return;
    scanRaf = requestAnimationFrame(() => {
      scanRaf = 0;
      scanInlinePreviews();
    });
  };

  const syncAllEngines = () => {
    syncCssVariables(prefs, liveHaloOverrides);
    updateInlineMeta();
    syncGlobalBackground();

    for (const [cv, eng] of miniEngines.entries()) {
      if (!cv.isConnected) {
        eng.destroy();
        miniEngines.delete(cv);
        continue;
      }
      applyCanvasBlur(cv, 'mini');
      eng.syncConfig();
    }
    if (dlgEl && dlgEl.open) {
      updateDialogUI();
      popupEngine?.syncConfig();
    }
  };

  const updateDialogUI = (engineState?: {paused: boolean; fallback: boolean}) => {
    const synced = syncCssVariables(prefs, liveHaloOverrides);
    updateInlineMeta();
    if (!dlgEl) return;

    const effMode = resolveEffectiveMode(prefs);
    const statusEl = dlgEl.querySelector<HTMLElement>('#gl3d-status');
    const isFallback = engineState?.fallback || (popupEngine ? popupEngine.isFallback() : false);
    const isPaused = engineState?.paused ?? (popupEngine ? popupEngine.isPaused() : true);
    if (statusEl) {
      if (isFallback) {
        statusEl.textContent = 'Statique (fallback)';
        statusEl.dataset.state = 'static';
      } else if (effMode === 'off') {
        statusEl.textContent = 'Désactivé';
        statusEl.dataset.state = 'off';
      } else if (effMode === 'reduced') {
        statusEl.textContent = 'Réduit (lent)';
        statusEl.dataset.state = 'reduced';
      } else if (isPaused && !dlgEl.open) {
        statusEl.textContent = 'En pause';
        statusEl.dataset.state = 'paused';
      } else {
        statusEl.textContent = 'Actif';
        statusEl.dataset.state = 'active';
      }
    }

    dlgEl.dataset.mode = effMode;
    dlgEl.dataset.bkMode = synced.bkMode;
    dlgEl.dataset.static = isFallback || effMode === 'off' ? '1' : '0';

    dlgEl.querySelectorAll<HTMLButtonElement>('[data-gl3d-mode]').forEach((btn) => {
      const on = btn.dataset.gl3dMode === effMode;
      btn.setAttribute('aria-checked', String(on));
      btn.classList.toggle('is-on', on);
      btn.tabIndex = on ? 0 : -1;
    });

    const animToggle = dlgEl.querySelector<HTMLInputElement>('#gl3d-anim-toggle');
    if (animToggle) {
      animToggle.checked = effMode !== 'off';
    }

    // Halo 1 & Halo 2 animation toggle button + live swatch indicators
    const haloBtn = dlgEl.querySelector<HTMLButtonElement>('#gl3d-halo-anim-btn');
    const haloTxt = dlgEl.querySelector<HTMLElement>('#gl3d-halo-anim-txt');
    const h1Dot = dlgEl.querySelector<HTMLElement>('#gl3d-h1-dot');
    const h2Dot = dlgEl.querySelector<HTMLElement>('#gl3d-h2-dot');
    const h1Lbl = dlgEl.querySelector<HTMLElement>('#gl3d-h1-lbl');
    const h2Lbl = dlgEl.querySelector<HTMLElement>('#gl3d-h2-lbl');
    const canAnimateHalos = synced.isGlass && synced.bkMode === 'halos' && synced.halo.on;
    if (haloBtn) {
      haloBtn.classList.toggle('is-on', synced.effHaloAnim);
      haloBtn.setAttribute('aria-pressed', String(synced.effHaloAnim));
      haloBtn.disabled = !canAnimateHalos;
    }
    if (haloTxt) {
      haloTxt.textContent = !synced.isGlass
        ? 'Halos statiques (Standard)'
        : synced.bkMode === 'glass3d'
          ? 'Mode Fond 3D actif'
          : !synced.halo.on
            ? 'Halos masqués'
            : synced.effHaloAnim
              ? 'Halos animés'
              : 'Halos statiques';
    }
    if (h1Dot) h1Dot.style.background = synced.halo.h1Color;
    if (h2Dot) h2Dot.style.background = synced.halo.h2Color;
    if (h1Lbl) h1Lbl.textContent = `Halo 1 · ${synced.halo.h1Color}`;
    if (h2Lbl) h2Lbl.textContent = `Halo 2 · ${synced.halo.h2Color}`;

    dlgEl.querySelectorAll<HTMLButtonElement>('[data-gl3d-cmode]').forEach((btn) => {
      const on = btn.dataset.gl3dCmode === prefs.colorMode;
      btn.setAttribute('aria-checked', String(on));
      btn.classList.toggle('is-on', on);
      btn.tabIndex = on ? 0 : -1;
    });

    const swPreview = dlgEl.querySelector<HTMLElement>('#gl3d-sw-preview');
    const colorName = dlgEl.querySelector<HTMLElement>('#gl3d-color-name');
    const colorHex = dlgEl.querySelector<HTMLElement>('#gl3d-color-hex');
    const colorPick = dlgEl.querySelector<HTMLInputElement>('#gl3d-color-pick');
    const hexIn = dlgEl.querySelector<HTMLInputElement>('#gl3d-color-hex-in');
    const customCtrls = dlgEl.querySelector<HTMLElement>('#gl3d-custom-ctrls');
    const liveDot = dlgEl.querySelector<HTMLElement>('#gl3d-live-dot');
    const hintTxt = dlgEl.querySelector<HTMLElement>('#gl3d-theme-hint-txt');
    const enableGlassBtn = dlgEl.querySelector<HTMLButtonElement>('#gl3d-enable-glass');
    const sampleBlur = dlgEl.querySelector<HTMLElement>('#gl3d-sample-blur');
    const sampleLight = dlgEl.querySelector<HTMLElement>('#gl3d-sample-light');

    if (swPreview) {
      swPreview.style.background = `linear-gradient(135deg, ${synced.primary}, ${synced.secondary})`;
    }
    if (liveDot) {
      liveDot.style.background = synced.primary;
    }
    if (sampleBlur) {
      sampleBlur.textContent = `Flou ${prefs.blur} px · Opacité ${prefs.surfaceOpacity} %`;
    }
    if (sampleLight) {
      sampleLight.textContent = `Lum. ${prefs.lightIntensity} % · Bord ${prefs.borderOpacity} %`;
    }
    if (colorName) {
      colorName.textContent =
        prefs.colorMode === 'custom' ? 'Couleur personnalisée' : 'Couleur du thème actif';
    }
    if (colorHex) {
      colorHex.textContent = `${synced.primary} → ${synced.secondary}`;
    }
    if (colorPick) {
      colorPick.value = prefs.colorMode === 'custom' ? prefs.customColor : synced.primary;
    }
    if (hexIn && document.activeElement !== hexIn) {
      hexIn.value = prefs.colorMode === 'custom' ? prefs.customColor : synced.primary;
      hexIn.removeAttribute('aria-invalid');
    }
    if (customCtrls) {
      customCtrls.classList.toggle('is-themed', prefs.colorMode === 'theme');
    }
    if (hintTxt) {
      if (prefs.colorMode === 'custom') {
        hintTxt.textContent = `Accent personnalisé (${prefs.customColor})${synced.isGlass ? '' : ' · Style Standard actif'}`;
      } else {
        hintTxt.textContent = synced.isGlass
          ? `Glassmorphism actif (${synced.isDark ? 'sombre' : 'clair'}) · Fond 3D visible sur le site`
          : `Style Standard actif (${synced.isDark ? 'sombre' : 'clair'})`;
      }
    }
    if (enableGlassBtn) {
      enableGlassBtn.hidden = synced.isGlass;
    }

    const sliders: Array<{
      key:
        | 'blur'
        | 'surfaceOpacity'
        | 'borderOpacity'
        | 'lightIntensity'
        | 'shadowDepth'
        | 'radius'
        | 'intensity'
        | 'speed'
        | 'density';
      unit: string;
      min: number;
      max: number;
    }> = [
      {key: 'blur', unit: ' px', min: 0, max: 50},
      {key: 'surfaceOpacity', unit: ' %', min: 15, max: 95},
      {key: 'borderOpacity', unit: ' %', min: 0, max: 100},
      {key: 'lightIntensity', unit: ' %', min: 0, max: 100},
      {key: 'shadowDepth', unit: ' %', min: 0, max: 100},
      {key: 'radius', unit: ' px', min: 0, max: 32},
      {key: 'intensity', unit: ' %', min: 0, max: 100},
      {key: 'speed', unit: ' %', min: 0, max: 100},
      {key: 'density', unit: ' %', min: 10, max: 100},
    ];

    for (const s of sliders) {
      const val = prefs[s.key];
      const inp = dlgEl.querySelector<HTMLInputElement>(`#gl3d-${s.key}`);
      const out = dlgEl.querySelector<HTMLOutputElement>(`#gl3d-${s.key}-out`);
      const trk = dlgEl.querySelector<HTMLElement>(`[data-trk="${s.key}"]`);
      const ratio = (val - s.min) / (s.max - s.min);
      if (inp) {
        if (inp.value !== String(val)) inp.value = String(val);
        inp.setAttribute('aria-valuetext', `${val}${s.unit}`);
        syncEditableRangeForInput(inp);
      }
      if (out) out.textContent = `${val}${s.unit}`;
      if (trk) trk.style.setProperty('--r', ratio.toFixed(4));
    }

    const canvasEl = dlgEl.querySelector<HTMLCanvasElement>('#gl3d-canvas');
    applyCanvasBlur(canvasEl, 'popup');

    const panelEl = dlgEl.querySelector<HTMLElement>('.gl3d-panel');
    if (panelEl) {
      const panelBlur =
        window.innerWidth <= 640 ? Math.min(24, prefs.blur) : Math.min(50, prefs.blur);
      panelEl.style.setProperty('--gl3d-panel-blur', `${panelBlur}px`);
    }

    const ftNote = dlgEl.querySelector<HTMLElement>('#gl3d-ft-note');
    if (ftNote) {
      if (isFallback) {
        ftNote.textContent = 'Affichage statique de secours (rendu Canvas indisponible).';
      } else if (effMode === 'reduced') {
        ftNote.textContent = 'Mode réduit actif : animation 3D douce et apaisée.';
      } else if (effMode === 'off') {
        ftNote.textContent = 'Animations désactivées : fond statique de secours actif.';
      } else {
        ftNote.textContent =
          'Réglages sauvegardés en temps réel · Fond global en pause quand cette fenêtre est ouverte.';
      }
    }
  };

  let liveSliderRaf = 0;
  let deferredSaveTimer = 0;
  let dirtySliderKeys = new Set<string>();
  let sliderDomCache: Map<
    string,
    {inp: HTMLInputElement; out: HTMLOutputElement | null; trk: HTMLElement | null; min: number; max: number; unit: string}
  > | null = null;
  let liveSampleBlurEl: HTMLElement | null = null;
  let liveSampleLightEl: HTMLElement | null = null;
  let livePanelEl: HTMLElement | null = null;
  let liveCanvasEl: HTMLCanvasElement | null = null;

  const ensureLiveDomCache = () => {
    if (!dlgEl || sliderDomCache) return;
    const map = new Map<
      string,
      {inp: HTMLInputElement; out: HTMLOutputElement | null; trk: HTMLElement | null; min: number; max: number; unit: string}
    >();
    const defs: Array<{key: string; min: number; max: number; unit: string}> = [
      {key: 'blur', unit: ' px', min: 0, max: 50},
      {key: 'surfaceOpacity', unit: ' %', min: 15, max: 95},
      {key: 'borderOpacity', unit: ' %', min: 0, max: 100},
      {key: 'lightIntensity', unit: ' %', min: 0, max: 100},
      {key: 'shadowDepth', unit: ' %', min: 0, max: 100},
      {key: 'radius', unit: ' px', min: 0, max: 32},
      {key: 'intensity', unit: ' %', min: 0, max: 100},
      {key: 'speed', unit: ' %', min: 0, max: 100},
      {key: 'density', unit: ' %', min: 10, max: 100},
    ];
    for (const d of defs) {
      const inp = dlgEl.querySelector<HTMLInputElement>(`#gl3d-${d.key}`);
      if (!inp) continue;
      map.set(d.key, {
        inp,
        out: dlgEl.querySelector<HTMLOutputElement>(`#gl3d-${d.key}-out`),
        trk: dlgEl.querySelector<HTMLElement>(`[data-trk="${d.key}"]`),
        min: d.min,
        max: d.max,
        unit: d.unit,
      });
    }
    sliderDomCache = map;
    liveSampleBlurEl = dlgEl.querySelector<HTMLElement>('#gl3d-sample-blur');
    liveSampleLightEl = dlgEl.querySelector<HTMLElement>('#gl3d-sample-light');
    livePanelEl = dlgEl.querySelector<HTMLElement>('.gl3d-panel');
    liveCanvasEl = dlgEl.querySelector<HTMLCanvasElement>('#gl3d-canvas');
  };

  const flushDeferredSave = () => {
    if (deferredSaveTimer) {
      window.clearTimeout(deferredSaveTimer);
      deferredSaveTimer = 0;
    }
    savePrefs(prefs);
    updateInlineMeta();
    syncGlobalBackground();
    for (const [cv, eng] of miniEngines.entries()) {
      if (!cv.isConnected) {
        eng.destroy();
        miniEngines.delete(cv);
        continue;
      }
      applyCanvasBlur(cv, 'mini');
      eng.syncConfig();
    }
  };

  const scheduleDeferredSave = () => {
    if (deferredSaveTimer) window.clearTimeout(deferredSaveTimer);
    deferredSaveTimer = window.setTimeout(() => {
      deferredSaveTimer = 0;
      flushDeferredSave();
    }, 220);
  };

  const flushLiveSliderUpdate = () => {
    liveSliderRaf = 0;
    syncCssVariables(prefs, liveHaloOverrides);
    if (!dlgEl || !dlgEl.open) return;
    ensureLiveDomCache();
    if (sliderDomCache && dirtySliderKeys.size > 0) {
      for (const key of dirtySliderKeys) {
        const ref = sliderDomCache.get(key);
        if (!ref) continue;
        const val = prefs[key as 'blur' | 'surfaceOpacity' | 'borderOpacity' | 'lightIntensity' | 'shadowDepth' | 'radius' | 'intensity' | 'speed' | 'density'];
        const ratio = (val - ref.min) / (ref.max - ref.min);
        if (ref.trk) ref.trk.style.setProperty('--r', ratio.toFixed(4));
        if (ref.out) ref.out.textContent = `${val}${ref.unit}`;
        ref.inp.setAttribute('aria-valuetext', `${val}${ref.unit}`);
        syncEditableRangeForInput(ref.inp);
      }
      dirtySliderKeys.clear();
    }
    if (liveSampleBlurEl) {
      liveSampleBlurEl.textContent = `Flou ${prefs.blur} px · Opacité ${prefs.surfaceOpacity} %`;
    }
    if (liveSampleLightEl) {
      liveSampleLightEl.textContent = `Lum. ${prefs.lightIntensity} % · Bord ${prefs.borderOpacity} %`;
    }
    if (liveCanvasEl) applyCanvasBlur(liveCanvasEl, 'popup');
    if (livePanelEl) {
      const panelBlur =
        window.innerWidth <= 640 ? Math.min(24, prefs.blur) : Math.min(50, prefs.blur);
      livePanelEl.style.setProperty('--gl3d-panel-blur', `${panelBlur}px`);
    }
    popupEngine?.syncConfig();
  };

  const applyPrefsChangeLive = (key: string, patch: Partial<Glass3dPrefs>) => {
    prefs = sanitizePrefs({...prefs, ...patch});
    dirtySliderKeys.add(key);
    if (!liveSliderRaf) {
      liveSliderRaf = window.requestAnimationFrame(flushLiveSliderUpdate);
    }
    scheduleDeferredSave();
  };

  const applyPrefsChange = (patch: Partial<Glass3dPrefs>, persist = true) => {
    if (liveSliderRaf) {
      window.cancelAnimationFrame(liveSliderRaf);
      liveSliderRaf = 0;
    }
    dirtySliderKeys.clear();
    prefs = sanitizePrefs({...prefs, ...patch});
    if (persist) {
      if (deferredSaveTimer) {
        window.clearTimeout(deferredSaveTimer);
        deferredSaveTimer = 0;
      }
      savePrefs(prefs);
    }
    syncAllEngines();
  };

  const enableGlassThemeFromPopup = () => {
    writeSiteSettingsPatch({
      ui_style: 'glass',
      bk_mode: 'glass3d',
      gl_blur: prefs.blur,
      gl_op: prefs.surfaceOpacity,
      gl_border_op: prefs.borderOpacity,
      gl_light: prefs.lightIntensity,
      gl_shadow_depth: prefs.shadowDepth,
      gl_radius: prefs.radius,
    });
    document.documentElement.dataset.uiStyle = 'glass';
    document.documentElement.dataset.bkMode = 'glass3d';
    const radio = document.querySelector<HTMLButtonElement>('[data-rk="ui_style"][data-rv="glass"]');
    if (radio) radio.click();
    dispatchBkSync({bk_mode: 'glass3d'});
    syncAllEngines();
  };

  const ensureDialog = (): HTMLDialogElement => {
    if (dlgEl) return dlgEl;
    const dlg = document.createElement('dialog');
    dlg.id = 'gl3d-dlg';
    dlg.className = 'gl3d-dlg';
    dlg.setAttribute('aria-labelledby', 'gl3d-title');
    dlg.setAttribute('aria-describedby', 'gl3d-subtitle');
    dlg.innerHTML = buildDialogMarkup();
    document.body.appendChild(dlg);
    dlgEl = dlg;

    const canvas = dlg.querySelector<HTMLCanvasElement>('#gl3d-canvas');
    if (canvas) {
      popupEngine = createGlass3dEngine(canvas, getEngineConfig, (st) => updateDialogUI(st));
      if (popupEngine.isFallback()) {
        dlg.classList.add('is-fallback');
      }
    }

    const closePopup = () => {
      if (dlg.open) dlg.close();
    };

    dlg.querySelector('#gl3d-close')?.addEventListener('click', closePopup);
    dlg.querySelector('#gl3d-done')?.addEventListener('click', closePopup);
    dlg.querySelector('#gl3d-enable-glass')?.addEventListener('click', enableGlassThemeFromPopup);
    dlg.querySelector('#gl3d-reset')?.addEventListener('click', () => {
      Object.keys(liveHaloOverrides).forEach((k) => delete liveHaloOverrides[k]);
      applyPrefsChange({
        ...DEFAULTS,
        mode: 'active',
        modePicked: true,
        animationsEnabled: true,
        haloAnim: true,
      });
    });

    dlg.addEventListener('click', (e) => {
      if (e.target === dlg) closePopup();
    });

    dlg.addEventListener('close', () => {
      setBackgroundScrollLock(false);
      if (popupEngine) popupEngine.stop();
      syncGlobalBackground();
      updateDialogUI({paused: true, fallback: popupEngine?.isFallback() || false});
      if (openerEl && document.contains(openerEl)) {
        try {
          openerEl.focus({preventScroll: true});
        } catch {
          // Ignore focus errors
        }
      }
      openerEl = null;
    });

    const bodyEl = dlg.querySelector<HTMLElement>('#gl3d-body');
    bodyEl?.addEventListener('scroll', syncScrollIndicators, {passive: true});

    dlg.querySelectorAll<HTMLButtonElement>('[data-gl3d-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const next = btn.dataset.gl3dMode as Glass3dMode;
        if (next === 'active' || next === 'reduced' || next === 'off') {
          applyPrefsChange({
            mode: next,
            modePicked: true,
            animationsEnabled: next !== 'off',
          });
        }
      });
    });

    const animToggle = dlg.querySelector<HTMLInputElement>('#gl3d-anim-toggle');
    animToggle?.addEventListener('change', () => {
      const on = animToggle.checked;
      applyPrefsChange({
        animationsEnabled: on,
        mode: on ? 'active' : 'off',
        modePicked: true,
      });
    });

    const haloAnimBtn = dlg.querySelector<HTMLButtonElement>('#gl3d-halo-anim-btn');
    haloAnimBtn?.addEventListener('click', () => {
      const theme = readThemePalette();
      if (!theme.isGlass || readBkMode(true, liveHaloOverrides) !== 'halos') return;
      const next = !prefs.haloAnim;
      delete liveHaloOverrides.bk_anim;
      applyPrefsChange({haloAnim: next}, true);
      dispatchBkSync({bk_anim: next});
    });

    dlg.querySelectorAll<HTMLButtonElement>('[data-gl3d-cmode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const next = btn.dataset.gl3dCmode === 'custom' ? 'custom' : 'theme';
        if (next === 'custom' && !normalizeHex(prefs.customColor)) {
          const theme = readThemePalette();
          applyPrefsChange({colorMode: next, customColor: theme.primaryHex});
        } else {
          applyPrefsChange({colorMode: next});
        }
      });
    });

    dlg.addEventListener('keydown', (e) => {
      const target = e.target as HTMLElement | null;
      if (!target || target.getAttribute('role') !== 'radio') return;
      if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) return;
      const group = target.closest('[role="radiogroup"]');
      if (!group) return;
      const items = Array.from(group.querySelectorAll<HTMLButtonElement>('[role="radio"]'));
      if (!items.length) return;
      e.preventDefault();
      const idx = Math.max(0, items.indexOf(target as HTMLButtonElement));
      const nextIdx =
        e.key === 'Home'
          ? 0
          : e.key === 'End'
            ? items.length - 1
            : (idx + (e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : items.length - 1)) %
              items.length;
      items[nextIdx].click();
      items[nextIdx].focus();
    });

    const colorPick = dlg.querySelector<HTMLInputElement>('#gl3d-color-pick');
    colorPick?.addEventListener('input', () => {
      const hx = normalizeHex(colorPick.value);
      if (hx) applyPrefsChange({colorMode: 'custom', customColor: hx});
    });

    const hexIn = dlg.querySelector<HTMLInputElement>('#gl3d-color-hex-in');
    hexIn?.addEventListener('input', () => {
      const hx = normalizeHex(hexIn.value);
      if (hx) {
        hexIn.removeAttribute('aria-invalid');
        applyPrefsChange({colorMode: 'custom', customColor: hx});
      } else if (hexIn.value.trim().length >= 4) {
        hexIn.setAttribute('aria-invalid', 'true');
      }
    });
    hexIn?.addEventListener('blur', () => {
      const hx = normalizeHex(hexIn.value);
      if (hx) {
        hexIn.value = hx;
        hexIn.removeAttribute('aria-invalid');
      } else {
        const fallback =
          prefs.colorMode === 'custom' ? prefs.customColor : readThemePalette().primaryHex;
        hexIn.value = fallback;
        hexIn.removeAttribute('aria-invalid');
      }
    });

    dlg.querySelectorAll<HTMLInputElement>('[data-gl3d-range]').forEach((inp) => {
      type SliderKey =
        | 'blur'
        | 'surfaceOpacity'
        | 'borderOpacity'
        | 'lightIntensity'
        | 'shadowDepth'
        | 'radius'
        | 'intensity'
        | 'speed'
        | 'density';
      const key = inp.dataset.gl3dRange as SliderKey;
      inp.addEventListener('input', () => {
        const val = Number(inp.value);
        if (key && Number.isFinite(val)) {
          applyPrefsChangeLive(key, {[key]: val});
        }
      }, {passive: true});
      inp.addEventListener('change', () => {
        const val = Number(inp.value);
        if (key && Number.isFinite(val)) {
          prefs = sanitizePrefs({...prefs, [key]: val});
        }
        flushDeferredSave();
      }, {passive: true});
    });

    const shell = dlg.querySelector<HTMLElement>('.gl3d-shell');
    shell?.addEventListener('pointermove', (e) => {
      if (!popupEngine || !dlg.open) return;
      const rect = shell.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const nx = ((e.clientX - rect.left) / rect.width - 0.5) * 2;
      const ny = ((e.clientY - rect.top) / rect.height - 0.5) * 2;
      popupEngine.setPointer(nx, ny);
    });
    shell?.addEventListener('pointerleave', () => {
      popupEngine?.setPointer(0, 0);
    });

    if (typeof ResizeObserver === 'function' && shell) {
      resizeObs = new ResizeObserver(() => {
        syncScrollIndicators();
        if (dlg.open && popupEngine) {
          popupEngine.resize();
          updateDialogUI();
          if (resolveEffectiveMode(prefs) === 'off') {
            popupEngine.renderOnce();
          }
        }
      });
      resizeObs.observe(shell);
    }

    return dlg;
  };

  const openPopup = () => {
    const active = document.activeElement;
    if (active instanceof HTMLElement && active !== document.body) {
      openerEl = active;
    }
    const dlg = ensureDialog();
    updateDialogUI();
    if (!dlg.open) {
      dlg.showModal();
    }
    setBackgroundScrollLock(true);
    const bodyEl = dlg.querySelector<HTMLElement>('#gl3d-body');
    if (bodyEl) bodyEl.scrollTop = 0;
    // Pause global background loop while pop-up renders full interactive stage
    syncGlobalBackground();
    requestAnimationFrame(() => {
      if (popupEngine) {
        popupEngine.resize();
        popupEngine.start();
      }
      updateDialogUI();
      syncScrollIndicators();
    });
  };

  const closePopup = () => {
    if (dlgEl && dlgEl.open) {
      dlgEl.close();
    }
  };

  window.__openGlass3dPopup = openPopup;
  window.__closeGlass3dPopup = closePopup;
  window.__getGlass3dPrefs = () => ({...prefs});
  window.__setGlass3dPrefs = (patch) => applyPrefsChange(patch, true);
  window.__resetGlass3dPrefs = () =>
    applyPrefsChange({
      ...DEFAULTS,
      mode: 'active',
      modePicked: true,
      animationsEnabled: true,
    });
  window.__syncGlass3dPreviews = () => {
    syncAllEngines();
    schedulePreviewScan();
  };

  // Initial mount: global 3D background stage + CSS vars + inline previews
  ensureGlobalStage();
  syncAllEngines();
  schedulePreviewScan();

  // Gentle passive parallax for the global 3D background on desktop pointers
  let lastPtrTs = 0;
  window.addEventListener(
    'pointermove',
    (e) => {
      if (!globalEngine || (dlgEl && dlgEl.open)) return;
      if (!readThemePalette().isGlass || readBkMode(true, liveHaloOverrides) !== 'glass3d' || resolveEffectiveMode(prefs) !== 'active') return;
      const now = performance.now();
      if (now - lastPtrTs < 24) return;
      lastPtrTs = now;
      const w = window.innerWidth || 1;
      const h = window.innerHeight || 1;
      globalEngine.setPointer((e.clientX / w - 0.5) * 2, (e.clientY / h - 0.5) * 2);
    },
    {passive: true},
  );

  window.addEventListener(
    'resize',
    () => {
      if (globalEngine && readThemePalette().isGlass && readBkMode(true, liveHaloOverrides) === 'glass3d') {
        globalEngine.resize();
        if (resolveEffectiveMode(prefs) === 'off') globalEngine.renderOnce();
      }
    },
    {passive: true},
  );

  // Sync changes made inside Paramètres du site (data-k for gl_* & bk*, data-st-hex for Halo colors, data-bkr reset)
  const handleSiteSettingEvent = (e: Event, persist: boolean) => {
    const target = e.target as HTMLInputElement | null;
    if (!target || !target.dataset) return;

    const hexKey = target.dataset.stHex;
    if (hexKey && (hexKey === 'bk1c' || hexKey === 'bk2c')) {
      const hx = normalizeHex(target.value);
      if (hx) {
        liveHaloOverrides[hexKey] = hx;
        syncAllEngines();
      }
      return;
    }

    const key = target.dataset.k || target.dataset.rk;
    if (!key) return;

    if (key === 'bk_on' || key === 'bk_fx') {
      liveHaloOverrides[key] = target.checked;
      syncAllEngines();
      return;
    }
    if (key === 'bk_anim') {
      const on = target.checked;
      delete liveHaloOverrides.bk_anim;
      applyPrefsChange({haloAnim: on}, persist);
      return;
    }
    if (key === 'bk1c' || key === 'bk2c') {
      const hx = normalizeHex(target.value);
      liveHaloOverrides[key] = hx || '';
      syncAllEngines();
      return;
    }
    if (/^bk[12][axywhs]$/.test(key)) {
      const val = Number(target.value);
      if (Number.isFinite(val)) {
        liveHaloOverrides[key] = val;
        syncAllEngines();
      }
      return;
    }

    const val = Number(target.value);
    if (!Number.isFinite(val)) return;
    if (key === 'gl_blur') applyPrefsChange({blur: val}, persist);
    else if (key === 'gl_op') applyPrefsChange({surfaceOpacity: val}, persist);
    else if (key === 'gl_border_op') applyPrefsChange({borderOpacity: val}, persist);
    else if (key === 'gl_light') applyPrefsChange({lightIntensity: val}, persist);
    else if (key === 'gl_shadow_depth') applyPrefsChange({shadowDepth: val}, persist);
    else if (key === 'gl_radius') applyPrefsChange({radius: val}, persist);
  };

  document.addEventListener('input', (e) => handleSiteSettingEvent(e, false), true);
  document.addEventListener('change', (e) => handleSiteSettingEvent(e, true), true);

  // Sync reset button in Paramètres du site › Arrière-plan
  document.addEventListener('click', (e) => {
    const bkr = (e.target as HTMLElement | null)?.closest?.('[data-bkr]');
    if (!bkr) return;
    Object.keys(liveHaloOverrides).forEach((k) => delete liveHaloOverrides[k]);
    const isGlass = readThemePalette().isGlass;
    prefs = sanitizePrefs({...prefs, haloAnim: isGlass});
    requestAnimationFrame(() => syncAllEngines());
  });

  // React automatically to live theme/style/bk-mode/dark-mode/reduced-motion changes
  const rootObserver = new MutationObserver(() => {
    const theme = readThemePalette();
    if (!theme.isGlass && prefs.haloAnim) {
      prefs = sanitizePrefs({...prefs, haloAnim: false});
    }
    syncAllEngines();
  });
  rootObserver.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-ui-style', 'data-bk-mode', 'data-t', 'data-st-ra'],
  });

  // Watch DOM only for relevant [data-gl3d-preview] mounts/unmounts inside #stwin / theme panel
  const domObserver = new MutationObserver((mutations) => {
    let relevant = false;
    for (let i = 0; i < mutations.length; i++) {
      const m = mutations[i];
      const tgt = m.target;
      if (m.type === 'attributes') {
        if (
          tgt instanceof Element &&
          (tgt.id === 'stwin' ||
            tgt.classList.contains('th-tab-panel') ||
            tgt.id === 'th-panel-gl3d' ||
            tgt.hasAttribute('data-gl3d-preview') ||
            tgt.closest('#stwin, #th-panel-gl3d'))
        ) {
          relevant = true;
          break;
        }
      } else if (m.type === 'childList') {
        const lists = [m.addedNodes, m.removedNodes];
        for (const list of lists) {
          for (let j = 0; j < list.length; j++) {
            const n = list[j];
            if (!(n instanceof Element)) continue;
            if (
              n.id === 'stwin' ||
              n.hasAttribute('data-gl3d-preview') ||
              (n.childElementCount > 0 && n.querySelector('[data-gl3d-preview], #stwin'))
            ) {
              relevant = true;
              break;
            }
          }
          if (relevant) break;
        }
        if (relevant) break;
      }
    }
    if (relevant) schedulePreviewScan();
  });
  domObserver.observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['hidden'],
  });

  document.addEventListener('visibilitychange', () => {
    syncGlobalBackground();
  });

  try {
    sysMotionMq = window.matchMedia('(prefers-reduced-motion: reduce)');
    sysMotionMq.addEventListener('change', () => {
      syncAllEngines();
    });
  } catch {
    // Ignore unsupported matchMedia
  }

  document.addEventListener('click', (e) => {
    const toggleBtn = (e.target as HTMLElement | null)?.closest?.('[data-toggle-gl3d]');
    if (toggleBtn) {
      e.preventDefault();
      e.stopPropagation();
      const theme = readThemePalette();
      if (!theme.isGlass) {
        openPopup();
        return;
      }
      const bkMode = readBkMode(true, liveHaloOverrides);
      const currentlyOn = bkMode === 'glass3d' && resolveEffectiveMode(prefs) !== 'off';
      if (currentlyOn) {
        applyPrefsChange(
          {
            animationsEnabled: false,
            mode: 'off',
            modePicked: true,
          },
          true,
        );
      } else {
        writeSiteSettingsPatch({bk_mode: 'glass3d'});
        document.documentElement.dataset.bkMode = 'glass3d';
        dispatchBkSync({bk_mode: 'glass3d'});
        applyPrefsChange(
          {
            animationsEnabled: true,
            mode: 'active',
            modePicked: true,
          },
          true,
        );
      }
      return;
    }

    const trigger = (e.target as HTMLElement | null)?.closest?.('[data-open-gl3d]');
    if (!trigger) return;
    e.preventDefault();
    const dlg = trigger.closest('dialog');
    if (dlg && dlg.id === 'dg' && dlg.open) {
      (dlg as HTMLDialogElement).close();
    }
    openPopup();
  });

  window.addEventListener('storage', (e) => {
    if (e.key !== STORAGE_KEY && e.key !== SITE_SETTINGS_KEY) return;
    prefs = loadPrefs();
    syncAllEngines();
  });

  window.addEventListener('beforeunload', () => {
    setBackgroundScrollLock(false);
    rootObserver.disconnect();
    domObserver.disconnect();
    resizeObs?.disconnect();
    for (const eng of miniEngines.values()) eng.destroy();
    miniEngines.clear();
    popupEngine?.destroy();
    globalEngine?.destroy();
  });
}
