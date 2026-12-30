/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Non-invasive UI/UX enhancer for dialogs, modals, and floating windows:
 * - Renders a single-layer darkened/blurred scrim (#gl-modal-scrim) strictly
 *   behind the topmost open floating window (#stwin or non-docked .win) when
 *   Glassmorphism is active, blocking stray background clicks.
 * - Supports safe click-on-backdrop dismissal (delegating to each window's
 *   native close button so existing save/cleanup logic stays intact).
 * - Prevents accidental close on native <dialog> text-selection drags by
 *   requiring both pointerdown and click strictly outside dialog bounds.
 * - Tracks and restores keyboard focus to the trigger element on close.
 */

const SCRIM_ID = 'gl-modal-scrim';
const FOCUS_FALLBACK_SEL = 'button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';

let initialized = false;

function isGlassActive(): boolean {
  return document.documentElement.dataset.uiStyle === 'glass';
}

function isFloatingWin(el: HTMLElement): boolean {
  if (el.hidden) return false;
  if (el.classList.contains('stpn')) return false; // docked inside #stpanels
  const cs = getComputedStyle(el);
  if (cs.display === 'none' || cs.visibility === 'hidden') return false;
  return cs.position === 'fixed';
}

function getZIndex(el: HTMLElement): number {
  const inlineZ = Number.parseInt(el.style.zIndex || '', 10);
  if (Number.isFinite(inlineZ)) return inlineZ;
  const compZ = Number.parseInt(getComputedStyle(el).zIndex || '', 10);
  return Number.isFinite(compZ) ? compZ : 0;
}

function getTopFloatingWindow(): HTMLElement | null {
  const candidates: HTMLElement[] = [];
  const stwin = document.getElementById('stwin');
  if (stwin && isFloatingWin(stwin)) candidates.push(stwin);
  document.querySelectorAll<HTMLElement>('.win').forEach((w) => {
    if (isFloatingWin(w)) candidates.push(w);
  });
  if (!candidates.length) return null;
  candidates.sort((a, b) => getZIndex(b) - getZIndex(a));
  return candidates[0];
}

function closeFloatingWindow(win: HTMLElement): boolean {
  if (win.id === 'stwin') {
    const btn = win.querySelector<HTMLButtonElement>('#stwx');
    if (btn) {
      btn.click();
      return true;
    }
    return false;
  }
  const btn = win.querySelector<HTMLButtonElement>('.popup-close[data-w="x"], button[data-w="x"]');
  if (btn) {
    btn.click();
    return true;
  }
  return false;
}

function restoreFocus(target: HTMLElement | null): void {
  if (!target || !target.isConnected) return;
  if (document.querySelector('dialog[open]')) return;
  if (getTopFloatingWindow()) return;
  const cs = getComputedStyle(target);
  if (cs.display === 'none' || cs.visibility === 'hidden') return;
  window.requestAnimationFrame(() => {
    try {
      if (target.isConnected && !document.querySelector('dialog[open]')) {
        target.focus({preventScroll: true});
      }
    } catch {
      // Ignore unfocusable target
    }
  });
}

function isOutsideRect(e: PointerEvent | MouseEvent, rect: DOMRect): boolean {
  return (
    e.clientX < rect.left ||
    e.clientX > rect.right ||
    e.clientY < rect.top ||
    e.clientY > rect.bottom
  );
}

function isPopoverDialog(dlg: HTMLDialogElement): boolean {
  if (dlg.id === 'dg' && dlg.classList.contains('upop')) return true;
  if (dlg.id === 'app-tip' || dlg.id === 'ui-title-card') return true;
  if (dlg.getAttribute('aria-modal') === 'false') return true;
  return false;
}

export function initGlassModalEnhancer(): void {
  if (initialized || typeof document === 'undefined') return;
  initialized = true;

  const scrim = document.createElement('div');
  scrim.id = SCRIM_ID;
  scrim.hidden = true;
  scrim.setAttribute('aria-hidden', 'true');
  document.body.appendChild(scrim);

  let lastTrigger: HTMLElement | null = null;
  let lastTopWin: HTMLElement | null = null;
  const winTriggerMap = new WeakMap<HTMLElement, HTMLElement>();
  const dlgTriggerMap = new WeakMap<HTMLDialogElement, HTMLElement>();
  const dlgOpenSet = new WeakSet<HTMLDialogElement>();
  let pointerDownOutsideDlg: HTMLDialogElement | null = null;

  // Record last interactive element activated before a modal/window opens
  const recordTrigger = (e: Event) => {
    const t = e.target as HTMLElement | null;
    if (!t || !t.closest) return;
    if (t.closest('dialog[open], #stwin, .win:not(.stpn), #' + SCRIM_ID)) return;
    const interactive = t.closest<HTMLElement>(FOCUS_FALLBACK_SEL);
    if (interactive) lastTrigger = interactive;
  };
  document.addEventListener('pointerdown', recordTrigger, true);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') recordTrigger(e);
  }, true);

  // Sync #gl-modal-scrim visibility & z-index strictly underneath topmost floating window
  let rafId = 0;
  const syncScrim = () => {
    rafId = 0;
    const topWin = getTopFloatingWindow();

    // Detect newly opened floating window -> store trigger
    if (topWin && topWin !== lastTopWin && !winTriggerMap.has(topWin) && lastTrigger) {
      winTriggerMap.set(topWin, lastTrigger);
    }

    // Detect closed floating window -> restore focus
    if (lastTopWin && lastTopWin !== topWin && (lastTopWin.hidden || !isFloatingWin(lastTopWin))) {
      const trig = winTriggerMap.get(lastTopWin) || null;
      winTriggerMap.delete(lastTopWin);
      if (trig) restoreFocus(trig);
    }
    lastTopWin = topWin;

    // Show blurred scrim behind #stwin / floating .win only when Glassmorphism is active
    // and no native <dialog open> is already supplying its own Top Layer ::backdrop
    const hasNativeModal = !!document.querySelector('dialog[open]');
    const showScrim = Boolean(isGlassActive() && topWin && !hasNativeModal);
    if (showScrim && topWin) {
      const z = getZIndex(topWin);
      scrim.style.zIndex = String(Math.max(45, z - 1));
      if (scrim.hidden) {
        scrim.hidden = false;
        window.requestAnimationFrame(() => scrim.classList.add('is-on'));
      } else {
        scrim.classList.add('is-on');
      }
      document.documentElement.classList.add('gl-win-open');
    } else {
      scrim.classList.remove('is-on');
      scrim.hidden = true;
      document.documentElement.classList.remove('gl-win-open');
    }
  };

  // Click on floating window scrim closes the topmost window cleanly via native close button
  scrim.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    const topWin = getTopFloatingWindow();
    if (topWin) closeFloatingWindow(topWin);
  });

  // Safe backdrop click-to-close on native modal <dialog> elements
  document.addEventListener('pointerdown', (e) => {
    pointerDownOutsideDlg = null;
    const t = e.target;
    if (!(t instanceof HTMLDialogElement)) return;
    if (!t.open || isPopoverDialog(t) || t.dataset.noBackdropClose === '1') return;
    if (isOutsideRect(e, t.getBoundingClientRect())) {
      pointerDownOutsideDlg = t;
    }
  }, true);

  document.addEventListener('click', (e) => {
    const t = e.target;
    if (!(t instanceof HTMLDialogElement)) {
      pointerDownOutsideDlg = null;
      return;
    }
    if (
      t === pointerDownOutsideDlg &&
      t.open &&
      !isPopoverDialog(t) &&
      t.dataset.noBackdropClose !== '1' &&
      isOutsideRect(e, t.getBoundingClientRect())
    ) {
      pointerDownOutsideDlg = null;
      // Dispatch cancelable 'cancel' event first so existing handlers can guard if needed
      const cancelEv = new Event('cancel', {cancelable: true});
      if (t.dispatchEvent(cancelEv)) {
        // Prefer clicking explicit close/cancel button when present so app state cleans up
        const closeBtn = t.querySelector<HTMLButtonElement>(
          '.popup-close, #epv-close, button[value="x"], button[value="cancel"], [data-dismiss="dialog"]',
        );
        if (closeBtn && !closeBtn.disabled) closeBtn.click();
        else t.close('backdrop');
      }
    } else {
      pointerDownOutsideDlg = null;
    }
  }, true);

  // Track native <dialog> open/close transitions for trigger focus return & scrim sync
  const checkDialogs = () => {
    document.querySelectorAll<HTMLDialogElement>('dialog').forEach((dlg) => {
      if (dlg.open && !dlgOpenSet.has(dlg)) {
        dlgOpenSet.add(dlg);
        if (lastTrigger && !dlg.contains(lastTrigger)) {
          dlgTriggerMap.set(dlg, lastTrigger);
        }
        // Attach one-time close listener per dialog
        if (!dlg.dataset.glFocusBound) {
          dlg.dataset.glFocusBound = '1';
          dlg.addEventListener('close', () => {
            dlgOpenSet.delete(dlg);
            const trig = dlgTriggerMap.get(dlg) || null;
            dlgTriggerMap.delete(dlg);
            scheduleSync();
            restoreFocus(trig);
          });
        }
      } else if (!dlg.open && dlgOpenSet.has(dlg)) {
        dlgOpenSet.delete(dlg);
        const trig = dlgTriggerMap.get(dlg) || null;
        dlgTriggerMap.delete(dlg);
        restoreFocus(trig);
      }
    });
  };

  const scheduleSync = () => {
    if (!rafId) {
      rafId = window.requestAnimationFrame(() => {
        rafId = 0;
        checkDialogs();
        syncScrim();
      });
    }
  };

  // Observe only relevant DOM mutations (root theme, dialogs, #stwin, floating .win)
  const isRelevantTarget = (node: Node | null): boolean => {
    if (!(node instanceof Element)) return false;
    if (node.tagName === 'DIALOG') return true;
    if (node.id === 'stwin' || node.classList.contains('win')) return true;
    return Boolean(node.closest('dialog, #stwin, .win'));
  };

  const hasRelevantNode = (nodes: NodeList): boolean => {
    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i];
      if (!(n instanceof Element)) continue;
      if (
        n.tagName === 'DIALOG' ||
        n.id === 'stwin' ||
        n.classList.contains('win') ||
        (n.childElementCount > 0 && n.querySelector('dialog, #stwin, .win'))
      ) {
        return true;
      }
    }
    return false;
  };

  const observer = new MutationObserver((mutations) => {
    let relevant = false;
    for (let i = 0; i < mutations.length; i++) {
      const m = mutations[i];
      if (m.target === document.documentElement) {
        relevant = true;
        break;
      }
      if (m.type === 'attributes') {
        if (isRelevantTarget(m.target)) {
          relevant = true;
          break;
        }
      } else if (m.type === 'childList') {
        if (hasRelevantNode(m.addedNodes) || hasRelevantNode(m.removedNodes)) {
          relevant = true;
          break;
        }
      }
    }
    if (relevant) scheduleSync();
  });

  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-ui-style', 'data-t', 'data-st-ra'],
  });
  observer.observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['hidden', 'open', 'style', 'class'],
  });

  // Ensure Escape closes topmost floating .win if not already handled
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (document.querySelector('dialog[open]')) return;
    const topWin = getTopFloatingWindow();
    if (topWin && topWin.id !== 'stwin') {
      if (closeFloatingWindow(topWin)) {
        e.preventDefault();
      }
    }
  });

  checkDialogs();
  scheduleSync();
}
