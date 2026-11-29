export interface VisualViewportLike {
  height: number;
  offsetTop: number;
}

export interface ResolveMobileViewportOptions {
  windowInnerHeight: number;
  visualViewport: VisualViewportLike | null | undefined;
}

export interface MobileViewportState {
  isKeyboardOpen: boolean;
  viewportHeightPx: number | null;
  offsetTopPx: number;
}

/**
 * Threshold (in pixels) between window.innerHeight and visualViewport.height
 * to differentiate between software keyboard opening and normal browser chrome / safe areas.
 * On iOS standalone PWA, home indicator / bottom notch can account for ~75-85px without keyboard.
 */
export const KEYBOARD_THRESHOLD_PX = 120;

export function resolveMobileViewportState({
  windowInnerHeight,
  visualViewport,
}: ResolveMobileViewportOptions): MobileViewportState {
  if (!visualViewport || typeof visualViewport.height !== "number") {
    return {
      isKeyboardOpen: false,
      viewportHeightPx: null,
      offsetTopPx: 0,
    };
  }

  const heightDiff = windowInnerHeight - visualViewport.height;
  const isKeyboardOpen = heightDiff > KEYBOARD_THRESHOLD_PX;

  return {
    isKeyboardOpen,
    viewportHeightPx: isKeyboardOpen ? Math.round(visualViewport.height) : null,
    offsetTopPx: isKeyboardOpen ? Math.round(visualViewport.offsetTop || 0) : 0,
  };
}
