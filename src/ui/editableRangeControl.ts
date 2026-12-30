/**
 * Composant réutilisable d'entrée numérique éditable synchronisée pour tous les
 * contrôles `<input type="range">` de l'application.
 *
 * - Synchronisation bidirectionnelle temps réel (slider <-> champ numérique).
 * - Contrainte [min, max], respect du pas `step` et des décimales.
 * - Conservation de l'unité affichée (px, %, °, j, mois, ms, €, etc.).
 * - Validation stricte (refus non numérique, retour visuel discret, clamp à la
 *   borne la plus proche sur Entrée/blur, restauration via Échap).
 * - Accessibilité complète (label associé, min/max/step, inputmode="decimal",
 *   aria-invalid, focus visible, annonces via aria-live="polite").
 */

export interface EditableRangeOptions {
  id: string;
  label: string;
  min: number;
  max: number;
  step?: number;
  value: number;
  unit?: string;
  dataAttr?: string;
  dataValue?: string;
  rangeClass?: string;
  trackAttr?: string;
  trackValue?: string;
  wrapperClass?: string;
}

export interface ParsedRangeMeta {
  min: number;
  max: number;
  step: number;
  isAnyStep: boolean;
  decimals: number;
  unit: string;
  unitDisplay: string;
  showPlusSign: boolean;
  labelText: string;
}

interface EnhancedRangeState {
  range: HTMLInputElement;
  numInput: HTMLInputElement;
  unitEl: HTMLElement | null;
  wrapEl: HTMLElement;
  hostEl: HTMLElement;
  trkEl: HTMLElement | null;
  fillEl: HTMLElement | null;
  tipEl: HTMLElement | null;
  errEl: HTMLElement;
  meta: ParsedRangeMeta;
  lastValid: number;
  valueOnFocus: number;
  lastRenderedVal: number;
  lastDisplayedNum: string;
  editing: boolean;
  syncing: boolean;
  isExistingNum: boolean;
  invalidTimer: number;
  visualRaf: number;
  pendingVisualVal: number | null;
  legacyOutputs: HTMLElement[];
}

const ENHANCED_RANGES = new WeakMap<HTMLInputElement, EnhancedRangeState>();
const ENHANCED_NUMS = new WeakMap<HTMLInputElement, EnhancedRangeState>();

let liveRegionEl: HTMLElement | null = null;
let lastAnnounceText = '';
let lastAnnounceAt = 0;
let autoEnhanceStarted = false;
let observer: MutationObserver | null = null;
let scanRaf = 0;
let activeDragCount = 0;
let pendingScanAfterDrag = false;

/**
 * Calcule le nombre de décimales autorisées par un pas `step`.
 */
export function getDecimalsForStep(step: number): number {
  if (!Number.isFinite(step) || step <= 0) return 0;
  const s = step.toString().toLowerCase();
  if (s.includes('e-')) {
    const [base, expStr] = s.split('e-');
    const exp = parseInt(expStr, 10) || 0;
    const fracLen = (base.split('.')[1] || '').length;
    return Math.min(8, exp + fracLen);
  }
  const dot = s.indexOf('.');
  return dot === -1 ? 0 : Math.min(8, s.length - dot - 1);
}

/**
 * Parse une saisie numérique (accepte virgule ou point décimal, espaces FR).
 */
export function parseLocaleNumber(raw: string): number | null {
  const cleaned = String(raw ?? '')
    .replace(/[\s\u00a0\u202f]+/g, '')
    .replace(',', '.');
  if (!cleaned) return null;
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(cleaned)) return null;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : null;
}

/**
 * Indique si une chaîne correspond à un état de saisie intermédiaire (ex: "-", "12.").
 */
function isIntermediateNumericInput(raw: string): boolean {
  const s = String(raw ?? '').replace(/[\s\u00a0\u202f]+/g, '').replace(',', '.');
  return s === '' || s === '-' || s === '+' || s === '.' || s === '-.' || s === '+.';
}

/**
 * Contraint une valeur dans [min, max].
 */
