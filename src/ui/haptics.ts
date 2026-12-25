/**
 * Haptic-style feedback. Android browsers vibrate through navigator.vibrate.
 * iPhones do not expose that, but toggling a native switch control gives the
 * same light tap, so a hidden one is flipped instead. Silent everywhere else.
 */
import { getState } from '../state/store';

type Pattern = 'tap' | 'success' | 'error' | 'heavy' | 'burn';

const PATTERNS: Record<Pattern, number[]> = {
  tap: [8],
  success: [12, 50, 22],
  error: [40, 60, 40],
  heavy: [28],
  burn: [20, 40, 30, 40, 50, 40, 90],
};

let iosSwitch: HTMLLabelElement | null = null;

function iosTap(): void {
  if (typeof document === 'undefined') return;
  if (!iosSwitch) {
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.setAttribute('switch', '');
    input.id = 'gbb-haptic';
    input.style.cssText = 'position:fixed;left:-99px;top:-99px;opacity:0;pointer-events:none';
    input.setAttribute('aria-hidden', 'true');
    input.tabIndex = -1;
    iosSwitch = document.createElement('label');
    iosSwitch.htmlFor = 'gbb-haptic';
    iosSwitch.style.display = 'none';
    document.body.append(input, iosSwitch);
  }
  iosSwitch.click();
}

export function haptic(p: Pattern = 'tap'): void {
  try {
    if (!getState().settings.haptics) return;
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') navigator.vibrate(PATTERNS[p]);
    else if (/iP(hone|ad|od)/.test(navigator.userAgent)) iosTap();
  } catch {
    /* feedback is a nicety */
  }
}