export function clampToBounds(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

/**
 * Aligne une valeur sur le pas `step` en évitant les erreurs flottantes.
 */
export function snapToStep(
  value: number,
  min: number,
  max: number,
  step: number,
  isAnyStep = false,
): number {
  const clamped = clampToBounds(value, min, max);
  if (isAnyStep || !Number.isFinite(step) || step <= 0) {
    return clamped;
  }
  const decimals = Math.max(getDecimalsForStep(step), getDecimalsForStep(min));
  const steps = Math.round((clamped - min) / step);
  const snapped = min + steps * step;
  const rounded = Number(snapped.toFixed(decimals));
  return clampToBounds(rounded, min, max);
}

/**
 * Vérifie si une valeur respecte le pas `step` (avec tolérance flottante).
 */
function matchesStep(value: number, min: number, step: number, isAnyStep: boolean): boolean {
  if (isAnyStep || !Number.isFinite(step) || step <= 0) return true;
  const k = (value - min) / step;
  return Math.abs(k - Math.round(k)) < 1e-6;
}

/**
 * Formate un nombre pour la valeur HTML d'un input numérique (point décimal).
 */
export function formatInputValue(value: number, decimals: number): string {
  if (!Number.isFinite(value)) return '0';
  if (decimals <= 0) return String(Math.round(value));
  const fixed = value.toFixed(decimals);
  return fixed.replace(/\.?0+$/, '') || '0';
}

/**
 * Formate un nombre pour l'affichage lisible (virgule FR si décimal).
 */
export function formatDisplayValue(value: number, decimals: number, showPlusSign = false): string {
  if (!Number.isFinite(value)) return '0';
  const rounded = decimals <= 0 ? Math.round(value) : Number(value.toFixed(decimals));
  const prefix = showPlusSign && rounded > 0 ? '+' : '';
  return prefix + rounded.toLocaleString('fr-FR', {maximumFractionDigits: Math.max(0, decimals)});
}

function escapeAttr(value: string): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/**
 * Construit le balisage HTML réutilisable d'un slider accompagné d'un champ
 * numérique éditable (utilisé directement par le studio Glassmorphism 3D).
 */
export function buildEditableRangeMarkup(opts: EditableRangeOptions): string {
  const step = opts.step != null && opts.step > 0 ? opts.step : 1;
  const decimals = getDecimalsForStep(step);
  const clamped = snapToStep(opts.value, opts.min, opts.max, step, false);
  const ratio = opts.max > opts.min ? (clamped - opts.min) / (opts.max - opts.min) : 0;
  const unit = opts.unit ?? '';
  const unitTrim = unit.trim();
  const numId = `${opts.id}-num`;
  const errId = `${opts.id}-err`;
  const outId = `${opts.id}-out`;
  const dataAttrPart = opts.dataAttr ? ` ${opts.dataAttr}="${escapeAttr(opts.dataValue ?? '')}"` : '';
  const rangeClsPart = opts.rangeClass ? ` class="${escapeAttr(opts.rangeClass)}"` : '';
  const trackAttrPart = opts.trackAttr ? ` ${opts.trackAttr}="${escapeAttr(opts.trackValue ?? '')}"` : '';
  const wrapCls = opts.wrapperClass ? `gl3d-sl-item er-host ${opts.wrapperClass}` : 'gl3d-sl-item er-host';
  const displayVal = formatDisplayValue(clamped, decimals);
  const inputVal = formatInputValue(clamped, decimals);

  return `
    <div class="${escapeAttr(wrapCls)}" data-er-managed="1">
      <div class="gl3d-sl-hd er-hd">
        <label for="${escapeAttr(opts.id)}">${opts.label}</label>
        <output id="${escapeAttr(outId)}" class="er-legacy-out" for="${escapeAttr(opts.id)}">${escapeAttr(displayVal + unit)}</output>
        <div class="er-num-wrap" data-er-wrap="1">
          <input
            id="${escapeAttr(numId)}"
            type="number"
            class="er-num-input"
            inputmode="decimal"
            min="${opts.min}"
            max="${opts.max}"
            step="${step}"
            value="${escapeAttr(inputVal)}"
            data-er-for="${escapeAttr(opts.id)}"
            data-er-unit="${escapeAttr(unit)}"
            aria-label="${escapeAttr(stripHtml(opts.label) + (unitTrim ? ' (' + unitTrim + ')' : ''))}"
            aria-describedby="${escapeAttr(errId)}"
          >
          ${unitTrim ? `<span class="er-unit" aria-hidden="true">${escapeAttr(unitTrim)}</span>` : ''}
        </div>
      </div>
      <div class="gl3d-sl-trk"${trackAttrPart} style="--r:${ratio.toFixed(4)}">
        <input id="${escapeAttr(opts.id)}" type="range"${rangeClsPart} min="${opts.min}" max="${opts.max}" step="${step}" value="${escapeAttr(inputVal)}"${dataAttrPart} aria-valuetext="${escapeAttr(displayVal + unit)}" data-er-ready="1">
      </div>
      <span id="${escapeAttr(errId)}" class="er-err" role="status" aria-live="polite" hidden></span>
    </div>
  `;
}

function stripHtml(html: string): string {
  const tmp = document.createElement('div');
  tmp.innerHTML = html;
  return (tmp.textContent || '').trim();
}

function ensureLiveRegion(): HTMLElement {
  if (liveRegionEl && liveRegionEl.isConnected) return liveRegionEl;
  let el = document.getElementById('er-live-region');
  if (!el) {
    el = document.createElement('div');
    el.id = 'er-live-region';
    el.className = 'er-sr-only';
    el.setAttribute('aria-live', 'polite');
    el.setAttribute('aria-atomic', 'true');
    document.body.appendChild(el);
  }
  liveRegionEl = el;
  return el;
}

function announce(message: string): void {
  const msg = message.trim();
  if (!msg) return;
  const now = Date.now();
  if (msg === lastAnnounceText && now - lastAnnounceAt < 250) return;
  lastAnnounceText = msg;
  lastAnnounceAt = now;
  const region = ensureLiveRegion();
  region.textContent = '';
  window.setTimeout(() => {
    if (region.isConnected) region.textContent = msg;
  }, 20);
}

/**
 * Extrait l'unité (px, %, °, j, mois, ms, s, €, Ar, etc.) d'une chaîne formatée.
 */
export function extractUnitFromText(text: string): {unit: string; unitDisplay: string} {
  const raw = String(text ?? '').trim();
  if (!raw) return {unit: '', unitDisplay: ''};
  const m = raw.match(/^[+-]?\s*[\d\s\u00a0\u202f.,]+(\s*[^\d\s\u00a0\u202f.,+-].*)$/);
  if (!m) return {unit: '', unitDisplay: ''};
  const full = m[1];
  const trimmed = full.trim();
  return {unit: full, unitDisplay: trimmed};
}

function readRangeBounds(range: HTMLInputElement): {
  min: number;
  max: number;
  step: number;
  isAnyStep: boolean;
  decimals: number;
} {
  const minRaw = range.min !== '' ? Number(range.min) : 0;
  const maxRaw = range.max !== '' ? Number(range.max) : 100;
  const min = Number.isFinite(minRaw) ? minRaw : 0;
  const max = Number.isFinite(maxRaw) && maxRaw >= min ? maxRaw : min + 100;
  const isAnyStep = range.step === 'any';
  const stepRaw = isAnyStep ? 0.01 : range.step !== '' ? Number(range.step) : 1;
  const step = Number.isFinite(stepRaw) && stepRaw > 0 ? stepRaw : 1;
  const decimals = isAnyStep ? 2 : Math.max(getDecimalsForStep(step), getDecimalsForStep(min));
  return {min, max, step, isAnyStep, decimals};
}

function findSliderLabel(range: HTMLInputElement, container: HTMLElement | null): string {
  if (range.id) {
    const lbl = document.querySelector(`label[for="${CSS.escape(range.id)}"]`);
    if (lbl) {
      const clone = lbl.cloneNode(true) as HTMLElement;
      clone.querySelectorAll('output, b, .er-num-wrap, .er-err').forEach((n) => n.remove());
      const txt = (clone.textContent || '').trim();
      if (txt) return txt;
    }
  }
  const aria = range.getAttribute('aria-label');
  if (aria) return aria.trim();
  if (container) {
    const lbl = container.querySelector('label, .rg-lb, .st-rt > span');
    if (lbl) {
      const clone = lbl.cloneNode(true) as HTMLElement;
      clone.querySelectorAll('output, b, .er-num-wrap, .er-err').forEach((n) => n.remove());
      const txt = (clone.textContent || '').trim();
      if (txt) return txt;
    }
    const tvsSpan = container.querySelector(':scope > span');
    if (tvsSpan) {
      const clone = tvsSpan.cloneNode(true) as HTMLElement;
      clone.querySelectorAll('b, output, .er-num-wrap').forEach((n) => n.remove());
      const txt = (clone.textContent || '').trim();
      if (txt) return txt;
    }
  }
  return 'Valeur';
}

function collectLegacyOutputs(range: HTMLInputElement, container: HTMLElement | null): HTMLElement[] {
  const out: HTMLElement[] = [];
  if (!container) return out;
  const selectors = [
    'output[data-o]',
    'output[id$="-out"]',
    'output[data-hsl-val]',
    'output',
    '.rg-val',
    'b[data-o]',
    ':scope > span > b',
  ];
  for (const sel of selectors) {
    container.querySelectorAll<HTMLElement>(sel).forEach((el) => {
      if (el.closest('.er-num-wrap') || el.classList.contains('rg-pill') || el.classList.contains('st-rtip')) {
        return;
      }
      if (!out.includes(el)) out.push(el);
    });
    if (out.length > 0 && sel !== 'output') break;
  }
  // Pour les sliders de trésorerie (`label.tvs`), garder le <b> dans le DOM mais masqué.
  if (container.classList.contains('tvs')) {
    const b = container.querySelector<HTMLElement>(':scope > span > b');
    if (b && !out.includes(b)) out.push(b);
  }
  void range;
  return out;
}

function inferMeta(
  range: HTMLInputElement,
  container: HTMLElement | null,
  legacyOutputs: HTMLElement[],
  explicitUnit?: string,
): ParsedRangeMeta {
  const {min, max, step, isAnyStep, decimals} = readRangeBounds(range);
  const labelText = findSliderLabel(range, container);

  let unit = explicitUnit ?? range.dataset.erUnit ?? '';
  let unitDisplay = unit.trim();

  if (!unit) {
    const candidates: string[] = [];
    if (range.hasAttribute('aria-valuetext')) {
      candidates.push(range.getAttribute('aria-valuetext') || '');
    }
    legacyOutputs.forEach((el) => candidates.push(el.textContent || ''));
    const unitBadge = container?.querySelector('.st-bdg-unit');
    if (unitBadge?.textContent) {
      unit = unitBadge.textContent.trim();
      unitDisplay = unit;
    } else {
      for (const c of candidates) {
        const parsed = extractUnitFromText(c);
        if (parsed.unitDisplay) {
          unit = parsed.unit;
          unitDisplay = parsed.unitDisplay;
          break;
        }
      }
    }
  }

  // Convention "+X %" sur le simulateur de trésorerie (p / f)
  const showPlusSign = Boolean(
    range.dataset.sk === 'p' || range.dataset.sk === 'f',
  );

  return {min, max, step, isAnyStep, decimals, unit, unitDisplay, showPlusSign, labelText};
}

function computeInputWidthCh(meta: ParsedRangeMeta): number {
  const minLen = formatInputValue(meta.min, meta.decimals).length;
  const maxLen = formatInputValue(meta.max, meta.decimals).length;
  const digits = Math.max(minLen, maxLen, 2);
  return Math.min(7.5, Math.max(3.4, digits + 1.2));
}

function flushRangeTrackVisuals(state: EnhancedRangeState, val: number): void {
  const {range, meta, trkEl} = state;
  const ratio = meta.max > meta.min ? clampToBounds((val - meta.min) / (meta.max - meta.min), 0, 1) : 0;
  const ratioStr = ratio.toFixed(4);
  if (trkEl) {
    trkEl.style.setProperty('--r', ratioStr);
    if (trkEl.classList.contains('rg-trk')) {
      const nextLow = ratio < 0.2 ? '1' : '0';
      if (trkEl.dataset.low !== nextLow) trkEl.dataset.low = nextLow;
    }
  } else {
    range.style.setProperty('--r', ratioStr);
  }
  const ariaTxt = formatDisplayValue(val, meta.decimals, meta.showPlusSign) + meta.unit;
  if (range.getAttribute('aria-valuetext') !== ariaTxt) {
    range.setAttribute('aria-valuetext', ariaTxt);
  }
  if (state.tipEl && state.tipEl.textContent !== ariaTxt) {
    state.tipEl.textContent = ariaTxt;
  }
  if (document.activeElement !== state.numInput) {
    const formatted = formatInputValue(val, meta.decimals);
    if (state.lastDisplayedNum !== formatted || state.numInput.value !== formatted) {
      state.syncing = true;
      try {
        state.numInput.value = formatted;
        state.lastDisplayedNum = formatted;
      } finally {
        state.syncing = false;
      }
    }
  }
  state.lastRenderedVal = val;
}

function scheduleRangeTrackVisuals(state: EnhancedRangeState, val: number, immediate = false): void {
  state.pendingVisualVal = val;
  if (immediate) {
    if (state.visualRaf) {
      window.cancelAnimationFrame(state.visualRaf);
      state.visualRaf = 0;
    }
    const target = state.pendingVisualVal;
    state.pendingVisualVal = null;
    flushRangeTrackVisuals(state, target);
    return;
  }
  if (state.visualRaf) return;
  state.visualRaf = window.requestAnimationFrame(() => {
    state.visualRaf = 0;
    const target = state.pendingVisualVal;
    state.pendingVisualVal = null;
    if (target != null && state.range.isConnected) {
      flushRangeTrackVisuals(state, target);
    }
  });
}

function updateRangeTrackVisuals(state: EnhancedRangeState, val: number): void {
  scheduleRangeTrackVisuals(state, val, true);
}

function setDraggingState(state: EnhancedRangeState, dragging: boolean): void {
  const already = state.hostEl.dataset.erDragging === '1';
  if (dragging === already) return;
  if (dragging) {
    state.hostEl.dataset.erDragging = '1';
    if (state.trkEl) state.trkEl.dataset.erDragging = '1';
    activeDragCount += 1;
  } else {
    delete state.hostEl.dataset.erDragging;
    if (state.trkEl) delete state.trkEl.dataset.erDragging;
    activeDragCount = Math.max(0, activeDragCount - 1);
    if (activeDragCount === 0 && pendingScanAfterDrag) {
      pendingScanAfterDrag = false;
      scheduleScan();
    }
  }
}

function clearFeedback(state: EnhancedRangeState): void {
  if (state.invalidTimer) {
    window.clearTimeout(state.invalidTimer);
    state.invalidTimer = 0;
  }
  state.wrapEl.classList.remove('is-invalid', 'is-clamped');
  state.numInput.removeAttribute('aria-invalid');
  state.errEl.textContent = '';
  state.errEl.hidden = true;
}

function showFeedback(
  state: EnhancedRangeState,
  message: string,
  kind: 'invalid' | 'clamped',
  autoHideMs = 0,
): void {
  if (state.invalidTimer) {
    window.clearTimeout(state.invalidTimer);
    state.invalidTimer = 0;
  }
  state.wrapEl.classList.toggle('is-invalid', kind === 'invalid');
  state.wrapEl.classList.toggle('is-clamped', kind === 'clamped');
  if (kind === 'invalid') {
    state.numInput.setAttribute('aria-invalid', 'true');
  } else {
    state.numInput.removeAttribute('aria-invalid');
  }
  state.errEl.textContent = message;
  state.errEl.hidden = !message;
  if (message) announce(message);
  if (autoHideMs > 0) {
    state.invalidTimer = window.setTimeout(() => {
      if (state.wrapEl.isConnected) clearFeedback(state);
    }, autoHideMs);
  }
}

function formatUnitSuffix(meta: ParsedRangeMeta): string {
  if (!meta.unitDisplay) return '';
  return meta.unit && meta.unit.startsWith(' ') ? meta.unit : ` ${meta.unitDisplay}`;
}

function applyValueToRange(
  state: EnhancedRangeState,
  nextVal: number,
  dispatchChange: boolean,
): void {
  const {range, meta} = state;
  const formatted = formatInputValue(nextVal, meta.decimals);
  const prevNum = Number(range.value);
  const changed = !Number.isFinite(prevNum) || Math.abs(prevNum - nextVal) > 1e-9;

  state.syncing = true;
  try {
    if (changed || range.value !== formatted) {
      range.value = formatted;
    }
    updateRangeTrackVisuals(state, nextVal);
    if (changed) {
      range.dispatchEvent(new Event('input', {bubbles: true}));
    }
    if (dispatchChange) {
      range.dispatchEvent(new Event('change', {bubbles: true}));
    }
  } finally {
    state.syncing = false;
  }
}

function handleNumInput(state: EnhancedRangeState): void {
  if (state.syncing) return;
  const {numInput, meta} = state;
  const raw = numInput.value;

  // Refus natif navigateur (ex. saisie collée non numérique sur input[type=number]).
  if (numInput.validity.badInput) {
    showFeedback(state, 'Valeur numérique requise.', 'invalid');
    return;
  }

  // États de saisie intermédiaires autorisés sans perturber l'utilisateur.
  if (isIntermediateNumericInput(raw)) {
    state.wrapEl.classList.remove('is-invalid', 'is-clamped');
    numInput.removeAttribute('aria-invalid');
    state.errEl.hidden = true;
    return;
  }

  const parsed = parseLocaleNumber(raw);
  if (parsed === null) {
    showFeedback(state, 'Valeur numérique requise.', 'invalid');
    return;
  }

  const uSuffix = formatUnitSuffix(meta);
  if (parsed < meta.min || parsed > meta.max) {
    showFeedback(
      state,
      `Limites : ${formatDisplayValue(meta.min, meta.decimals)}${uSuffix} à ${formatDisplayValue(meta.max, meta.decimals)}${uSuffix}.`,
      'invalid',
    );
    return;
  }

  if (!matchesStep(parsed, meta.min, meta.step, meta.isAnyStep)) {
    const snapped = snapToStep(parsed, meta.min, meta.max, meta.step, meta.isAnyStep);
    showFeedback(
      state,
      `Pas de ${formatDisplayValue(meta.step, meta.decimals)}${uSuffix} (ajusté à ${formatDisplayValue(snapped, meta.decimals)}${uSuffix} à la validation).`,
      'clamped',
    );
    return;
  }

  clearFeedback(state);
  const cleanVal = snapToStep(parsed, meta.min, meta.max, meta.step, meta.isAnyStep);
  state.lastValid = cleanVal;
  if (!state.isExistingNum) {
    applyValueToRange(state, cleanVal, false);
  } else {
    // Pour les champs badge existants, synchroniser le slider directement tout en laissant le handler natif agir.
    state.syncing = true;
    try {
      const formatted = formatInputValue(cleanVal, meta.decimals);
      if (state.range.value !== formatted) {
        state.range.value = formatted;
      }
      updateRangeTrackVisuals(state, cleanVal);
    } finally {
      state.syncing = false;
    }
  }
}

function commitNumInput(state: EnhancedRangeState, announceChange = true): void {
  if (state.syncing) return;
  const {numInput, meta} = state;
  const raw = numInput.value;
  const uSuffix = formatUnitSuffix(meta);

  let targetVal = state.lastValid;
  let notice = '';
  let noticeKind: 'invalid' | 'clamped' = 'clamped';

  if (numInput.validity.badInput) {
    notice = `Saisie invalide : valeur restaurée (${formatDisplayValue(state.lastValid, meta.decimals)}${uSuffix}).`;
    noticeKind = 'invalid';
  } else if (raw.trim() === '') {
    notice = `Champ vide : valeur restaurée (${formatDisplayValue(state.lastValid, meta.decimals)}${uSuffix}).`;
    noticeKind = 'invalid';
  } else {
    const parsed = parseLocaleNumber(raw);
    if (parsed === null) {
      notice = `Valeur invalide : restaurée à ${formatDisplayValue(state.lastValid, meta.decimals)}${uSuffix}.`;
      noticeKind = 'invalid';
    } else {
      const clamped = clampToBounds(parsed, meta.min, meta.max);
      const snapped = snapToStep(clamped, meta.min, meta.max, meta.step, meta.isAnyStep);
      targetVal = snapped;

      if (parsed < meta.min) {
        notice = `Minimum atteint : ramené à ${formatDisplayValue(snapped, meta.decimals)}${uSuffix}.`;
        noticeKind = 'clamped';
      } else if (parsed > meta.max) {
        notice = `Maximum atteint : ramené à ${formatDisplayValue(snapped, meta.decimals)}${uSuffix}.`;
        noticeKind = 'clamped';
      } else if (Math.abs(parsed - snapped) > 1e-6) {
        notice = `Arrondi au pas (${formatDisplayValue(meta.step, meta.decimals)}) : ${formatDisplayValue(snapped, meta.decimals)}${uSuffix}.`;
        noticeKind = 'clamped';
      }
    }
  }

  const formatted = formatInputValue(targetVal, meta.decimals);
  state.syncing = true;
  try {
    numInput.value = formatted;
  } finally {
    state.syncing = false;
  }

  const changedFromFocus = Math.abs(targetVal - state.valueOnFocus) > 1e-9;
  const changedFromLast = Math.abs(targetVal - state.lastValid) > 1e-9;
  state.lastValid = targetVal;
  state.valueOnFocus = targetVal;
  state.editing = false;

  if (changedFromFocus || changedFromLast) {
    if (state.isExistingNum) {
      state.syncing = true;
      try {
        state.range.value = formatted;
        updateRangeTrackVisuals(state, targetVal);
        numInput.dispatchEvent(new Event('change', {bubbles: true}));
      } finally {
        state.syncing = false;
      }
    } else {
      applyValueToRange(state, targetVal, true);
    }
    if (announceChange && !notice) {
      announce(`${meta.labelText} : ${formatDisplayValue(targetVal, meta.decimals, meta.showPlusSign)}${uSuffix}`);
    }
  }

  if (notice) {
    showFeedback(state, notice, noticeKind, 2800);
  } else {
    clearFeedback(state);
  }
}

function cancelNumInput(state: EnhancedRangeState): void {
  const restoreVal = state.valueOnFocus;
  const formatted = formatInputValue(restoreVal, state.meta.decimals);
  const uSuffix = formatUnitSuffix(state.meta);
  const sliderDiffers = Math.abs(Number(state.range.value) - restoreVal) > 1e-9;

  state.syncing = true;
  try {
    state.numInput.value = formatted;
    state.lastValid = restoreVal;
    state.editing = false;
    if (sliderDiffers) {
      state.range.value = formatted;
      updateRangeTrackVisuals(state, restoreVal);
    }
  } finally {
    state.syncing = false;
  }

  if (sliderDiffers) {
    if (state.isExistingNum) {
      state.numInput.dispatchEvent(new Event('input', {bubbles: true}));
      state.numInput.dispatchEvent(new Event('change', {bubbles: true}));
    } else {
      state.range.dispatchEvent(new Event('input', {bubbles: true}));
      state.range.dispatchEvent(new Event('change', {bubbles: true}));
    }
  }

  clearFeedback(state);
  announce(`Saisie annulée : valeur restaurée (${formatDisplayValue(restoreVal, state.meta.decimals, state.meta.showPlusSign)}${uSuffix}).`);
}

function bindStateEvents(state: EnhancedRangeState): void {
  const {range, numInput, meta} = state;

  const endDrag = () => setDraggingState(state, false);
  range.addEventListener('pointerdown', () => setDraggingState(state, true), {passive: true});
  range.addEventListener('pointerup', endDrag, {passive: true});
  range.addEventListener('pointercancel', endDrag, {passive: true});
  range.addEventListener('touchstart', () => setDraggingState(state, true), {passive: true});
  range.addEventListener('touchend', endDrag, {passive: true});
  range.addEventListener('touchcancel', endDrag, {passive: true});
  range.addEventListener('blur', endDrag, {passive: true});

  range.addEventListener('input', () => {
    if (state.syncing) return;
    const raw = Number(range.value);
    const v = Number.isFinite(raw) ? raw : state.lastValid;
    state.lastValid = v;
    if (document.activeElement !== numInput && state.wrapEl.classList.contains('is-invalid')) {
      clearFeedback(state);
    }
    scheduleRangeTrackVisuals(state, v, false);
  }, {passive: true});

  range.addEventListener('change', () => {
    setDraggingState(state, false);
    if (state.syncing) return;
    const v = snapToStep(Number(range.value), meta.min, meta.max, meta.step, meta.isAnyStep);
    state.lastValid = v;
    scheduleRangeTrackVisuals(state, v, true);
    clearFeedback(state);
  }, {passive: true});

  numInput.addEventListener('focus', () => {
    const cur = snapToStep(Number(range.value), meta.min, meta.max, meta.step, meta.isAnyStep);
    state.valueOnFocus = cur;
    state.lastValid = cur;
    state.editing = true;
    // Sélection rapide du contenu pour faciliter la saisie manuelle.
    window.requestAnimationFrame(() => {
      try {
        if (document.activeElement === numInput && numInput.type !== 'number') {
          numInput.select();
        }
      } catch {
        // Ignoré si le navigateur ne supporte pas select() sur ce type.
      }
    });
  });

  numInput.addEventListener('input', () => handleNumInput(state));

  numInput.addEventListener('blur', () => {
    commitNumInput(state, true);
  });

  numInput.addEventListener('keydown', (e: KeyboardEvent) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      commitNumInput(state, true);
      numInput.blur();
      return;
    }
    if (e.key === 'Escape') {
      const raw = numInput.value;
      const curNum = parseLocaleNumber(raw);
      const isDirty =
        numInput.validity.badInput ||
        raw.trim() === '' ||
        curNum === null ||
        Math.abs(curNum - state.valueOnFocus) > 1e-9 ||
        state.wrapEl.classList.contains('is-invalid') ||
        state.wrapEl.classList.contains('is-clamped');
      if (isDirty) {
        e.preventDefault();
        e.stopPropagation();
        cancelNumInput(state);
      }
      return;
    }
    // Support Shift + Flèches Haut/Bas pour un incrément rapide x10.
    if (e.shiftKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      e.preventDefault();
      const base = parseLocaleNumber(numInput.value) ?? state.lastValid;
      const stepDelta = (meta.isAnyStep ? 0.1 : meta.step) * 10 * (e.key === 'ArrowUp' ? 1 : -1);
      const next = snapToStep(base + stepDelta, meta.min, meta.max, meta.step, meta.isAnyStep);
      state.syncing = true;
      try {
        numInput.value = formatInputValue(next, meta.decimals);
      } finally {
        state.syncing = false;
      }
      state.lastValid = next;
      clearFeedback(state);
      if (state.isExistingNum) {
        numInput.dispatchEvent(new Event('input', {bubbles: true}));
      } else {
        applyValueToRange(state, next, false);
      }
      return;
    }

    // Bloquer les caractères alphabétiques non numériques (y compris 'e'/'E' sur number).
    if (e.ctrlKey || e.metaKey || e.altKey || e.key.length !== 1) return;
    const ch = e.key;
    const isDigit = ch >= '0' && ch <= '9';
    const isDecimalSep = (ch === '.' || ch === ',') && (meta.isAnyStep || meta.decimals > 0);
    const isSign = (ch === '-' && meta.min < 0) || ch === '+';
    if (!isDigit && !isDecimalSep && !isSign) {
      e.preventDefault();
      showFeedback(state, 'Caractère non numérique refusé.', 'invalid', 1800);
    }
  });

  numInput.addEventListener('paste', (e: ClipboardEvent) => {
    const pasted = e.clipboardData?.getData('text') ?? '';
    if (!pasted) return;
    const parsed = parseLocaleNumber(pasted);
    e.preventDefault();
    if (parsed === null) {
      showFeedback(state, 'Valeur collée non numérique refusée.', 'invalid', 2200);
      return;
    }
    const clamped = clampToBounds(parsed, meta.min, meta.max);
    const snapped = snapToStep(clamped, meta.min, meta.max, meta.step, meta.isAnyStep);
    const formatted = formatInputValue(snapped, meta.decimals);
    state.syncing = true;
    try {
      numInput.value = formatted;
    } finally {
      state.syncing = false;
    }
    state.lastValid = snapped;
    if (parsed < meta.min || parsed > meta.max) {
      showFeedback(
        state,
        `Valeur ramenée dans [${formatDisplayValue(meta.min, meta.decimals)} ; ${formatDisplayValue(meta.max, meta.decimals)}].`,
        'clamped',
        2600,
      );
    } else if (Math.abs(parsed - snapped) > 1e-6) {
      showFeedback(
        state,
        `Arrondi au pas (${formatDisplayValue(meta.step, meta.decimals)}) : ${formatDisplayValue(snapped, meta.decimals)}.`,
        'clamped',
        2600,
      );
    } else {
      clearFeedback(state);
    }
    if (state.isExistingNum) {
      numInput.dispatchEvent(new Event('input', {bubbles: true}));
      numInput.dispatchEvent(new Event('change', {bubbles: true}));
    } else {
      applyValueToRange(state, snapped, true);
    }
  });
}

function findContainerForRange(range: HTMLInputElement): HTMLElement | null {
  return (
    range.closest<HTMLElement>('.gl3d-sl-item') ||
    range.closest<HTMLElement>('.rg') ||
    range.closest<HTMLElement>('.st-r') ||
    range.closest<HTMLElement>('.st-hsl-row') ||
    range.closest<HTMLElement>('.st-bdg-ctrl') ||
    range.closest<HTMLElement>('label.tvs') ||
    range.parentElement
  );
}

function enhancePrebuiltRange(range: HTMLInputElement): void {
  const host = range.closest<HTMLElement>('[data-er-managed="1"]');
  const numInput = host?.querySelector<HTMLInputElement>(`input[data-er-for="${CSS.escape(range.id)}"]`);
  const wrapEl = numInput?.closest<HTMLElement>('.er-num-wrap');
  const errEl = host?.querySelector<HTMLElement>('.er-err');
  const unitEl = wrapEl?.querySelector<HTMLElement>('.er-unit') ?? null;
  if (!host || !numInput || !wrapEl || !errEl) return;

  const meta = inferMeta(range, host, collectLegacyOutputs(range, host), numInput.dataset.erUnit);
  const initialVal = snapToStep(Number(range.value), meta.min, meta.max, meta.step, meta.isAnyStep);
  numInput.style.width = `${computeInputWidthCh(meta)}ch`;

  const trkEl = range.closest<HTMLElement>('.rg-trk, .st-rk, .gl3d-sl-trk');
  const initialFormatted = formatInputValue(initialVal, meta.decimals);
  const state: EnhancedRangeState = {
    range,
    numInput,
    unitEl,
    wrapEl,
    hostEl: host,
    trkEl,
    fillEl: trkEl?.querySelector<HTMLElement>('.rg-fill') ?? null,
    tipEl: trkEl?.querySelector<HTMLElement>('.st-rtip, .rg-pill') ?? null,
    errEl,
    meta,
    lastValid: initialVal,
    valueOnFocus: initialVal,
    lastRenderedVal: initialVal,
    lastDisplayedNum: initialFormatted,
    editing: false,
    syncing: false,
    isExistingNum: false,
    invalidTimer: 0,
    visualRaf: 0,
    pendingVisualVal: null,
    legacyOutputs: collectLegacyOutputs(range, host),
  };

  ENHANCED_RANGES.set(range, state);
  ENHANCED_NUMS.set(numInput, state);
  bindStateEvents(state);
}

function enhanceExistingBadgeRange(range: HTMLInputElement, numInput: HTMLInputElement): void {
  const container = range.closest<HTMLElement>('.st-bdg-ctrl');
  const wrapEl = numInput.closest<HTMLElement>('.st-bdg-numwrap') || numInput.parentElement;
  if (!container || !wrapEl) return;

  const meta = inferMeta(range, container, []);
  numInput.setAttribute('inputmode', 'decimal');
  numInput.setAttribute('min', String(meta.min));
  numInput.setAttribute('max', String(meta.max));
  numInput.setAttribute('step', meta.isAnyStep ? 'any' : String(meta.step));
  numInput.classList.add('er-num-input', 'er-bdg-num');
  wrapEl.classList.add('er-num-wrap', 'er-bdg-wrap');

  const errId = `${numInput.id || `er-bdg-${Math.random().toString(36).slice(2, 7)}`}-err`;
  let errEl = container.querySelector<HTMLElement>('.er-err');
  if (!errEl) {
    errEl = document.createElement('span');
    errEl.id = errId;
    errEl.className = 'er-err';
    errEl.setAttribute('role', 'status');
    errEl.setAttribute('aria-live', 'polite');
    errEl.hidden = true;
    container.appendChild(errEl);
  }
  numInput.setAttribute('aria-describedby', errEl.id);

  const initialVal = snapToStep(Number(range.value), meta.min, meta.max, meta.step, meta.isAnyStep);
  const trkEl = range.closest<HTMLElement>('.rg-trk, .st-rk, .gl3d-sl-trk');
  const state: EnhancedRangeState = {
    range,
    numInput,
    unitEl: wrapEl.querySelector<HTMLElement>('.st-bdg-unit'),
    wrapEl,
    hostEl: container,
    trkEl,
    fillEl: trkEl?.querySelector<HTMLElement>('.rg-fill') ?? null,
    tipEl: trkEl?.querySelector<HTMLElement>('.st-rtip, .rg-pill') ?? null,
    errEl,
    meta,
    lastValid: initialVal,
    valueOnFocus: initialVal,
    lastRenderedVal: initialVal,
    lastDisplayedNum: formatInputValue(initialVal, meta.decimals),
    editing: false,
    syncing: false,
    isExistingNum: true,
    invalidTimer: 0,
    visualRaf: 0,
    pendingVisualVal: null,
    legacyOutputs: [],
  };

  range.dataset.erReady = '1';
  ENHANCED_RANGES.set(range, state);
  ENHANCED_NUMS.set(numInput, state);
  bindStateEvents(state);
}

function createHeaderRowForFallback(container: HTMLElement, range: HTMLInputElement, labelText: string): HTMLElement {
  const hd = document.createElement('div');
  hd.className = 'er-hd er-hd-auto';
  const lbl = document.createElement('label');
  if (range.id) lbl.htmlFor = range.id;
  lbl.textContent = labelText;
  hd.appendChild(lbl);
  container.insertBefore(hd, range);
  return hd;
}

function findHeaderTarget(range: HTMLInputElement, container: HTMLElement): HTMLElement {
  if (container.classList.contains('gl3d-sl-item')) {
    return container.querySelector<HTMLElement>('.gl3d-sl-hd') || container;
  }
  if (container.classList.contains('rg')) {
    return container.querySelector<HTMLElement>('.rg-hd') || container;
  }
  if (container.classList.contains('st-r')) {
    return container.querySelector<HTMLElement>('.st-rt') || container;
  }
  if (container.classList.contains('st-hsl-row')) {
    return container.querySelector<HTMLElement>('.st-hsl-lbl') || container;
  }
  if (container.classList.contains('tvs')) {
    return container.querySelector<HTMLElement>(':scope > span') || container;
  }
  const existingHd = container.querySelector<HTMLElement>(':scope > label, :scope > .er-hd');
  if (existingHd) return existingHd;
  return createHeaderRowForFallback(container, range, findSliderLabel(range, container));
}

let autoIdCounter = 0;

/**
 * Améliore un `<input type="range">` quelconque pour lui ajouter un champ
 * numérique éditable synchronisé.
 */
export function enhanceRangeInput(range: HTMLInputElement): void {
  if (ENHANCED_RANGES.has(range)) return;
  if (range.dataset.erReady === '1') {
    enhancePrebuiltRange(range);
    return;
  }

  // Cas 1 : badge editor possédant déjà un <input type="number" data-bdg-k="...">
  const bdgKey = range.dataset.bdgK;
  if (bdgKey) {
    const ctrl = range.closest<HTMLElement>('.st-bdg-ctrl');
    const existingNum = ctrl?.querySelector<HTMLInputElement>(`input[type="number"][data-bdg-k="${CSS.escape(bdgKey)}"]`);
    if (existingNum) {
      enhanceExistingBadgeRange(range, existingNum);
      return;
    }
  }

  const container = findContainerForRange(range);
  if (!container) return;

  const legacyOutputs = collectLegacyOutputs(range, container);
  const meta = inferMeta(range, container, legacyOutputs);
  const headerTarget = findHeaderTarget(range, container);

  if (!range.id) {
    autoIdCounter += 1;
    range.id = `er-rng-${autoIdCounter}`;
  }
  const numId = `${range.id}-num`;
  const errId = `${range.id}-err`;

  const wrapEl = document.createElement('div');
  wrapEl.className = 'er-num-wrap';
  wrapEl.dataset.erWrap = '1';

  const numInput = document.createElement('input');
  numInput.id = numId;
  numInput.type = 'number';
  numInput.className = 'er-num-input';
  numInput.setAttribute('inputmode', 'decimal');
  numInput.min = String(meta.min);
  numInput.max = String(meta.max);
  numInput.step = meta.isAnyStep ? 'any' : String(meta.step);
  const initialVal = snapToStep(Number(range.value), meta.min, meta.max, meta.step, meta.isAnyStep);
  numInput.value = formatInputValue(initialVal, meta.decimals);
  numInput.style.width = `${computeInputWidthCh(meta)}ch`;
  numInput.dataset.erFor = range.id;
  if (meta.unit) numInput.dataset.erUnit = meta.unit;
  numInput.setAttribute(
    'aria-label',
    `${meta.labelText}${meta.unitDisplay ? ` (${meta.unitDisplay})` : ''}`,
  );
  numInput.setAttribute('aria-describedby', errId);
  if (range.disabled) numInput.disabled = true;

  wrapEl.appendChild(numInput);

  let unitEl: HTMLElement | null = null;
  if (meta.unitDisplay) {
    unitEl = document.createElement('span');
    unitEl.className = 'er-unit';
    unitEl.setAttribute('aria-hidden', 'true');
    unitEl.textContent = meta.unitDisplay;
    wrapEl.appendChild(unitEl);
  }

  // Empêcher le clic dans le champ numérique de rediriger le focus vers le range parent (cas <label class="tvs"> ou <label class="st-rt">).
  wrapEl.addEventListener('click', (e) => {
    if (e.target === numInput || e.target === unitEl) {
      e.stopPropagation();
      if (e.target === unitEl) {
        e.preventDefault();
        numInput.focus();
      }
    }
  });
  numInput.addEventListener('click', (e) => e.stopPropagation());
  numInput.addEventListener('pointerdown', (e) => e.stopPropagation());

  // Masquer visuellement l'affichage statique redondant tout en le gardant dans le DOM
  // pour préserver la logique métier existante (output, data-o, b, etc.).
  legacyOutputs.forEach((el) => el.classList.add('er-legacy-out'));
  container.classList.add('er-host');
  headerTarget.classList.add('er-hd');
  headerTarget.appendChild(wrapEl);

  const errEl = document.createElement('span');
  errEl.id = errId;
  errEl.className = 'er-err';
  errEl.setAttribute('role', 'status');
  errEl.setAttribute('aria-live', 'polite');
  errEl.hidden = true;

  if (container.classList.contains('tvs')) {
    container.appendChild(errEl);
  } else {
    container.appendChild(errEl);
  }

  range.dataset.erReady = '1';

  const trkEl = range.closest<HTMLElement>('.rg-trk, .st-rk, .gl3d-sl-trk');
  const state: EnhancedRangeState = {
    range,
    numInput,
    unitEl,
    wrapEl,
    hostEl: container,
    trkEl,
    fillEl: trkEl?.querySelector<HTMLElement>('.rg-fill') ?? null,
    tipEl: trkEl?.querySelector<HTMLElement>('.st-rtip, .rg-pill') ?? null,
    errEl,
    meta,
    lastValid: initialVal,
    valueOnFocus: initialVal,
    lastRenderedVal: initialVal,
    lastDisplayedNum: formatInputValue(initialVal, meta.decimals),
    editing: false,
    syncing: false,
    isExistingNum: false,
    invalidTimer: 0,
    visualRaf: 0,
    pendingVisualVal: null,
    legacyOutputs,
  };

  ENHANCED_RANGES.set(range, state);
  ENHANCED_NUMS.set(numInput, state);
  bindStateEvents(state);
}

/**
 * Synchronise explicitement le champ numérique d'un slider après une mise à jour
 * programmatique (palette, reset, hex, etc.).
 */
export function syncEditableRangeForInput(range: HTMLInputElement | null | undefined): void {
  if (!range) return;
  const state = ENHANCED_RANGES.get(range);
  if (!state || state.syncing) return;
  const v = snapToStep(Number(range.value), state.meta.min, state.meta.max, state.meta.step, state.meta.isAnyStep);
  state.lastValid = v;
  if (state.numInput.disabled !== range.disabled) {
    state.numInput.disabled = range.disabled;
  }
  if (document.activeElement !== state.numInput && Math.abs(state.lastRenderedVal - v) > 1e-9) {
    scheduleRangeTrackVisuals(state, v, false);
    clearFeedback(state);
  }
}

/**
 * Parcourt un sous-arbre DOM et améliore tous les sliders `<input type="range">`.
 */
export function enhanceAllRanges(root: ParentNode = document): void {
  root.querySelectorAll<HTMLInputElement>('input[type="range"]').forEach((range) => {
    enhanceRangeInput(range);
  });
}

const pendingRoots = new Set<Element>();

function scheduleScan(root?: Element): void {
  if (root) pendingRoots.add(root);
  if (activeDragCount > 0) {
    pendingScanAfterDrag = true;
    return;
  }
  if (scanRaf) return;
  scanRaf = window.requestAnimationFrame(() => {
    scanRaf = 0;
    if (activeDragCount > 0) {
      pendingScanAfterDrag = true;
      return;
    }
    if (pendingRoots.size > 0) {
      const roots = Array.from(pendingRoots);
      pendingRoots.clear();
      for (const r of roots) {
        if (!r.isConnected) continue;
        if (r instanceof HTMLInputElement && r.type === 'range') {
          enhanceRangeInput(r);
        } else {
          enhanceAllRanges(r);
        }
      }
    } else {
      enhanceAllRanges(document);
    }
  });
}

/**
 * Initialise l'amélioration automatique globale de tous les sliders du site
 * ainsi que la synchronisation sur les mises à jour programmatiques.
 */
export function initEditableRangeControls(): void {
  if (autoEnhanceStarted) return;
  autoEnhanceStarted = true;

  const start = () => {
    enhanceAllRanges(document);
    if (typeof MutationObserver === 'function' && !observer) {
      observer = new MutationObserver((mutations) => {
        for (let i = 0; i < mutations.length; i++) {
          const m = mutations[i];
          if (m.type === 'childList') {
            const added = m.addedNodes;
            for (let j = 0; j < added.length; j++) {
              const node = added[j];
              if (node.nodeType !== 1) continue;
              const el = node as Element;
              if (el instanceof HTMLInputElement && el.type === 'range') {
                scheduleScan(el);
              } else if (
                el.childElementCount > 0 &&
                el.querySelector('input[type="range"]')
              ) {
                scheduleScan(el);
              }
            }
          } else if (m.type === 'attributes') {
            const target = m.target;
            if (target instanceof HTMLInputElement && target.type === 'range') {
              if (activeDragCount === 0) syncEditableRangeForInput(target);
            }
          }
        }
      });
      observer.observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['aria-valuetext', 'disabled'],
      });
    }
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start, {once: true});
  } else {
    start();
  }
}
